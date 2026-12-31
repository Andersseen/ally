import { describe, expect, test } from 'vitest';
import type { AllyFinding } from './dedupe.js';
import { groupFindings } from './group-findings.js';

const finding = (
  category: string,
  severity: string,
  engineId: string,
  ruleId: string,
  title = ruleId,
): AllyFinding =>
  ({ category, severity, title, sources: [{ engineId, ruleId }] }) as unknown as AllyFinding;

describe('groupFindings', () => {
  test('puts one problem together, whichever engine saw each element', () => {
    const groups = groupFindings([
      finding('color-contrast', 'serious', 'axe-core', 'color-contrast', '2.1:1 is too low'),
      finding('color-contrast', 'serious', 'ibm', 'text_contrast_sufficient', '3.0:1 is too low'),
    ]);
    expect(groups).toHaveLength(1);
    expect(groups[0]).toMatchObject({ title: 'Insufficient contrast', severity: 'serious' });
    expect(groups[0]?.findings).toHaveLength(2);
  });

  test('starts with what is most severe, and then with what repeats most', () => {
    const groups = groupFindings([
      finding('other', 'minor', 'axe-core', 'a'),
      finding('other', 'minor', 'axe-core', 'a'),
      finding('other', 'serious', 'axe-core', 'b'),
      finding('other', 'serious', 'axe-core', 'c'),
      finding('other', 'serious', 'axe-core', 'c'),
      finding('other', 'critical', 'axe-core', 'd'),
    ]);
    expect(groups.map(({ title }) => title)).toEqual(['d', 'c', 'b', 'a']);
  });

  test('a group is as severe as its worst finding, which goes first', () => {
    const [group] = groupFindings([
      finding('color-contrast', 'moderate', 'axe-core', 'x'),
      finding('color-contrast', 'critical', 'axe-core', 'x'),
    ]);
    expect(group?.severity).toBe('critical');
    expect(group?.findings.map(({ severity }) => severity)).toEqual(['critical', 'moderate']);
  });
});
