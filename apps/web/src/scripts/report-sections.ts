/**
 * The parts of the hosted report that say how far to trust its number: engines
 * that did not run, questions left to a person, AAA-only findings and markup
 * validation.
 *
 * Every field is optional because stored reports are years of artifacts, and
 * the ones from before scoring version 2 carry none of these lists.
 */
export interface TargetJson {
  readonly selector?: string;
  readonly path?: string;
  readonly html?: string;
  readonly label?: string;
}

export interface ReportExtras {
  readonly engines?: readonly {
    readonly status: 'ok' | 'failed';
    readonly engine: { readonly name: string };
  }[];
  readonly manualReview?: readonly {
    readonly title: string;
    readonly engineId: string;
    readonly rawSeverity?: string;
    readonly occurrences: number;
    readonly wcag: readonly { readonly id: string; readonly level?: string }[];
    readonly targets: readonly TargetJson[];
  }[];
  readonly aaaFindings?: readonly {
    readonly title: string;
    readonly wcag?: readonly { readonly id: string }[];
    readonly target?: TargetJson;
  }[];
  readonly markupValidation?: MarkupJson;
  readonly omittedFindings?: {
    readonly limit: number;
    readonly rules: readonly {
      readonly title: string;
      readonly stored: number;
      readonly total: number;
    }[];
  };
}

interface MarkupIssueJson {
  readonly severity: string;
  readonly message: string;
  readonly line?: number;
  readonly column?: number;
  readonly extract?: string;
}

type MarkupJson =
  | {
      readonly status: 'ok';
      readonly errors: readonly MarkupIssueJson[];
      readonly warnings: readonly MarkupIssueJson[];
      readonly info?: readonly MarkupIssueJson[];
    }
  | { readonly status: 'failed'; readonly error: { readonly message: string } };

export function escapeHtml(value: unknown): string {
  return String(value)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

/** Not `and-alert`: its destructive text is under 4.5:1 on the light theme. */
const WARNING =
  'rounded-md border border-amber-600 bg-amber-50 px-4 py-3 text-sm text-amber-950 dark:bg-amber-950 dark:text-amber-100';

/** What to say when an engine failed, or `undefined` when all of them ran. */
export function missingEnginesMessage(result: ReportExtras): string | undefined {
  const engines = result.engines ?? [];
  const missing = engines.filter((run) => run.status === 'failed').map((run) => run.engine.name);
  if (missing.length === 0) return undefined;

  return (
    `${String(missing.length)} of ${String(engines.length)} engines did not run: ${missing.join(', ')}. ` +
    'This audit checked less than it should have, so the score is not comparable with an audit where every engine ran.'
  );
}

export function renderMissingEngines(result: ReportExtras): string {
  const message = missingEnginesMessage(result);
  return message === undefined
    ? ''
    : `<div class="${WARNING} mt-6" data-testid="missing-engines">${escapeHtml(message)}</div>`;
}

function places(count: number): string {
  return count === 1 ? '1 place' : `${String(count)} places`;
}

function targetText(target: TargetJson): string {
  return target.selector ?? target.path ?? target.html ?? target.label ?? '';
}

function details(item: NonNullable<ReportExtras['manualReview']>[number]): string {
  return [
    places(item.occurrences),
    ...(item.wcag.length === 0 ? [] : [`WCAG ${item.wcag.map(({ id }) => id).join(', ')}`]),
    item.rawSeverity === undefined ? item.engineId : `${item.engineId} (${item.rawSeverity})`,
  ].join(' · ');
}

function section(id: string, title: string, intro: string, body: string): string {
  return `
    <section class="mt-8" aria-labelledby="${id}">
      <h2 id="${id}" class="text-ally-ink text-xl font-bold">${title}</h2>
      <p class="text-ally-muted mt-1 text-sm">${intro}</p>
      ${body}
    </section>
  `;
}

const ROW = 'border-b border-[var(--ally-secondary-border)] py-3 last:border-b-0';

export function renderManualReview(result: ReportExtras): string {
  const items = result.manualReview ?? [];
  if (items.length === 0) return '';

  const rows = items
    .map(
      (item) => `
        <li class="${ROW}">
          <h3 class="text-ally-ink break-words text-sm font-semibold">${escapeHtml(item.title)}</h3>
          <p class="text-ally-muted mt-1 text-sm">${escapeHtml(details(item))}</p>
          ${
            item.targets.length === 0
              ? ''
              : `<details class="mt-2">
                  <summary class="cursor-pointer text-sm">${
                    item.targets.length < item.occurrences
                      ? `Where: first ${String(item.targets.length)} of ${String(item.occurrences)}`
                      : 'Where'
                  }</summary>
                  <ul class="mt-1 space-y-1 break-all font-mono text-xs" role="list">
                    ${item.targets.map((target) => `<li>${escapeHtml(targetText(target))}</li>`).join('')}
                  </ul>
                </details>`
          }
        </li>`,
    )
    .join('');

  return section(
    'manual-review-heading',
    'Manual review',
    'Questions the engines could not answer on their own. Someone has to look. They are not failures and they do not change the score.',
    `<and-card class="mt-3 block" padded="true"><ul role="list">${rows}</ul></and-card>`,
  );
}

export function renderAaaFindings(result: ReportExtras): string {
  const findings = result.aaaFindings ?? [];
  if (findings.length === 0) return '';

  const rows = findings
    .map(
      (finding) => `
        <li class="${ROW}">
          <h3 class="text-ally-ink break-words text-sm font-semibold">${escapeHtml(finding.title)}</h3>
          <p class="text-ally-muted mt-1 break-all text-sm">WCAG ${escapeHtml((finding.wcag ?? []).map(({ id }) => id).join(', '))}${
            finding.target === undefined
              ? ''
              : ` · <span class="font-mono text-xs">${escapeHtml(targetText(finding.target))}</span>`
          }</p>
        </li>`,
    )
    .join('');

  return section(
    'aaa-heading',
    'Level AAA only',
    'Improvements beyond level AA. They do not change the score.',
    `<and-card class="mt-3 block" padded="true"><ul role="list">${rows}</ul></and-card>`,
  );
}

function issuesOf(markup: Extract<MarkupJson, { status: 'ok' }>): readonly MarkupIssueJson[] {
  return [...markup.errors, ...markup.warnings, ...(markup.info ?? [])];
}

function position(issue: MarkupIssueJson): string {
  return issue.line === undefined
    ? ''
    : ` (line ${String(issue.line)}${issue.column === undefined ? '' : `, column ${String(issue.column)}`})`;
}

export function renderMarkupValidation(result: ReportExtras): string {
  const markup = result.markupValidation;
  if (markup === undefined) return '';

  const intro =
    'What the Nu HTML Checker says about the HTML the server sent. It does not change the score.';

  if (markup.status === 'failed') {
    return section(
      'markup-heading',
      'HTML validation',
      intro,
      `<div class="${WARNING} mt-3">HTML validation did not run: ${escapeHtml(markup.error.message)}</div>`,
    );
  }

  const issues = issuesOf(markup);
  const body =
    issues.length === 0
      ? '<and-card class="mt-3 block" padded="true"><p class="text-sm">No problems found in the HTML.</p></and-card>'
      : `<p class="mt-2 text-sm">${String(markup.errors.length)} errors · ${String(markup.warnings.length)} warnings</p>
         <and-card class="mt-3 block" padded="true"><ul role="list">${issues
           .map(
             (issue) => `
              <li class="${ROW} text-sm">
                <p class="break-words"><strong>${escapeHtml(issue.severity)}</strong>${escapeHtml(position(issue))}: ${escapeHtml(issue.message)}</p>
                ${
                  issue.extract === undefined
                    ? ''
                    : `<pre class="text-ally-muted mt-1 whitespace-pre-wrap break-all font-mono text-xs"><code>${escapeHtml(issue.extract)}</code></pre>`
                }
              </li>`,
           )
           .join('')}</ul></and-card>`;

  return section('markup-heading', 'HTML validation', intro, body);
}

/** The same four sections for the Markdown export. */
export function extrasMarkdown(result: ReportExtras): readonly string[] {
  const lines: string[] = [];
  const missing = missingEnginesMessage(result);
  const review = result.manualReview ?? [];
  const aaa = result.aaaFindings ?? [];
  const markup = result.markupValidation;

  if (missing !== undefined) lines.push(`> **Incomplete audit.** ${missing}`, '');

  const omitted = omittedLines(result);
  if (omitted.length > 0) {
    lines.push('Not every element is listed:', '', ...omitted.map((line) => `- ${line}`), '');
  }

  if (review.length > 0) {
    lines.push(`## Manual review (${String(review.length)}, not scored)`, '');
    for (const item of review) lines.push(`- [ ] ${item.title} — ${details(item)}`);
    lines.push('');
  }

  if (aaa.length > 0) {
    lines.push(`## Level AAA only (${String(aaa.length)}, not scored)`, '');
    for (const finding of aaa) lines.push(`- ${finding.title}`);
    lines.push('');
  }

  if (markup !== undefined) {
    lines.push('## HTML validation (not scored)', '');
    if (markup.status === 'failed') lines.push(`Did not run: ${markup.error.message}`);
    else if (issuesOf(markup).length === 0) lines.push('No problems found in the HTML.');
    else {
      for (const issue of issuesOf(markup)) {
        lines.push(`- **${issue.severity}**${position(issue)}: ${issue.message}`);
      }
    }
    lines.push('');
  }

  return lines;
}

/** What the reader has to know about the AI review, or nothing when it went well. */
export function aiNotice(
  ai:
    | {
        readonly status: string;
        readonly reviews: readonly { readonly status: string }[];
      }
    | undefined,
): string {
  const failed = ai?.reviews.filter((review) => review.status === 'failed').length ?? 0;
  switch (ai?.status) {
    case undefined:
    case 'disabled':
      return 'AI-assisted review was not requested for this audit, so no Workers AI calls were made. The coverage above reflects automated and behavioral checks only. Enable “AI-assisted WCAG review” before running the next audit to include it.';
    case 'pending':
      return 'The AI-assisted review is still running and will appear here. Everything else in this report is final.';
    case 'partial':
      return `The AI-assisted review is incomplete: ${String(failed)} of ${String(ai.reviews.length)} questions got no answer. Review those criteria by hand.`;
    case 'failed':
      return 'The AI-assisted review failed. The rest of the report is complete.';
    case 'unavailable':
      return 'AI-assisted review unavailable. Deterministic audit results are still complete.';
    default:
      return '';
  }
}

/** Which findings the report leaves out, because their rule broke too many times. */
export function omittedLines(result: Pick<ReportExtras, 'omittedFindings'>): readonly string[] {
  return (result.omittedFindings?.rules ?? []).map(
    (rule) => `${rule.title}: showing ${String(rule.stored)} of ${String(rule.total)}`,
  );
}

export function renderOmittedFindings(result: Pick<ReportExtras, 'omittedFindings'>): string {
  const lines = omittedLines(result);
  return lines.length === 0
    ? ''
    : `<and-alert class="mt-3 block" variant="default"><and-icon slot="icon" name="info"></and-icon><div>This page breaks some rules so many times that not every element is listed. The score counts all of them.<ul class="mt-2 list-disc pl-5">${lines.map((line) => `<li>${escapeHtml(line)}</li>`).join('')}</ul></div></and-alert>`;
}
