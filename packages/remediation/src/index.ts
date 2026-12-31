import type { AllyFinding, Remediation } from '@ally/core';
import { REMEDIATION_CATALOG, familyOf } from './catalog.js';

export { REMEDIATION_CATALOG, familyOf };
export type { RemediationFamily } from './catalog.js';

/** The advice for a finding, or `undefined`: "read the documentation" is not advice. */
export function remediationFor(finding: AllyFinding): Remediation | undefined {
  const family = familyOf(finding);
  return family === undefined ? undefined : REMEDIATION_CATALOG[family];
}

export function remediateFindings(
  findings: readonly AllyFinding[],
): Readonly<Record<string, Remediation>> {
  return Object.fromEntries(
    findings.flatMap((finding) => {
      const remediation = remediationFor(finding);
      return remediation === undefined ? [] : [[finding.id, remediation]];
    }),
  );
}
