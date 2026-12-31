import { describe, expect, test } from 'vitest';
import { describeRefusal } from './audit-refusal';

describe('describeRefusal', () => {
  test('tells the three reasons apart', () => {
    const titles = ['paused', 'busy', 'quota'].map((code) => describeRefusal({ code }).title);
    expect(new Set(titles).size).toBe(3);
  });

  test('says when the quota frees up', () => {
    const { message } = describeRefusal(
      { code: 'quota', freesAt: '2026-02-09T12:00:00.000Z' },
      'en-GB',
    );
    expect(message).toContain('9 February 2026');
    expect(describeRefusal({ code: 'quota' }).message).toContain('Try again later');
  });

  test('links to the running audit only when it is the user’s own', () => {
    expect(describeRefusal({ code: 'busy', auditId: 'a1' }).runningAuditId).toBe('a1');
    expect(describeRefusal({ code: 'busy' }).runningAuditId).toBeUndefined();
  });

  test('falls back to what the API said', () => {
    expect(describeRefusal({ error: 'Provide a URL.' }).message).toBe('Provide a URL.');
  });
});
