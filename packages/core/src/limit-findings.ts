import type { AuditResult } from './audit.js';
import type { AllyFinding } from './dedupe.js';

/** Enough to see where a problem repeats. The rest is the same fix again. */
export const DEFAULT_FINDINGS_PER_RULE = 100;

export interface OmittedFindings {
  /** How many findings of one rule are kept. */
  readonly limit: number;
  readonly rules: readonly {
    /** See {@link ruleKey}. */
    readonly key: string;
    readonly title: string;
    readonly stored: number;
    readonly total: number;
  }[];
}

/** Identifies the rule behind a finding: the first engine's own, in its category. */
export function ruleKey(finding: Pick<AllyFinding, 'category' | 'sources'>): string {
  const source = finding.sources[0];
  return `${finding.category}:${source?.engineId ?? ''}:${source?.ruleId ?? ''}`;
}

/**
 * Keeps a page that breaks one rule thousands of times from producing a report
 * nobody can open. The score and the summary were computed from everything and
 * are not touched, and the result says what is missing.
 */
export function limitFindings(
  result: AuditResult,
  limit: number = DEFAULT_FINDINGS_PER_RULE,
): AuditResult {
  const rules = new Map<string, { key: string; title: string; stored: number; total: number }>();
  const dropped = new Set<string>();

  const keep = (finding: AllyFinding): boolean => {
    const key = ruleKey(finding);
    const rule = rules.get(key) ?? { key, title: finding.title, stored: 0, total: 0 };
    rules.set(key, rule);
    rule.total += 1;
    if (rule.stored >= limit) {
      dropped.add(finding.id);
      return false;
    }
    rule.stored += 1;
    return true;
  };

  const findings = result.findings.filter(keep);
  const aaaFindings = result.aaaFindings.filter(keep);
  if (dropped.size === 0) return result;

  return {
    ...result,
    findings,
    aaaFindings,
    ...(result.remediations === undefined
      ? {}
      : {
          remediations: Object.fromEntries(
            Object.entries(result.remediations).filter(([id]) => !dropped.has(id)),
          ),
        }),
    omittedFindings: {
      limit,
      rules: [...rules.values()].filter((rule) => rule.total > rule.stored),
    },
  };
}
