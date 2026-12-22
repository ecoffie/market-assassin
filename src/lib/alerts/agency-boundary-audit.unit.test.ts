import { describe, expect, it } from 'vitest';
import { auditAgencyBoundary, boundaryVerdict, deliveredItems, deliveredNoticeId, type BuyerById } from './agency-boundary-audit';

const buyers: BuyerById = new Map([
  ['navy', { department: 'DEPT OF DEFENSE', sub_tier: 'DEPT OF THE NAVY' }],
  ['gsa', { department: 'GENERAL SERVICES ADMINISTRATION', sub_tier: 'PUBLIC BUILDINGS SERVICE' }],
  ['noaa', { department: 'COMMERCE, DEPARTMENT OF', sub_tier: 'NATIONAL OCEANIC AND ATMOSPHERIC ADMINISTRATION' }],
  ['nist', { department: 'COMMERCE, DEPARTMENT OF', sub_tier: 'NATIONAL INSTITUTE OF STANDARDS AND TECHNOLOGY' }],
  ['blank', { department: null, sub_tier: null }],
]);
const AG = ['GSA', 'NOAA'];
const profiles = [
  { user_email: 'c@example.com', agencies: AG, agencies_source: 'user_confirmed' },
  { user_email: 's@example.com', agencies: AG, agencies_source: 'auto_seeded' },
  { user_email: 'u@example.com', agencies: AG, agencies_source: null },
];
const row = (user_email: string, date: string, ids: string[], surface = 'daily alert') =>
  ({ user_email, date, surface, items: ids.map((noticeId) => ({ noticeId })) });
const run = (rows: ReturnType<typeof row>[]) => auditAgencyBoundary(profiles, rows, buyers, '2026-01-10');

describe('auditAgencyBoundary', () => {
  it('counts deliveries outside a confirmed list, split at the fix date', () => {
    const r = run([row('c@example.com', '2026-01-09', ['navy', 'gsa', 'nist']), row('c@example.com', '2026-01-10', ['gsa', 'noaa'])]);
    expect(r['daily alert'].before).toEqual({ customers: 1, deliveries: 1, judged: 3, outside: 2, unjudged: 0, customersOutside: 1 });
    expect(r['daily alert'].after).toEqual({ customers: 1, deliveries: 1, judged: 2, outside: 0, unjudged: 0, customersOutside: 0 });
    expect(boundaryVerdict(r['daily alert'].after)).toBe('pass');
    expect(boundaryVerdict(r['daily alert'].before)).toBe('fail');
  });

  it('ignores customers whose list is not confirmed', () => {
    expect(run([row('s@example.com', '2026-01-11', ['navy']), row('u@example.com', '2026-01-11', ['navy'])])).toEqual({});
  });

  it('an item with no notice or no buyer is unjudged, and unjudged is never a pass', () => {
    const { after } = run([row('c@example.com', '2026-01-11', ['gsa', 'gone', 'blank'])])['daily alert'];
    expect(after).toMatchObject({ judged: 1, outside: 0, unjudged: 2 });
    expect(boundaryVerdict(after)).toBe('unmeasured');
  });

  it('nothing delivered since the fix is unmeasured, not a pass', () => {
    expect(boundaryVerdict(run([row('c@example.com', '2026-01-09', ['navy'])])['daily alert'].after)).toBe('unmeasured');
  });

  it('keeps surfaces apart', () => {
    const r = run([row('c@example.com', '2026-01-11', ['navy']), row('c@example.com', '2026-01-11', ['gsa'], 'weekly briefing')]);
    expect([boundaryVerdict(r['daily alert'].after), boundaryVerdict(r['weekly briefing'].after)]).toEqual(['fail', 'pass']);
  });
});

describe('logged item shapes', () => {
  it('prefers the real SAM id a briefing stores', () => {
    expect(deliveredNoticeId({ noticeId: 'W912-SOL', samNoticeId: 'navy' })).toBe('navy');
    expect(deliveredNoticeId({ title: 'x' })).toBeNull();
    expect(deliveredNoticeId(null)).toBeNull();
  });
  it('a context object or a missing payload is not an item', () => {
    expect(deliveredItems([{ guard_reason: 'x' }, null])).toEqual([]);
    expect(deliveredItems(null)).toEqual([]);
    expect(deliveredItems([{ title: 'no id' }])).toHaveLength(1);
  });
});
