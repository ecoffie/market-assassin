import { describe, expect, it } from 'vitest';
import { deriveStations, sessionFromMessage, stationDisplayName, stationForSession } from './stations';

const NOW = Date.parse('2026-11-29T16:40:00Z');
const ago = (m: number) => new Date(NOW - m * 60_000).toISOString();
const DO = 'session_01Ca6bgqedgD9Myss8qee4sU';
const A3 = 'session_01Ca6bgoH84K5CvVDmh4nGdb';

describe('session trailers', () => {
  it('takes the LAST Claude-Session trailer and maps it to a station by suffix', () => {
    const msg = `Fix\n\nCo-Authored-By: Claude <noreply@anthropic.com>\nClaude-Session: https://claude.ai/code/session_old123\nClaude-Session: https://claude.ai/code/${DO}`;
    expect(sessionFromMessage(msg)).toBe(DO);
    expect(stationForSession(DO)).toBe('design');
    expect(stationForSession('session_unknown')).toBeNull();
    expect(stationForSession('session_01Ca6bgnNu3nwaepqY8qWMfD')).toBe('agent1');
    expect(stationForSession('session_01Ca6bgnN7AvPkPDS8wzaeac')).toBe('local');
    expect(stationForSession('xx_01Ca6bgqedgD9Myss8qee4sU')).toBeNull(); // full-id match only
    expect(sessionFromMessage('no trailer')).toBeNull();
  });
});

describe('station names', () => {
  it('uses the mapped owner, and a key with no mapping keeps the generic label', () => {
    expect(stationDisplayName('reviewerB')).toBe('Max (Grok Bot)');
    expect(stationDisplayName('agent3')).toBe('Data Core');
    expect(stationDisplayName('watcher')).toBe('MRR');
    expect(stationDisplayName('review')).toBe('Codex');
    expect(stationDisplayName('local')).toBe('Claude Local');
    expect(stationDisplayName('not-a-station')).toBe('not-a-station');
  });
});

describe('deriveStations', () => {
  it('working = a commit in the last 30 min; idle otherwise; no data = absent (never a fake state)', () => {
    const s = deriveStations(
      [{ pr: 2761, title: 'Release train follow-ups', session: DO, committedAt: ago(10) }, { pr: 2750, title: 'Health check', session: DO, committedAt: ago(60) }],
      [{ session: A3, committedAt: ago(90), subject: 'Map: faster pins (#2700)' }],
      NOW,
    );
    expect(s.design).toMatchObject({ state: 'working', prs: [2761, 2750], job: '#2761 Release train follow-ups (+1 more open)', source: 'github' });
    expect(s.agent3).toMatchObject({ state: 'idle', job: 'Shipped: Map: faster pins (#2700)', prs: [] });
    expect(s.reviewerB).toBeUndefined();
  });
  it('ignores commits with no trailer or an unknown session', () => {
    expect(deriveStations([{ pr: 1, title: 't', session: null, committedAt: ago(1) }], [{ session: 'session_x', committedAt: ago(1), subject: 's' }], NOW)).toEqual({});
  });
});
