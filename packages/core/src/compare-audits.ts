import type { AuditResult } from './audit.js';
import type { AllyFinding } from './dedupe.js';
import { ruleKey } from './limit-findings.js';

export interface AuditComparison {
  /** Were there and are gone. */
  readonly resolved: readonly AllyFinding[];
  /** Were not there. */
  readonly added: readonly AllyFinding[];
  /** Are still there. */
  readonly pending: readonly AllyFinding[];
  /**
   * In one audit and not in the other, which did not look for them: the engine did
   * not run there, or the report left that rule's findings out. Nobody knows.
   */
  readonly unknown: readonly AllyFinding[];
}

export type ComparableAudit = Pick<
  AuditResult,
  'coverage' | 'engines' | 'findings' | 'omittedFindings'
>;

/** The same problem on the same element. Ids only mean something inside one audit. */
function identity(finding: AllyFinding): string {
  const { target } = finding;
  const place = target?.path ?? target?.selector ?? target?.html ?? '';
  const rule = finding.category === 'other' ? (finding.sources[0]?.ruleId ?? '') : '';
  return [finding.category, finding.standard, rule, place].join('|');
}

function checkedBy(audit: ComparableAudit): (finding: AllyFinding) => boolean {
  const engines = new Set(
    audit.engines.filter((run) => run.status === 'ok').map((run) => run.engine.id),
  );
  if (audit.coverage.keyboardAnalysis === 'ok') engines.add('keyboard');
  const cut = new Set(audit.omittedFindings?.rules.map((rule) => rule.key));

  return (finding) =>
    finding.engineIds.some((engine) => engines.has(engine)) && !cut.has(ruleKey(finding));
}

/** What changed between two audits of the same page. */
export function compareAudits(before: ComparableAudit, after: ComparableAudit): AuditComparison {
  const left = new Map<string, AllyFinding[]>();
  for (const finding of before.findings) {
    const key = identity(finding);
    left.set(key, [...(left.get(key) ?? []), finding]);
  }

  const pending: AllyFinding[] = [];
  const onlyAfter: AllyFinding[] = [];
  for (const finding of after.findings) {
    const match = left.get(identity(finding))?.shift();
    (match === undefined ? onlyAfter : pending).push(finding);
  }
  const onlyBefore = [...left.values()].flat();

  const wasChecked = checkedBy(before);
  const isChecked = checkedBy(after);
  return {
    resolved: onlyBefore.filter(isChecked),
    added: onlyAfter.filter(wasChecked),
    pending,
    unknown: [
      ...onlyBefore.filter((finding) => !isChecked(finding)),
      ...onlyAfter.filter((finding) => !wasChecked(finding)),
    ],
  };
}
