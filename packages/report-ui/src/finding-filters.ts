/**
 * The filters of a list of findings, for both report pages.
 *
 * Every finding is already in the HTML and carries what it is filtered by as data
 * attributes, so the page is complete before this runs and if it never does.
 */

/** What a finding says about itself. One name can have several values. */
export type FindingFacts = Readonly<Record<string, readonly string[]>>;
/** What is chosen in each filter on the page. */
export type FindingSelection = Readonly<Record<string, readonly string[]>>;

/** Whether it has something of what is chosen in every filter. */
export function matchesFilters(facts: FindingFacts, selection: FindingSelection): boolean {
  return Object.entries(selection).every(([name, chosen]) =>
    (facts[name] ?? []).some((value) => chosen.includes(value)),
  );
}

/** The filter `criterion` reads `data-criterion`, and so on. */
const FILTERS = ['severity', 'standard', 'level', 'engine', 'criterion'] as const;

function readFacts(finding: HTMLElement): FindingFacts {
  return Object.fromEntries(
    FILTERS.map((name) => [name, (finding.dataset[name] ?? '').split(' ').filter(Boolean)]),
  );
}

function readSelection(form: HTMLElement): FindingSelection {
  const selection: Record<string, string[]> = {};
  for (const name of FILTERS) {
    const boxes = [...form.querySelectorAll<HTMLInputElement>(`input[name="${name}"]`)];
    if (boxes.length > 0) {
      selection[name] = boxes.filter((box) => box.checked).map((box) => box.value);
    }
    const value = form.querySelector<HTMLSelectElement>(`select[name="${name}"]`)?.value ?? '';
    if (value !== '') selection[name] = [value];
  }
  return selection;
}

/**
 * Connects the filters inside `root`:
 *
 * - `[data-finding-filters]` with checkboxes or selects named as in `FILTERS`,
 *   `[data-reset-filters]` and `[data-filter-status]`.
 * - `[data-finding]` for each finding, maybe inside a `[data-finding-group]`, which
 *   hides when it is left empty and shows its number in `[data-group-count]`.
 * - `[data-empty-message]`, for when nothing matches.
 */
export function wireFindingFilters(root: ParentNode): void {
  const form = root.querySelector<HTMLElement>('[data-finding-filters]');
  const status = root.querySelector<HTMLElement>('[data-filter-status]');
  if (form === null || status === null) return;

  const empty = root.querySelector<HTMLElement>('[data-empty-message]');
  const groups = [...root.querySelectorAll<HTMLElement>('[data-finding-group]')];
  const findings = [...root.querySelectorAll<HTMLElement>('[data-finding]')].map((element) => ({
    element,
    facts: readFacts(element),
  }));

  const apply = (): void => {
    const selection = readSelection(form);
    let visible = 0;
    for (const { element, facts } of findings) {
      element.hidden = !matchesFilters(facts, selection);
      if (!element.hidden) visible += 1;
    }
    for (const group of groups) {
      const left = group.querySelectorAll('[data-finding]:not([hidden])').length;
      group.hidden = left === 0;
      const count = group.querySelector('[data-group-count]');
      if (count !== null) count.textContent = left === 1 ? '1 element' : `${String(left)} elements`;
    }
    status.textContent = `Showing ${String(visible)} of ${String(findings.length)} findings`;
    if (empty !== null) empty.hidden = visible !== 0;
  };

  form.addEventListener('change', apply);
  form.querySelector('[data-reset-filters]')?.addEventListener('click', () => {
    for (const box of form.querySelectorAll<HTMLInputElement>('input[type="checkbox"]')) {
      box.checked = true;
    }
    for (const select of form.querySelectorAll('select')) select.value = '';
    apply();
  });

  apply();
}
