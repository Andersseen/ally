import { describe, expect, test } from 'vitest';
import type { AuditResult } from './audit.js';
import type { AllyFinding } from './dedupe.js';
import { limitFindings } from './limit-findings.js';

const finding = (ruleId: string, index: number): AllyFinding =>
  ({
    id: `${ruleId}-${String(index)}`,
    title: `Title of ${ruleId}`,
    category: 'contrast',
    sources: [{ engineId: 'axe-core', ruleId }],
  }) as unknown as AllyFinding;

const many = (ruleId: string, count: number): AllyFinding[] =>
  Array.from({ length: count }, (_, index) => finding(ruleId, index));

const result = (findings: AllyFinding[]): AuditResult =>
  ({
    findings,
    aaaFindings: [],
    score: { value: 10 },
    summary: { uniqueFindings: findings.length },
    remediations: Object.fromEntries(findings.map(({ id }) => [id, { title: id }])),
  }) as unknown as AuditResult;

describe('limitFindings', () => {
  test('keeps the first ones of each rule and says how many are missing', () => {
    const full = result([...many('color-contrast', 7), ...many('image-alt', 2)]);
    const limited = limitFindings(full, 3);

    expect(limited.findings.map(({ id }) => id)).toEqual([
      'color-contrast-0',
      'color-contrast-1',
      'color-contrast-2',
      'image-alt-0',
      'image-alt-1',
    ]);
    expect(limited.omittedFindings).toEqual({
      limit: 3,
      rules: [
        {
          key: 'contrast:axe-core:color-contrast',
          title: 'Title of color-contrast',
          stored: 3,
          total: 7,
        },
      ],
    });
    expect(Object.keys(limited.remediations ?? {})).toHaveLength(5);
  });

  test('does not touch what was computed from all of them', () => {
    const full = result(many('color-contrast', 7));
    const limited = limitFindings(full, 3);
    expect(limited.score).toBe(full.score);
    expect(limited.summary.uniqueFindings).toBe(7);
  });

  test('leaves a normal result exactly as it is', () => {
    const full = result(many('color-contrast', 3));
    expect(limitFindings(full, 3)).toBe(full);
  });
});
