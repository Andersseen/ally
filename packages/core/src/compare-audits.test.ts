import { describe, expect, test } from 'vitest';
import { compareAudits } from './compare-audits.js';
import type { ComparableAudit } from './compare-audits.js';

const finding = (id: string, path: string, engineId = 'axe-core') => ({
  id,
  category: 'color-contrast',
  standard: 'wcag',
  target: { path },
  engineIds: [engineId],
  sources: [{ engineId, ruleId: 'contrast', title: id }],
});

const audit = (
  findings: readonly ReturnType<typeof finding>[],
  { failed = [], cut = [] }: { failed?: string[]; cut?: string[] } = {},
): ComparableAudit =>
  ({
    engines: ['axe-core', 'ibm'].map((id) => ({
      status: failed.includes(id) ? 'failed' : 'ok',
      engine: { id },
    })),
    coverage: { keyboardAnalysis: 'skipped' },
    findings,
    ...(cut.length === 0 ? {} : { omittedFindings: { rules: cut.map((key) => ({ key })) } }),
  }) as unknown as ComparableAudit;

const ids = ({ resolved, added, pending, unknown }: ReturnType<typeof compareAudits>) => {
  const only = (list: readonly { id: string }[]) => list.map(({ id }) => id);
  return {
    resolved: only(resolved),
    added: only(added),
    pending: only(pending),
    unknown: only(unknown),
  };
};

describe('compareAudits', () => {
  test('tells apart what is fixed, what is new and what is left', () => {
    const before = audit([finding('b1', '/a'), finding('b2', '/b')]);
    const after = audit([finding('a1', '/b'), finding('a2', '/c')]);
    expect(ids(compareAudits(before, after))).toEqual({
      resolved: ['b1'],
      added: ['a2'],
      pending: ['a1'],
      unknown: [],
    });
  });

  test('counts repeated ones without a place of their own', () => {
    const before = audit([finding('b1', ''), finding('b2', ''), finding('b3', '')]);
    const result = compareAudits(before, audit([finding('a1', '')]));
    expect(result.pending).toHaveLength(1);
    expect(result.resolved).toHaveLength(2);
  });

  test('does not call something fixed when its engine did not run', () => {
    const before = audit([finding('b1', '/a', 'ibm')]);
    const after = audit([], { failed: ['ibm'] });
    expect(ids(compareAudits(before, after))).toMatchObject({ resolved: [], unknown: ['b1'] });
    expect(ids(compareAudits(after, before))).toMatchObject({ added: [], unknown: ['b1'] });
  });

  test('nor when the report left that rule out', () => {
    const before = audit([finding('b1', '/a')]);
    const after = audit([], { cut: ['color-contrast:axe-core:contrast'] });
    expect(ids(compareAudits(before, after))).toMatchObject({ resolved: [], unknown: ['b1'] });
  });
});
