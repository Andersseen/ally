import type { AllyFinding } from './dedupe.js';
import { ruleKey } from './limit-findings.js';
import { compareSeverity } from './severity.js';
import type { Severity } from './severity.js';

/** One problem and everywhere it happens, which is how somebody fixes it. */
export interface FindingGroup<T> {
  readonly key: string;
  readonly title: string;
  readonly severity: Severity;
  readonly findings: readonly T[];
}

type Groupable = Pick<AllyFinding, 'category' | 'severity' | 'sources' | 'title'>;

/**
 * Categories that are a single problem whichever engine reports it. Their titles
 * quote each element's own numbers, so none of them serves for the whole group.
 */
const SINGLE_PROBLEM: Partial<Record<AllyFinding['category'], string>> = {
  'color-contrast': 'Insufficient contrast',
};

function groupKey(finding: Groupable): string {
  return SINGLE_PROBLEM[finding.category] === undefined ? ruleKey(finding) : finding.category;
}

/** Groups findings by rule: the most severe first, and then the most repeated. */
export function groupFindings<T extends Groupable>(
  findings: readonly T[],
): readonly FindingGroup<T>[] {
  const groups = new Map<string, T[]>();
  for (const finding of findings) {
    const key = groupKey(finding);
    const group = groups.get(key);
    if (group === undefined) groups.set(key, [finding]);
    else group.push(finding);
  }

  return [...groups]
    .flatMap(([key, group]) => {
      const sorted = group.toSorted((a, b) => compareSeverity(a.severity, b.severity));
      const [worst] = sorted;
      if (worst === undefined) return [];
      const title = SINGLE_PROBLEM[worst.category] ?? worst.title;
      return [{ key, title, severity: worst.severity, findings: sorted }];
    })
    .toSorted(
      (a, b) => compareSeverity(a.severity, b.severity) || b.findings.length - a.findings.length,
    );
}
