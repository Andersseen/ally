import { compareAudits } from '@ally/core';
import type { AllyFinding, ComparableAudit } from '@ally/core';
import { groupsOf } from './report-findings';
import { escapeHtml } from './report-sections';
import type { AuditResultJson } from './report-types';
import { renderTag } from './status-tag';

interface ListedAudit {
  readonly id: string;
  readonly url: string;
  readonly status: string;
}

/** The finished audit of the same page just before this one. The list is newest first. */
export function previousAudit(audits: readonly ListedAudit[], id: string): ListedAudit | undefined {
  const index = audits.findIndex((audit) => audit.id === id);
  if (index === -1) return undefined;
  return audits
    .slice(index + 1)
    .find((audit) => audit.url === audits[index]?.url && audit.status === 'completed');
}

/** What changed since the last audit of this page. */
export function renderComparison(before: AuditResultJson, after: AuditResultJson): string {
  const { resolved, added, pending, unknown } = compareAudits(
    comparable(before),
    comparable(after),
  );
  const date = new Date(before.finishedAt).toLocaleDateString(undefined, { dateStyle: 'medium' });

  return `
    <section class="panel mt-6 p-4" aria-labelledby="comparison-heading">
      <h2 id="comparison-heading" class="text-ally-ink text-xl font-bold">Since the audit of ${escapeHtml(date)}</h2>
      <p class="mt-2 flex flex-wrap gap-2">
        ${renderTag('success', `${String(resolved.length)} resolved`)}
        ${renderTag(added.length === 0 ? 'neutral' : 'danger', `${String(added.length)} new`)}
        ${renderTag(pending.length === 0 ? 'neutral' : 'warning', `${String(pending.length)} pending`)}
      </p>
      ${renderList('Resolved', resolved)}
      ${renderList('New', added)}
      ${
        unknown.length === 0
          ? ''
          : `<p class="text-ally-muted mt-3 text-sm">${String(unknown.length)} more cannot be compared: one of the two audits did not look for them, or did not keep them all.</p>`
      }
    </section>
  `;
}

function renderList(label: string, findings: readonly AllyFinding[]): string {
  if (findings.length === 0) return '';
  return `
    <details class="mt-3 text-sm">
      <summary class="cursor-pointer font-semibold">${label}</summary>
      <ul class="mt-1 list-disc space-y-1 pl-5">
        ${groupsOf({ findings })
          .map((group) => `<li>${escapeHtml(group.title)} · ${String(group.findings.length)}</li>`)
          .join('')}
      </ul>
    </details>
  `;
}

function comparable(result: AuditResultJson): ComparableAudit {
  return {
    ...result,
    engines: result.engines ?? [],
    findings: result.findings ?? [],
  } as unknown as ComparableAudit;
}
