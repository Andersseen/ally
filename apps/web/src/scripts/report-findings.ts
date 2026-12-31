import { groupFindings, SEVERITIES } from '@ally/core';
import type { AllyFinding, FindingGroup } from '@ally/core';
import { escapeHtml, renderOmittedFindings } from './report-sections';
import type { AuditResultJson, RemediationJson } from './report-types';
import { renderSeverity } from './status-tag';

/** Up to this many elements are shown without asking. */
const OPEN_UP_TO = 3;

type Group = FindingGroup<AllyFinding>;

export function groupsOf(result: Pick<AuditResultJson, 'findings'>): readonly Group[] {
  // Reports from before there were sources still have to open.
  return groupFindings(
    (result.findings ?? []).map((finding) => ({ ...finding, sources: finding.sources ?? [] })),
  );
}

export function elements(count: number): string {
  return count === 1 ? '1 element' : `${String(count)} elements`;
}

/** The findings by rule, with their filters. Connected by `wireFindingFilters`. */
export function renderFindings(result: AuditResultJson): string {
  const groups = groupsOf(result);
  const remediations = result.remediations ?? {};

  return `
    <section class="mt-8" aria-labelledby="findings-heading">
      <h2 id="findings-heading" class="text-ally-ink text-xl font-bold">Findings</h2>
      ${renderAdviceNotice(result)}
      ${renderOmittedFindings(result)}
      ${
        groups.length === 0
          ? '<and-card class="mt-3 block" padded="true"><p class="text-ally-muted">No automated findings were reported.</p></and-card>'
          : `${renderFilters(result)}
             <ul class="mt-4 space-y-3" role="list">
               ${groups.map((group, index) => renderGroup(group, index, remediations)).join('')}
             </ul>
             <p class="text-ally-muted mt-4" data-empty-message hidden>No findings match these filters.</p>`
      }
    </section>
  `;
}

function renderAdviceNotice(result: AuditResultJson): string {
  const text =
    result.options?.recommendations !== true
      ? 'Fix recommendations were not requested for this audit. Turn on “Recommendations” before the next one to include them.'
      : Object.keys(result.remediations ?? {}).length === 0
        ? 'Ally has no specific advice for what this audit found.'
        : '';
  return text === '' ? '' : `<p class="text-ally-muted mt-1 text-sm">${text}</p>`;
}

function renderFilters(result: AuditResultJson): string {
  const findings = result.findings ?? [];
  const names = new Map(result.engines?.map(({ engine }) => [engine.id, engine.name]));
  names.set('keyboard', 'Keyboard analysis');

  const severities = SEVERITIES.filter((severity) =>
    findings.some((finding) => finding.severity === severity),
  );
  const engines = [...new Set(findings.flatMap(({ engineIds }) => engineIds))].sort();
  const criteria = [...new Set(findings.flatMap(({ wcag }) => (wcag ?? []).map(({ id }) => id)))];
  criteria.sort((a, b) => a.localeCompare(b, 'en', { numeric: true }));

  const boxes = (name: string, legend: string, values: readonly (readonly [string, string])[]) => `
    <fieldset>
      <legend class="text-ally-ink text-sm font-semibold">${legend}</legend>
      <div class="mt-1 flex flex-wrap gap-x-4 gap-y-1">
        ${values
          .map(
            ([value, label]) =>
              `<label class="flex min-h-6 items-center gap-2 text-sm"><input type="checkbox" name="${name}" value="${escapeHtml(value)}" checked class="size-4" />${escapeHtml(label)}</label>`,
          )
          .join('')}
      </div>
    </fieldset>`;

  return `
    <div role="group" class="panel mt-4 space-y-4 p-4" data-finding-filters aria-label="Filter findings" data-print-hide>
      ${boxes(
        'severity',
        'Severity',
        severities.map((severity) => [
          severity,
          severity.charAt(0).toUpperCase() + severity.slice(1),
        ]),
      )}
      ${boxes(
        'engine',
        'Engine',
        engines.map((engine) => [engine, names.get(engine) ?? engine]),
      )}
      <div class="flex flex-wrap items-center gap-3">
        <label class="text-ally-ink text-sm font-semibold" for="filter-criterion">WCAG criterion</label>
        <select id="filter-criterion" name="criterion" class="plain-control">
          <option value="">All</option>
          ${criteria.map((id) => `<option value="${escapeHtml(id)}">${escapeHtml(id)}</option>`).join('')}
        </select>
        <button type="button" class="plain-control" data-reset-filters>Show all</button>
        <p class="text-ally-muted text-sm" role="status" data-filter-status></p>
      </div>
    </div>
  `;
}

function renderGroup(
  group: Group,
  index: number,
  remediations: NonNullable<AuditResultJson['remediations']>,
): string {
  const { findings } = group;
  const id = `group-${String(index + 1)}`;
  const criteria = [
    ...new Set(findings.flatMap(({ wcag }) => (wcag ?? []).map((item) => item.id))),
  ];
  const description = findings.find((finding) => (finding.description ?? '') !== '')?.description;
  const remediation = findings.map((finding) => remediations[finding.id]).find(Boolean);
  const links = [...new Set(findings.flatMap((finding) => finding.helpUrls ?? []))].slice(0, 3);

  return `
    <li id="${id}" class="panel p-4" data-finding-group tabindex="-1">
      <article aria-labelledby="${id}-title">
        ${renderSeverity(group.severity)}
        <h3 id="${id}-title" class="text-ally-ink mt-2 break-words font-semibold">
          ${escapeHtml(group.title)} · <span data-group-count>${elements(findings.length)}</span>
        </h3>
        ${criteria.length === 0 ? '' : `<p class="text-ally-muted mt-1 text-sm">WCAG ${escapeHtml(criteria.join(', '))}</p>`}
        ${
          description === undefined
            ? ''
            : `<p class="text-ally-muted mt-2 break-words text-sm leading-6">${escapeHtml(description)}</p>`
        }
        ${remediation === undefined ? '' : renderRemediation(remediation)}
        <details class="mt-3"${findings.length <= OPEN_UP_TO ? ' open' : ''}>
          <summary class="cursor-pointer text-sm font-semibold">Where it happens</summary>
          <ul class="mt-2" role="list">${findings.map(renderFinding).join('')}</ul>
        </details>
        ${
          links.length === 0
            ? ''
            : `<p class="mt-3 text-sm">Documentation: ${links
                .map(
                  (url, number) =>
                    `<a class="break-all underline underline-offset-2" href="${escapeHtml(url)}">${escapeHtml(hostOf(url))}${links.length > 1 ? ` (${String(number + 1)})` : ''}</a>`,
                )
                .join(', ')}</p>`
        }
      </article>
    </li>
  `;
}

function renderFinding(finding: AllyFinding): string {
  const { target } = finding;
  const place = target?.selector ?? target?.path ?? '';
  const name = [
    target?.tagName === undefined
      ? ''
      : `<span class="font-mono text-xs">&lt;${escapeHtml(target.tagName)}&gt;</span>`,
    escapeHtml(target?.label ?? ''),
  ]
    .filter(Boolean)
    .join(' ');

  return `
    <li class="border-t border-[var(--ally-secondary-border)] py-3"
      data-finding
      data-severity="${escapeHtml(finding.severity)}"
      data-engine="${escapeHtml(finding.engineIds.join(' '))}"
      data-criterion="${escapeHtml((finding.wcag ?? []).map(({ id }) => id).join(' '))}">
      ${name === '' ? '' : `<p class="break-words text-sm">${name}</p>`}
      ${place === '' ? (name === '' ? '<p class="text-ally-muted text-sm">The whole page.</p>' : '') : `<p class="text-ally-muted break-all font-mono text-xs">${escapeHtml(place)}</p>`}
      ${
        target?.html === undefined
          ? ''
          : `<pre class="mt-1 whitespace-pre-wrap break-all font-mono text-xs"><code>${escapeHtml(target.html)}</code></pre>`
      }
      <p class="text-ally-muted mt-1 text-xs">Found by ${escapeHtml(finding.engineIds.join(', '))}</p>
    </li>
  `;
}

function hostOf(url: string): string {
  try {
    return new URL(url).hostname;
  } catch {
    return url;
  }
}

function renderRemediation(remediation: RemediationJson): string {
  return `
    <div class="remediation px-3 py-3">
      <div class="flex flex-wrap items-baseline justify-between gap-2">
        <h4 class="text-sm font-semibold text-ally-ink">Fix recommendation</h4>
        <span class="text-xs text-ally-muted">Confidence: ${escapeHtml(remediation.confidence)}</span>
      </div>
      <p class="mt-2 text-sm font-semibold">${escapeHtml(remediation.summary)}</p>
      <p class="mt-1 text-sm text-ally-muted">${escapeHtml(remediation.why)}</p>
      <ol class="mt-2 list-decimal space-y-1 pl-5 text-sm">
        ${remediation.steps.map((step) => `<li>${escapeHtml(step)}</li>`).join('')}
      </ol>
      ${
        remediation.goodExample === undefined && remediation.badExample === undefined
          ? ''
          : `<div class="mt-3 grid gap-2 md:grid-cols-2">
              ${renderCodeExample('Good example', remediation.goodExample)}
              ${renderCodeExample('Avoid', remediation.badExample)}
            </div>`
      }
      ${
        remediation.references === undefined || remediation.references.length === 0
          ? ''
          : `<ul class="mt-3 space-y-1" role="list">
              ${remediation.references
                .map(
                  (reference) =>
                    `<li class="text-xs"><a class="underline decoration-slate-400 underline-offset-2 hover:decoration-current" href="${escapeHtml(reference.url)}">${escapeHtml(reference.label)}</a></li>`,
                )
                .join('')}
            </ul>`
      }
    </div>
  `;
}

function renderCodeExample(label: string, value: string | undefined): string {
  if (value === undefined) return '';
  return `
    <div>
      <p class="text-xs font-semibold text-ally-muted">${escapeHtml(label)}</p>
      <pre class="mt-1 whitespace-pre-wrap break-all rounded border border-[var(--ally-secondary-border)] bg-[var(--ally-field-bg)] p-2 font-mono text-xs"><code>${escapeHtml(value)}</code></pre>
    </div>
  `;
}
