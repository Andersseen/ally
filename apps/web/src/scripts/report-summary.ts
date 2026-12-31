import { elements, groupsOf } from './report-findings';
import { escapeHtml, missingEnginesMessage } from './report-sections';
import type { AuditResultJson } from './report-types';
import { renderTag } from './status-tag';

const TO_FIX_FIRST = 3;

/** What to do with this report, before any number. */
export function renderSummary(result: AuditResultJson): string {
  const first = groupsOf(result).slice(0, TO_FIX_FIRST);
  const missing = missingEnginesMessage(result);
  const review = result.manualReview?.length ?? 0;

  return `
    <section class="panel mt-6 space-y-4 p-4" aria-labelledby="summary-heading" data-testid="summary">
      <h2 id="summary-heading" class="text-ally-ink text-xl font-bold">Where to start</h2>
      ${
        first.length === 0
          ? `<p>${renderTag('success', 'Nothing to fix')} The engines that ran found no failures.</p>`
          : `<div>
              <p>${renderTag('danger', 'Fix first')}</p>
              <ol class="mt-2 list-decimal space-y-1 pl-5">
                ${first
                  .map(
                    (group, index) =>
                      `<li><a class="underline underline-offset-2" href="#group-${String(index + 1)}">${escapeHtml(group.title)}</a> · ${elements(group.findings.length)}, ${escapeHtml(group.severity)}</li>`,
                  )
                  .join('')}
              </ol>
            </div>`
      }
      ${
        missing === undefined
          ? ''
          : `<div data-testid="missing-engines"><p>${renderTag('warning', 'Incomplete audit')}</p><p class="mt-1 text-sm">${escapeHtml(missing)}</p></div>`
      }
      <div>
        <p>${renderTag('neutral', 'Review by hand')}</p>
        <p class="mt-1 text-sm">${
          review === 0
            ? 'The engines left no open questions. Automated tests still cover only part of WCAG, so try the page with a keyboard and a screen reader.'
            : `<a class="underline underline-offset-2" href="#manual-review-heading">${review === 1 ? '1 question' : `${String(review)} questions`}</a> the engines could not answer on their own.`
        }</p>
      </div>
    </section>
  `;
}
