import { describe, expect, test } from 'vitest';
import { matchesFilters } from './finding-filters.js';

const facts = { severity: ['serious'], engine: ['axe-core', 'ibm'], criterion: ['1.4.3'] };

describe('matchesFilters', () => {
  test('needs something of every filter, and one engine of several is enough', () => {
    expect(matchesFilters(facts, { severity: ['serious'], engine: ['ibm'] })).toBe(true);
    expect(matchesFilters(facts, { severity: ['minor'], engine: ['ibm'] })).toBe(false);
    expect(matchesFilters(facts, { criterion: ['4.1.2'] })).toBe(false);
  });

  test('a filter with nothing chosen hides everything, and no filter hides nothing', () => {
    expect(matchesFilters(facts, { severity: [] })).toBe(false);
    expect(matchesFilters(facts, {})).toBe(true);
  });
});
