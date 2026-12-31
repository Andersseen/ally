import { scoreCaveats } from '@ally/core';
import { failureText, wireFindingFilters } from '@ally/report-ui';
import './design-system';
import { previousAudit, renderComparison } from './report-comparison';
import { renderFindings } from './report-findings';
import { toMarkdown } from './report-markdown';
import {
  aiNotice,
  escapeHtml,
  renderAaaFindings,
  renderManualReview,
  renderMarkupValidation,
} from './report-sections';
import { renderSummary } from './report-summary';
import type { AiReviewJson, AuditResultJson } from './report-types';
import { renderTag } from './status-tag';

const root = document.querySelector('#report');
const apiBase = root?.getAttribute('data-api-base') ?? '';
/** The public sample is a file of the site: no sign-in and no API. */
const samplePath = root?.getAttribute('data-sample') ?? undefined;
const id = new URL(window.location.href).searchParams.get('id') ?? '';

const AI_REVIEW_CHECK_MS = 10_000;
const AI_REVIEW_CHECKS = 30;

function render(result: AuditResultJson): void {
  const engines = result.engines ?? [];
  const recommendationsRequested = result.options?.recommendations === true;
  const aiReviewRequested = result.options?.aiReview === true;

  if (root) {
    root.innerHTML = `
      <p class="eyebrow">
        Automated accessibility audit
      </p>
      <h1 class="text-ally-ink break-words text-3xl font-bold">${escapeHtml(result.target.url)}</h1>
      <p class="text-ally-muted mt-3 text-sm">
        Audited ${escapeHtml(new Date(result.finishedAt).toUTCString())}
      </p>
      <p class="text-ally-muted mt-1 text-sm">
        Recommendations ${recommendationsRequested ? `requested` : 'not requested'}${
          result.options?.markupValidation === true ? ' · Markup validation enabled' : ''
        }${aiReviewRequested ? ' · AI-assisted review enabled' : ''}
      </p>

      <div class="mt-4 flex flex-wrap gap-2" data-print-hide>
        <button id="export-json" type="button" class="plain-control">Export JSON</button>
        <button id="export-md" type="button" class="plain-control">Export Markdown</button>
        <button id="export-pdf" type="button" class="plain-control">Export PDF</button>
      </div>

      ${renderSummary(result)}
      <div id="comparison"></div>

      <div class="report-grid mt-6" and-motion="fade-in-up" and-motion-trigger="enter">
        ${renderMetric('Score', `${escapeHtml(result.score.value)} / 100`, 'activity')}
        ${renderMetric('Unique findings', result.summary.uniqueFindings, 'file-text')}
        ${renderMetric('Engines', `${escapeHtml(result.coverage.enginesSucceeded)} / ${escapeHtml(result.coverage.enginesConfigured)}`, result.coverage.enginesSucceeded < result.coverage.enginesConfigured ? 'warning' : 'success')}
        ${renderMetric('Keyboard', keyboardLabel(result.coverage.keyboardAnalysis), 'accessibility')}
      </div>

      ${renderScoringVersion(result)}

      <and-alert class="mt-6 block" variant="default">
        <and-icon slot="icon" name="info"></and-icon>
        Automated testing only. This report does not establish WCAG conformance, and manual review is still required.
      </and-alert>

      ${renderFindings(result)}
      ${renderManualReview(result)}

      ${renderWcagReview(result)}

      <section class="mt-8" aria-labelledby="engine-runs-heading">
        <h2 id="engine-runs-heading" class="text-ally-ink text-xl font-bold">Engine runs</h2>
        <and-card class="mt-3 block" padded="true">
          ${engines.map(renderEngine).join('')}
        </and-card>
      </section>

      ${renderAaaFindings(result)}
      ${renderMarkupValidation(result)}
    `;

    wireExportButtons(result);
    wireFindingFilters(root);
  }
}

function renderEngine(run: NonNullable<AuditResultJson['engines']>[number]): string {
  const failure = failureText(run.error);
  return `
    <div class="engine-row py-4">
      <div class="flex flex-wrap items-center justify-between gap-3">
        <h3 class="text-ally-ink font-semibold">${escapeHtml(run.engine.name)}</h3>
        ${run.status === 'ok' ? renderTag('success', 'Completed') : renderTag('danger', 'Failed')}
      </div>
      ${
        run.status === 'ok'
          ? `<p class="text-ally-muted mt-2 text-sm">${escapeHtml(run.findingCount ?? 0)} findings, before joining the ones other engines also found</p>`
          : `<p class="mt-2 break-words text-sm">${escapeHtml(failure.summary)}</p>${
              failure.trace === undefined
                ? ''
                : `<details class="mt-2 text-sm">
                    <summary class="cursor-pointer">Technical details</summary>
                    <pre class="mt-1 whitespace-pre-wrap break-all font-mono text-xs"><code>${escapeHtml(failure.trace)}</code></pre>
                  </details>`
            }`
      }
    </div>
  `;
}

/** Says so when the number was computed by an older methodology. */
function renderScoringVersion(result: AuditResultJson): string {
  return scoreCaveats({ scoreVersion: result.score.version })
    .map(
      (caveat) =>
        `<and-alert class="mt-6 block" variant="default"><and-icon slot="icon" name="info"></and-icon>${escapeHtml(caveat)}. Run the audit again to get a current score.</and-alert>`,
    )
    .join('');
}

function wireExportButtons(result: AuditResultJson): void {
  const baseName = reportFileBaseName(result);

  document.querySelector('#export-json')?.addEventListener('click', () => {
    downloadBlob(`${baseName}.json`, JSON.stringify(result, null, 2), 'application/json');
  });

  document.querySelector('#export-md')?.addEventListener('click', () => {
    downloadBlob(`${baseName}.md`, toMarkdown(result), 'text/markdown');
  });

  document.querySelector('#export-pdf')?.addEventListener('click', () => {
    window.print();
  });
}

function reportFileBaseName(result: AuditResultJson): string {
  const hostname = safeHostname(result.target.url);
  const date = new Date(result.finishedAt).toISOString().slice(0, 10);
  return `ally-report-${hostname}-${date}`;
}

function safeHostname(url: string): string {
  try {
    return new URL(url).hostname;
  } catch {
    return 'report';
  }
}

function downloadBlob(filename: string, content: string, mimeType: string): void {
  const blob = new Blob([content], { type: mimeType });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  link.click();
  URL.revokeObjectURL(url);
}

function renderWcagReview(result: AuditResultJson): string {
  const wcag = result.wcagReview;
  const ai = result.aiReview;
  if (wcag === undefined) return '';
  const counts = countWcagStatuses(wcag.criteria);
  const reviewed = ai?.reviews.filter((review) => review.status === 'reviewed') ?? [];
  const flagged = reviewed.filter((review) => review.result?.outcome === 'potential-issue');

  return `
    <section id="wcag-review" class="mt-8" aria-labelledby="wcag-review-heading">
      <div class="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h2 id="wcag-review-heading" class="text-ally-ink text-xl font-bold">WCAG 2.2 A/AA Review</h2>
          <p class="text-ally-muted mt-1 text-sm">Dataset ${escapeHtml(wcag.standard.datasetRevision)}</p>
        </div>
        ${renderAiStatus(ai?.status)}
      </div>
      <div class="report-grid mt-4">
        ${renderMetric('Review coverage', `${escapeHtml(counts.coveragePercent)}% (${escapeHtml(counts.covered)} / ${escapeHtml(wcag.criteria.length)})`, 'success')}
        ${renderMetric('Automatically checked', counts.automated, 'success')}
        ${renderMetric('Behaviorally checked', counts.behavioral, 'accessibility')}
        ${renderMetric('AI-assisted review', aiReviewMetricValue(ai, reviewed.length), 'activity', reviewed.length === 0)}
        ${renderMetric('Manual review required', counts.manual, 'file-text')}
      </div>
      ${renderAiNotice(ai)}
      <and-card class="mt-4 block" padded="true">
        <ul class="space-y-3" role="list">
          ${wcag.criteria
            .filter(
              (criterion) =>
                criterion.automatedFindingCount > 0 ||
                criterion.aiReviewCount > 0 ||
                criterion.statuses.includes('not-yet-covered'),
            )
            .slice(0, 12)
            .map((criterion) => renderCriterionRow(criterion, ai))
            .join('')}
        </ul>
      </and-card>
      ${
        flagged.length === 0
          ? ''
          : `<div class="mt-4 space-y-3">${flagged.map(renderAiReview).join('')}</div>`
      }
    </section>
  `;
}

function renderAiStatus(status: AiReviewJson['status'] | undefined): string {
  switch (status) {
    case 'completed':
      return renderTag('success', 'AI review completed');
    case 'partial':
      return renderTag('warning', 'AI review incomplete');
    case 'failed':
      return renderTag('danger', 'AI review failed');
    case 'unavailable':
      return renderTag('warning', 'AI review unavailable');
    case 'pending':
      return renderTag('neutral', 'AI review in progress');
    case 'disabled':
    case undefined:
      return renderTag('neutral', 'AI review not requested');
  }
}

function countWcagStatuses(criteria: NonNullable<AuditResultJson['wcagReview']>['criteria']) {
  const covered = criteria.filter(
    (criterion) =>
      criterion.statuses.includes('automated-checked') ||
      criterion.statuses.includes('behaviorally-checked') ||
      criterion.statuses.includes('ai-reviewed'),
  ).length;
  return {
    covered,
    coveragePercent: criteria.length === 0 ? 0 : Math.round((covered / criteria.length) * 100),
    automated: criteria.filter((criterion) => criterion.statuses.includes('automated-checked'))
      .length,
    behavioral: criteria.filter((criterion) => criterion.statuses.includes('behaviorally-checked'))
      .length,
    manual: criteria.filter((criterion) => criterion.manualReviewRequired).length,
  };
}

function renderCriterionRow(
  criterion: NonNullable<AuditResultJson['wcagReview']>['criteria'][number],
  ai: AiReviewJson | undefined,
): string {
  const review = ai?.reviews.find(
    (item) => item.status === 'reviewed' && item.task.criterion === criterion.criterion.id,
  );
  return `
    <li class="border-b border-[var(--ally-secondary-border)] pb-3 last:border-b-0 last:pb-0">
      <div class="flex flex-wrap items-center justify-between gap-2">
        <h3 class="text-ally-ink text-sm font-semibold">
          ${escapeHtml(criterion.criterion.id)} ${escapeHtml(criterion.criterion.title)}
          <span class="text-ally-muted">Level ${escapeHtml(criterion.criterion.level)}</span>
        </h3>
        <and-badge variant="outline">${escapeHtml(review?.result?.outcome ?? criterion.statuses[0] ?? 'manual-review-required')}</and-badge>
      </div>
      <p class="text-ally-muted mt-1 text-sm">
        Automated evidence ${escapeHtml(criterion.automatedFindingCount)} · AI reviews ${escapeHtml(criterion.aiReviewCount)} · Human review ${criterion.manualReviewRequired ? 'recommended' : 'not expected'}
      </p>
    </li>
  `;
}

function renderAiReview(review: AiReviewJson['reviews'][number]): string {
  const result = review.result;
  if (result === undefined) return '';
  return `
    <and-card class="block" padded="true">
      <div class="flex flex-wrap items-center gap-2">
        ${renderTag(result.outcome === 'potential-issue' ? 'warning' : 'neutral', result.outcome.replaceAll('-', ' '))}
        <and-badge variant="outline">Confidence ${escapeHtml(result.confidence)}</and-badge>
      </div>
      <h3 class="text-ally-ink mt-3 font-semibold">${escapeHtml(review.task.criterion)} ${escapeHtml(review.task.rule.title)}</h3>
      <p class="text-ally-muted mt-2 text-sm leading-6">${escapeHtml(result.summary)}</p>
      ${
        result.suggestedReview === undefined
          ? ''
          : `<p class="text-ally-muted mt-2 text-sm leading-6">${escapeHtml(result.suggestedReview)}</p>`
      }
    </and-card>
  `;
}

/** What the reader has to know about the AI review before trusting its numbers. */
function renderAiNotice(ai: AiReviewJson | undefined): string {
  const notice = aiNotice(ai);
  return notice === ''
    ? ''
    : `<and-alert class="mt-4 block" variant="default"><and-icon slot="icon" name="info"></and-icon>${escapeHtml(notice)}</and-alert>`;
}

function aiReviewMetricValue(ai: AiReviewJson | undefined, reviewedCount: number): string {
  switch (ai?.status) {
    case 'completed':
    case 'partial':
      return String(reviewedCount);
    case 'unavailable':
      return 'Unavailable';
    case 'failed':
      return 'Failed';
    case 'pending':
      return 'In progress';
    case 'disabled':
    case undefined:
      return 'Not requested';
  }
}

function keyboardLabel(status: string): string {
  if (status === 'ok') return 'Checked';
  return status === 'failed' ? 'Failed' : 'Not checked';
}

function renderMetric(label: string, value: unknown, icon: string, muted = false): string {
  return `
    <and-card class="metric-card" padded="true">
      <div class="metric-row" and-layout="horizontal align:center justify:between gap:sm">
        <div class="min-w-0">
          <p class="text-ally-muted text-sm">${escapeHtml(label)}</p>
          <p class="metric-value mt-2${muted ? ' metric-value-muted' : ''}">${escapeHtml(value)}</p>
        </div>
        <span class="brand-icon shrink-0" aria-hidden="true">
          <and-icon name="${escapeHtml(icon)}" size="18"></and-icon>
        </span>
      </div>
    </and-card>
  `;
}

async function loadResult(auditId: string = id): Promise<AuditResultJson> {
  const response = await (samplePath === undefined
    ? fetch(`${apiBase}/api/audits/${encodeURIComponent(auditId)}/result`, {
        credentials: 'include',
      })
    : fetch(samplePath));
  if (response.status === 401) throw new Error('Sign in to view this audit report.');
  if (!response.ok) throw new Error('The report is not available yet.');
  return (await response.json()) as AuditResultJson;
}

/** The report is complete without this, so whatever goes wrong here stays here. */
async function showComparison(result: AuditResultJson): Promise<void> {
  const response = await fetch(`${apiBase}/api/audits`, { credentials: 'include' });
  if (!response.ok) return;
  const { audits } = (await response.json()) as { audits: Parameters<typeof previousAudit>[0] };
  const previous = previousAudit(audits, id);
  if (previous === undefined) return;

  const before = await loadResult(previous.id);
  const place = document.querySelector('#comparison');
  if (place !== null) place.innerHTML = renderComparison(before, result);
}

/** The AI review is added to the report after it is published, so look again for a while. */
async function waitForAiReview(): Promise<void> {
  for (let attempt = 0; attempt < AI_REVIEW_CHECKS; attempt += 1) {
    await new Promise((resolve) => window.setTimeout(resolve, AI_REVIEW_CHECK_MS));
    const result = await loadResult().catch(() => undefined);
    if (result === undefined || result.aiReview?.status === 'pending') continue;
    // Only this section changed: drawing the whole page again would move the reader.
    const section = document.querySelector('#wcag-review');
    if (section !== null) section.outerHTML = renderWcagReview(result);
    return;
  }
}

function showProblem(message: string): void {
  if (root === null) return;
  root.innerHTML = `
    <h1 class="text-ally-ink text-3xl font-bold">Report</h1>
    <p class="mt-4">${renderTag('danger', 'Not available')} ${escapeHtml(message)}</p>
    <p class="mt-4"><a class="underline underline-offset-2" href="/dashboard">Go to your audits</a></p>
  `;
}

if (id === '' && samplePath === undefined) {
  showProblem('This link has no audit in it.');
} else {
  loadResult()
    .then((result) => {
      render(result);
      if (samplePath !== undefined) return;
      if (result.aiReview?.status === 'pending') void waitForAiReview();
      showComparison(result).catch(() => undefined);
    })
    .catch((error: unknown) => {
      showProblem(error instanceof Error ? error.message : String(error));
    });
}
