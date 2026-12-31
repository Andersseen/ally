import { describe, expect, test } from 'vitest';
import { describeRunners } from './runner-status';

const mac = {
  id: 'mac-mini',
  online: true,
  lastSeenAt: '2026-01-10T12:00:00Z',
  activeAudits: 1,
  capacity: 2,
};

describe('describeRunners', () => {
  test('says how busy a runner that is awake is', () => {
    expect(describeRunners({ target: 'external', runners: [mac] })).toEqual({
      state: 'ready',
      text: 'mac-mini is online: 1 of 2 audits running.',
    });
  });

  test('says since when it is asleep and what can be done', () => {
    const status = describeRunners(
      { target: 'external', runners: [{ ...mac, online: false }] },
      'en-GB',
    );
    expect(status.state).toBe('offline');
    expect(status.text).toContain('10 Jan 2026');
    expect(status.text).toContain('send them to Cloudflare');
  });

  test('a runner that is asleep does not matter when Cloudflare runs the audits', () => {
    const runners = [{ ...mac, online: false }];
    expect(describeRunners({ target: 'cloudflare', runners }).state).toBe('ready');
    expect(describeRunners({ target: 'external', runners: [] }).text).toContain('No runner has');
  });
});
