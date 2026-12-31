import type { FindingTarget, NormalizedFinding } from './finding.js';
import type { WcagCriterion } from './wcag.js';

/** Elements kept per item. The count is always exact; the examples are not all of them. */
const MAX_TARGETS = 10;

/**
 * Something an engine could not decide and a person has to look at.
 *
 * One entry per question, not per element: "check that the link text makes
 * sense" is one thing to do, however many links the page has.
 */
export interface ManualReviewItem {
  /** Stable within an audit: `review-0001`, in the order the engines reported. */
  readonly id: string;
  readonly engineId: string;
  readonly ruleId: string;
  /** The engine's own word for this kind of result, such as `warning`. */
  readonly rawSeverity?: string;
  readonly title: string;
  readonly helpUrl?: string;
  readonly wcag: readonly WcagCriterion[];
  /** Times the engine asked this question on the page. */
  readonly occurrences: number;
  /** The first few elements concerned. */
  readonly targets: readonly FindingTarget[];
}

/** Collapses an engine's questions into one item per distinct question. */
export function collectManualReview(
  findings: readonly NormalizedFinding[],
): readonly ManualReviewItem[] {
  const groups = new Map<string, NormalizedFinding[]>();

  for (const finding of findings) {
    const key = JSON.stringify([
      finding.engineId,
      finding.ruleId,
      finding.rawSeverity,
      finding.title,
    ]);
    const group = groups.get(key);
    if (group === undefined) groups.set(key, [finding]);
    else group.push(finding);
  }

  return [...groups.values()].flatMap((group, index) => {
    const first = group[0];
    if (first === undefined) return [];

    return [
      {
        id: `review-${String(index + 1).padStart(4, '0')}`,
        engineId: first.engineId,
        ruleId: first.ruleId,
        ...(first.rawSeverity === undefined ? {} : { rawSeverity: first.rawSeverity }),
        title: first.title,
        ...(first.helpUrl === undefined ? {} : { helpUrl: first.helpUrl }),
        wcag: first.wcag,
        occurrences: group.length,
        targets: group
          .flatMap((finding) => (finding.target === undefined ? [] : [finding.target]))
          .slice(0, MAX_TARGETS),
      },
    ];
  });
}
