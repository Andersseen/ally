import { scoreCaveats } from '@ally/core';
import type { ListedScore } from '@ally/core';
import { describeRefusal } from './audit-refusal';
import './design-system';
import { describeRunners } from './runner-status';
import type { RunnersBody } from './runner-status';
import { renderStatus } from './status-tag';

const form = document.querySelector('#audit-form');
const input = document.querySelector('#audit-url');
const auditLockMessage = document.querySelector('#audit-lock-message');
const statusPanel = document.querySelector('#status-panel');
const keyboardOption = document.querySelector('#option-keyboard');
const recommendationsOption = document.querySelector('#option-recommendations');
const markupOption = document.querySelector('#option-markup');
const aiReviewOption = document.querySelector('#option-ai-review');
const message = document.querySelector('#status-message');
const stageMessage = document.querySelector('#stage-message');
const statusTitle = document.querySelector('#status-title');
const statusIcon = document.querySelector('#status-icon');
const stopButton = document.querySelector<HTMLElement & { disabled?: boolean }>('#stop-button');
const reportLink = document.querySelector('#report-link');
const runningAuditLink = document.querySelector('#running-audit-link');
const runnerStatus = document.querySelector('#runner-status');
const cloudflareButton = document.querySelector<HTMLElement & { disabled?: boolean }>(
  '#cloudflare-button',
);
const targetPanel = document.querySelector('#target-panel');
const button = document.querySelector<HTMLButtonElement>('#run-button');
const recentAuditsEmpty = document.querySelector('#recent-audits-empty');
const recentAuditsList = document.querySelector('#recent-audits-list');
const authLogout = document.querySelector<HTMLElement & { disabled?: boolean; loading?: boolean }>(
  '#auth-logout',
);

const apiBase = form?.getAttribute('data-api-base') ?? '';
let isAuthenticated = false;
/** The audit the status panel and stop button currently track, if any. */
let activeAuditId: string | null = null;
let recentAudits: readonly AuditListItem[] = [];

/**
 * The backend's full lifecycle. The UI groups these onto four visible
 * steps — `claimed` reads as `queued`, `persisting` as `running`, and
 * `cancelled`/`timed_out` as `failed` — see `stepGroup`.
 */
type HostedAuditStatus =
  | 'queued'
  | 'claimed'
  | 'running'
  | 'persisting'
  | 'completed'
  | 'failed'
  | 'cancelled'
  | 'timed_out';

type AuthSession = {
  readonly authenticated: boolean;
  readonly configured: boolean;
  readonly missingConfiguration?: readonly string[];
  readonly user?: {
    readonly email: string;
    readonly name: string;
  };
  readonly provider?: {
    readonly issuer: string;
    readonly clientId: string;
  };
};

interface AuditListItem {
  readonly id: string;
  readonly url: string;
  readonly status: HostedAuditStatus;
  readonly createdAt: string;
  readonly updatedAt: string;
  readonly startedAt?: string | null;
  readonly completedAt?: string | null;
  /** What it was run with. Audits from before this was stored do not have it. */
  readonly options?: AuditOptions;
  readonly summary?: ListedScore & { readonly score: number | null };
}

async function refreshAuth(): Promise<void> {
  try {
    const response = await fetch(`${apiBase}/api/auth/session`, { credentials: 'include' });
    if (!response.ok) throw new Error('Could not read identity status.');
    const session = (await response.json()) as AuthSession;

    if (session.configured && session.authenticated) {
      setAuditAccess(true);
      void loadRecentAudits();
      resumeLinkedAudit();
      void loadRunners();
      window.setInterval(() => void loadRunners(), 30_000);
      return;
    }

    setAuditAccess(false);
    redirectToAuth();
  } catch {
    setAuditAccess(false);
    redirectToAuth();
  }
}

async function loadRunners(): Promise<void> {
  if (runnerStatus === null || document.hidden) return;
  try {
    const response = await fetch(`${apiBase}/api/runners`, { credentials: 'include' });
    if (!response.ok) return;
    const { state, text } = describeRunners((await response.json()) as RunnersBody);
    runnerStatus.textContent = state === 'offline' ? `⚠ ${text}` : text;
    runnerStatus.classList.remove('hidden');
  } catch {
    // The dashboard works without knowing this.
  }
}

/** `/dashboard?audit=<id>` follows an audit that is already running. */
function resumeLinkedAudit(): void {
  const linked = new URL(window.location.href).searchParams.get('audit');
  if (linked === null || linked === '') return;
  setButtonBusy(true);
  void poll(linked).catch(showError);
}

function setAuditAccess(canAudit: boolean): void {
  isAuthenticated = canAudit;
  if (input instanceof HTMLInputElement) input.disabled = !canAudit;
  if (button) button.disabled = !canAudit;
  targetPanel?.setAttribute('data-locked', String(!canAudit));
  targetPanel?.setAttribute('aria-disabled', String(!canAudit));
  if (auditLockMessage) {
    auditLockMessage.textContent = canAudit
      ? 'Any page that opens without signing in.'
      : 'Sign in to unlock hosted audits.';
  }
}

function setStatus(status: HostedAuditStatus, text: string): void {
  statusPanel?.classList.remove('hidden');
  if (message) message.textContent = text;
  stopButton?.classList.toggle('hidden', isTerminalStatus(status));
  runningAuditLink?.classList.add('hidden');
  cloudflareButton?.classList.add('hidden');

  const group = stepGroup(status);
  if (statusTitle) statusTitle.textContent = statusTitleFor(group);
  if (statusIcon instanceof HTMLElement) {
    statusIcon.dataset['statusIcon'] = group;
    statusIcon.innerHTML =
      group === 'completed'
        ? '<and-icon name="success" size="15"></and-icon>'
        : group === 'failed'
          ? '<and-icon name="alert-circle" size="15"></and-icon>'
          : '<and-icon name="loader" size="15"></and-icon>';
  }
}

/**
 * `claimed` reads as still-queued; `persisting` as still-running;
 * `cancelled`/`timed_out` share the `failed` step — the UI only has four.
 */
function stepGroup(status: HostedAuditStatus): 'queued' | 'running' | 'completed' | 'failed' {
  if (status === 'claimed') return 'queued';
  if (status === 'persisting') return 'running';
  if (status === 'cancelled' || status === 'timed_out') return 'failed';
  return status;
}

function isTerminalStatus(status: HostedAuditStatus): boolean {
  return status === 'completed' || stepGroup(status) === 'failed';
}

function statusTitleFor(status: ReturnType<typeof stepGroup>): string {
  if (status === 'queued') return 'Audit queued';
  if (status === 'running') return 'Audit running';
  if (status === 'completed') return 'Audit complete';
  return 'Audit failed';
}

/**
 * Turns the backend's `"<stage>:<started|ok|failed>"` marker into short
 * human text. This is real progress read from `GET /api/audits/:id` — never
 * a simulated percentage.
 */
function humanizeStage(currentStage: string | null | undefined): string {
  if (currentStage === null || currentStage === undefined || currentStage === '') return '';
  const [stage, status] = currentStage.split(':');
  if (stage === undefined) return '';

  const label =
    stage === 'keyboard' ? 'Keyboard analysis' : stage === 'container' ? 'Runner container' : stage;
  if (status === 'started') return `Running ${label}…`;
  if (status === 'failed') return `${label} failed, continuing.`;
  return `✓ ${label}`;
}

/** After this many 2s polls still queued, a runner is probably not deployed. */
const STALE_QUEUE_POLLS = 15;

async function poll(id: string, attempt = 0): Promise<void> {
  activeAuditId = id;
  const response = await fetch(`${apiBase}/api/audits/${encodeURIComponent(id)}`, {
    credentials: 'include',
  });
  if (!response.ok) throw new Error('Could not read audit status.');
  const audit = (await response.json()) as {
    readonly status: HostedAuditStatus;
    readonly currentStage?: string | null;
    readonly lastError?: string | null;
    readonly canSendToCloudflare?: boolean;
  };

  if (stageMessage) stageMessage.textContent = humanizeStage(audit.currentStage);
  setStatus(audit.status, pollMessage(audit.status, attempt, audit.currentStage, audit.lastError));

  cloudflareButton?.classList.toggle('hidden', audit.canSendToCloudflare !== true);

  if (audit.status === 'completed' && reportLink instanceof HTMLElement) {
    reportLink.setAttribute('href', `/reports?id=${encodeURIComponent(id)}`);
    reportLink.classList.remove('hidden');
    reportLink.classList.add('inline-flex');
  }

  if (isTerminalStatus(audit.status)) {
    activeAuditId = null;
    setButtonBusy(false);
    void loadRecentAudits();
    return;
  }

  window.setTimeout(() => void poll(id, attempt + 1).catch(showError), 2000);
}

function pollMessage(
  status: HostedAuditStatus,
  attempt: number,
  currentStage: string | null | undefined,
  lastError: string | null | undefined,
): string {
  if (status === 'failed') return lastError ?? 'The audit failed.';
  if (status === 'cancelled') return 'Audit cancelled.';
  if (status === 'timed_out') return lastError ?? 'Audit timed out.';
  if (status === 'completed') return 'Audit complete.';
  if (stepGroup(status) === 'queued') {
    if (currentStage?.startsWith('container:') === true) {
      return 'Runner container is starting. First runs can take a few minutes.';
    }
    return attempt >= STALE_QUEUE_POLLS
      ? 'Still queued. No runner has picked it up yet.'
      : 'Queued. Waiting for a runner to pick it up.';
  }
  return 'Audit is running.';
}

function showError(error: unknown): void {
  setStatus('failed', error instanceof Error ? error.message : String(error));
  setButtonBusy(false);
}

function showRefusal(refusal: ReturnType<typeof describeRefusal>): void {
  setStatus('failed', refusal.message);
  if (statusTitle) statusTitle.textContent = refusal.title;
  if (refusal.runningAuditId !== undefined) {
    runningAuditLink?.setAttribute(
      'href',
      `/dashboard?audit=${encodeURIComponent(refusal.runningAuditId)}`,
    );
    runningAuditLink?.classList.remove('hidden');
  }
  setButtonBusy(false);
}

function setButtonBusy(isBusy: boolean): void {
  if (button) {
    button.disabled = isBusy;
    button.setAttribute('aria-busy', String(isBusy));
  }
}

function redirectToAuth(): void {
  window.location.replace('/');
}

async function loadRecentAudits(): Promise<void> {
  if (recentAuditsList === null || recentAuditsEmpty === null) return;

  try {
    const response = await fetch(`${apiBase}/api/audits`, { credentials: 'include' });
    if (!response.ok) return;
    const body = (await response.json()) as { readonly audits: readonly AuditListItem[] };
    renderRecentAudits(body.audits);
  } catch {
    // The dashboard still works without this list; leave the empty state.
  }
}

function renderRecentAudits(audits: readonly AuditListItem[]): void {
  recentAudits = audits;
  if (recentAuditsList === null || recentAuditsEmpty === null) return;

  if (audits.length === 0) {
    recentAuditsEmpty.classList.remove('hidden');
    recentAuditsList.classList.add('hidden');
    recentAuditsList.innerHTML = '';
    return;
  }

  recentAuditsEmpty.classList.add('hidden');
  recentAuditsList.classList.remove('hidden');
  recentAuditsList.innerHTML = audits.map(recentAuditRow).join('');
}

function recentAuditRow(audit: AuditListItem): string {
  const score =
    audit.status === 'completed' && audit.summary?.score !== null
      ? String(audit.summary?.score ?? '')
      : '—';
  const isDone = audit.status === 'completed';
  const caveats = isDone && audit.summary !== undefined ? scoreCaveats(audit.summary) : [];
  const isTerminal = isTerminalStatus(audit.status);
  const hostname = safeHostname(audit.url);
  const dateLabel = auditDateLabel(audit);
  const reportHref = `/reports?id=${encodeURIComponent(audit.id)}`;

  const buttonClass =
    'rounded-md border border-slate-400 px-3 py-1.5 text-sm font-semibold hover:bg-slate-100 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--ally-primary)] dark:border-slate-600 dark:hover:bg-slate-800';

  const stopControl = isTerminal
    ? ''
    : `<button type="button" class="${buttonClass}" data-cancel-audit="${escapeHtml(audit.id)}">Stop</button>`;

  const rerunControl = isTerminal
    ? `<button type="button" class="${buttonClass}" data-rerun-audit="${escapeHtml(audit.id)}">Re-run</button>`
    : '';

  const deleteControl = isTerminal
    ? `<button type="button" class="${buttonClass}" data-delete-audit="${escapeHtml(audit.id)}">Delete</button>`
    : '';

  const row = `
    <li>
    <div class="rounded-lg border border-[var(--ally-secondary-border)] bg-[var(--ally-secondary-bg)] p-4">
    <div class="grid gap-3 md:grid-cols-[minmax(0,1fr)_auto_auto] md:items-center">
      <div class="min-w-0">
        <p class="truncate font-semibold text-ally-ink">${escapeHtml(hostname)}</p>
        <p class="mt-1 break-all text-xs text-ally-muted">${escapeHtml(audit.url)}</p>
        <p class="mt-2 text-sm text-ally-muted">${escapeHtml(dateLabel)}</p>
      </div>
      <div class="text-sm text-ally-muted md:text-right">
        <span class="sr-only">Score </span>
        <span class="text-ally-ink text-lg font-bold tabular-nums">${escapeHtml(score)}</span>
        <span>${isDone ? '/100' : ''}</span>
        ${caveats.map((caveat) => `<span class="block text-xs">${escapeHtml(caveat)}</span>`).join('')}
      </div>
      <div class="flex flex-wrap items-center gap-2 md:justify-end">
        ${renderStatus(audit.status)}
        ${
          isDone
            ? `<a class="inline-flex items-center rounded-md border border-slate-400 px-3 py-1.5 text-sm font-semibold hover:bg-slate-100 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--ally-primary)] dark:border-slate-600 dark:hover:bg-slate-800" href="${reportHref}">View report</a>`
            : ''
        }
      ${stopControl}
      ${rerunControl}
      ${deleteControl}
    </div>
    </div>
    </div>
    </li>
  `;

  return row;
}

function auditDateLabel(audit: AuditListItem): string {
  const date = audit.completedAt ?? audit.startedAt ?? audit.updatedAt ?? audit.createdAt;
  const prefix =
    audit.completedAt !== null && audit.completedAt !== undefined
      ? 'Completed'
      : audit.startedAt !== null && audit.startedAt !== undefined
        ? 'Started'
        : 'Created';

  return `${prefix} ${formatDate(date)}`;
}

function formatDate(value: string): string {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return value;
  return new Intl.DateTimeFormat(undefined, {
    dateStyle: 'medium',
    timeStyle: 'short',
  }).format(date);
}

function safeHostname(url: string): string {
  try {
    return new URL(url).hostname;
  } catch {
    return url;
  }
}

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

interface AuditOptions {
  readonly keyboard: boolean;
  readonly recommendations: boolean;
  readonly markupValidation: boolean;
  readonly aiReview: boolean;
}

function startAudit(targetUrl: string, options: AuditOptions): void {
  setButtonBusy(true);
  if (reportLink) reportLink.classList.add('hidden');

  setStatus('queued', 'Creating audit job.');

  void fetch(`${apiBase}/api/audits`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    credentials: 'include',
    body: JSON.stringify({ url: targetUrl, options }),
  })
    .then(async (response) => {
      const body = (await response.json().catch(() => ({}))) as Parameters<
        typeof describeRefusal
      >[0] & { readonly id?: string };
      if (!response.ok || body.id === undefined) {
        showRefusal(describeRefusal(body));
        return;
      }
      activeAuditId = body.id;
      setStatus('queued', 'Audit queued.');
      return poll(body.id);
    })
    .catch(showError);
}

form?.addEventListener('submit', (event) => {
  event.preventDefault();
  if (!(input instanceof HTMLInputElement)) return;
  if (!isAuthenticated) {
    setStatus('failed', 'Sign in before running a hosted audit.');
    return;
  }

  startAudit(input.value, chosenOptions());
});

function chosenOptions(): AuditOptions {
  const checked = (option: Element | null): boolean =>
    option instanceof HTMLInputElement && option.checked;
  return {
    keyboard: checked(keyboardOption),
    recommendations: checked(recommendationsOption),
    markupValidation: checked(markupOption),
    aiReview: checked(aiReviewOption),
  };
}

function showOptions(options: AuditOptions): void {
  const show = (option: Element | null, value: boolean): void => {
    if (option instanceof HTMLInputElement) option.checked = value;
  };
  show(keyboardOption, options.keyboard);
  show(recommendationsOption, options.recommendations);
  show(markupOption, options.markupValidation);
  show(aiReviewOption, options.aiReview);
}

/** The same audit again, so that its report can say what changed. */
function rerunAudit(audit: AuditListItem): void {
  if (!isAuthenticated) return;
  if (input instanceof HTMLInputElement) input.value = audit.url;
  if (audit.options !== undefined) showOptions(audit.options);
  startAudit(audit.url, audit.options ?? chosenOptions());
  statusPanel?.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
}

async function cancelAudit(id: string): Promise<void> {
  await fetch(`${apiBase}/api/audits/${id}/cancel`, { method: 'POST', credentials: 'include' });
}

async function deleteAudit(id: string): Promise<void> {
  await fetch(`${apiBase}/api/audits/${id}`, { method: 'DELETE', credentials: 'include' });
}

stopButton?.addEventListener('click', () => {
  if (activeAuditId === null || stopButton.disabled === true) return;
  const id = activeAuditId;
  stopButton.disabled = true;
  void cancelAudit(id)
    .then(() => poll(id))
    .catch(showError)
    .finally(() => {
      stopButton.disabled = false;
    });
});

cloudflareButton?.addEventListener('click', () => {
  if (activeAuditId === null || cloudflareButton.disabled === true) return;
  const id = activeAuditId;
  cloudflareButton.disabled = true;
  void fetch(`${apiBase}/api/audits/${encodeURIComponent(id)}/send-to-cloudflare`, {
    method: 'POST',
    credentials: 'include',
  })
    .then(async (response) => {
      if (response.ok) return;
      // Usually the runner took it in the meantime. The next poll shows it.
      const body = (await response.json().catch(() => ({}))) as { readonly error?: string };
      if (stageMessage) stageMessage.textContent = body.error ?? 'Cloudflare did not take it.';
    })
    .catch(showError)
    .finally(() => {
      cloudflareButton.disabled = false;
    });
});

recentAuditsList?.addEventListener('click', (event) => {
  if (!(event.target instanceof Element)) return;

  const cancelTarget = event.target.closest('[data-cancel-audit]');
  const cancelId = cancelTarget?.getAttribute('data-cancel-audit');
  if (cancelId !== null && cancelId !== undefined) {
    void cancelAudit(cancelId).finally(() => {
      void loadRecentAudits();
      if (cancelId === activeAuditId) void poll(cancelId).catch(showError);
    });
    return;
  }

  const rerunTarget = event.target.closest('[data-rerun-audit]');
  const rerunId = rerunTarget?.getAttribute('data-rerun-audit');
  const rerun = recentAudits.find((audit) => audit.id === rerunId);
  if (rerun !== undefined) {
    rerunAudit(rerun);
    return;
  }

  const deleteTarget = event.target.closest('[data-delete-audit]');
  const deleteId = deleteTarget?.getAttribute('data-delete-audit');
  if (deleteId !== null && deleteId !== undefined) {
    if (!window.confirm('Delete this audit and its report? This cannot be undone.')) return;
    void deleteAudit(deleteId).then(() => loadRecentAudits());
  }
});

authLogout?.addEventListener('click', () => {
  authLogout.disabled = true;
  authLogout.loading = true;
  void fetch(`${apiBase}/api/auth/logout`, {
    method: 'POST',
    credentials: 'include',
  }).then(() => window.location.replace('/'));
});

void refreshAuth();

export {};
