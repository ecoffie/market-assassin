import { describe, expect, it } from 'vitest';
import { agencyListPopulations, auditAgencyBoundary, boundaryVerdict, deliveredItems, deliveredNoticeId, type BuyerById, type DeliveryRow } from './agency-boundary-audit';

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
const row = (user_email: string, at: string, ids: string[], surface = 'daily alert') =>
  ({ user_email, at, surface, items: ids.map((noticeId) => ({ noticeId })) });
const run = (rows: DeliveryRow[]) => auditAgencyBoundary(profiles, rows, buyers, '2026-01-10');

describe('auditAgencyBoundary', () => {
  it('counts deliveries outside a confirmed list, split at the fix date', () => {
    const r = run([row('c@example.com', '2026-01-09', ['navy', 'gsa', 'nist']), row('c@example.com', '2026-01-10', ['gsa', 'noaa'])]);
    expect(r['daily alert'].before).toEqual({ customers: 1, deliveries: 1, judged: 3, outside: 2, unjudged: 0, customersOutside: 1, plays: 0, signals: 0 });
    expect(r['daily alert'].after).toEqual({ customers: 1, deliveries: 1, judged: 2, outside: 0, unjudged: 0, customersOutside: 0, plays: 0, signals: 0 });
    expect(boundaryVerdict(r['daily alert'].after)).toBe('pass');
    expect(boundaryVerdict(r['daily alert'].before)).toBe('fail');
  });

  it('ignores customers whose list is not confirmed', () => {
    const r = run([row('s@example.com', '2026-01-11', ['navy']), row('u@example.com', '2026-01-11', ['navy'])]);
    expect(Object.values(r).map((s) => s.after.deliveries)).toEqual([0, 0, 0, 0]);
  });

  it('an item with no notice or no buyer is unjudged, and unjudged is never a pass', () => {
    const { after } = run([row('c@example.com', '2026-01-11', ['gsa', 'gone', 'blank'])])['daily alert'];
    expect(after).toMatchObject({ judged: 1, outside: 0, unjudged: 2 });
    expect(boundaryVerdict(after)).toBe('unmeasured');
  });

  it('nothing delivered since the fix is unmeasured, not a pass', () => {
    expect(boundaryVerdict(run([row('c@example.com', '2026-01-09', ['navy'])])['daily alert'].after)).toBe('unmeasured');
  });

  it('a sent row that recorded no items is unjudged, even when its count is 0 (an empty alert is logged as skipped)', () => {
    const sent = (items: unknown, count: number | null) => ({ user_email: 'c@example.com', at: '2026-01-11', surface: 'daily alert', items, count });
    const clean = row('c@example.com', '2026-01-11', ['gsa']);
    expect(boundaryVerdict(run([clean, sent(null, 3)])['daily alert'].after)).toBe('unmeasured');
    expect(boundaryVerdict(run([clean, sent([], null)])['daily alert'].after)).toBe('unmeasured');
    expect(boundaryVerdict(run([clean, sent([], 0)])['daily alert'].after)).toBe('unmeasured');
    expect(run([clean, sent([], 0)])['daily alert'].after.unjudged).toBe(1);
    expect(boundaryVerdict(run([clean, { ...clean, items: [{ noticeId: 'gsa' }], count: 1 }])['daily alert'].after)).toBe('pass');
  });

  it('items counted but not recorded are unjudged; a hidden match does not stand in for one', () => {
    const sent = (items: unknown[], count: number) => run([{ user_email: 'c@example.com', at: '2026-01-11', surface: 'weekly alert', items, count }])['weekly alert'].after;
    const gsa = { noticeId: 'gsa' };
    expect(sent([gsa, gsa, gsa, gsa, gsa], 15)).toMatchObject({ judged: 5, outside: 0, unjudged: 10 });
    expect(sent([gsa, { ...gsa, hiddenMatch: true }], 2)).toMatchObject({ judged: 1, unjudged: 1 });
    expect(sent([gsa, { ...gsa, hiddenMatch: true }], 1)).toMatchObject({ judged: 1, unjudged: 0 });
    // Logged for the in-app badge, never emailed: an off-list one is not an off-list delivery.
    expect(sent([gsa, { noticeId: 'navy', hiddenMatch: true }], 1)).toMatchObject({ judged: 1, outside: 0 });
  });

  it('judges a weekly briefing item by its logged agency when its source id is not a SAM notice', () => {
    const weekly = (agency: string, subAgency?: string) => ({ user_email: 'c@example.com', at: '2026-01-11', surface: 'weekly briefing', items: [{ contractName: 'x', sourceId: 'PIID-1', agency, subAgency }] });
    expect(run([weekly('Department of the Navy')])['weekly briefing'].after).toMatchObject({ judged: 1, outside: 1, unjudged: 0 });
    expect(run([weekly('General Services Administration')])['weekly briefing'].after).toMatchObject({ judged: 1, outside: 0, unjudged: 0 });
    expect(run([weekly('Department of Commerce')])['weekly briefing'].after).toMatchObject({ judged: 0, unjudged: 1 }); // could be NOAA
    expect(run([weekly('Department of Commerce', 'National Institute of Standards and Technology')])['weekly briefing'].after).toMatchObject({ judged: 1, outside: 1 });
    expect(run([weekly('Somebody')])['weekly briefing'].after).toMatchObject({ judged: 0, unjudged: 1 });
  });

  describe('fallback agency matcher', () => {
    const only = (agencies: string[], item: Record<string, unknown>) => auditAgencyBoundary(
      [{ user_email: 'c@example.com', agencies, agencies_source: 'user_confirmed' }],
      [{ user_email: 'c@example.com', at: '2026-01-11', surface: 'weekly briefing', items: [{ contractName: 'x', sourceId: 'PIID-1', ...item }] }],
      buyers, '2026-01-10',
    )['weekly briefing'].after;

    it('a sibling sub-agency of a chosen one is outside, not unjudged', () => {
      const army = only(['Army'], { agency: 'Department of the Navy' });
      expect(army).toMatchObject({ judged: 1, outside: 1, unjudged: 0 });
      expect(boundaryVerdict(army)).toBe('fail');
      const noaa = only(['NOAA'], { agency: 'NIST' });
      expect(noaa).toMatchObject({ judged: 1, outside: 1, unjudged: 0 });
      expect(boundaryVerdict(noaa)).toBe('fail');
    });

    it('a bare department that could contain the chosen sub-agency stays unjudged', () => {
      expect(only(['NOAA'], { agency: 'Department of Commerce' })).toMatchObject({ judged: 0, outside: 0, unjudged: 1 });
    });

    it('judges a daily briefing item by parentAgency when subAgency is absent', () => {
      expect(only(['GSA'], { agency: 'MICC FORT BRAGG', parentAgency: 'DEPT OF DEFENSE' })).toMatchObject({ judged: 1, outside: 1, unjudged: 0 });
      expect(only(['Department of Defense'], { agency: 'MICC FORT BRAGG', parentAgency: 'DEPT OF DEFENSE' })).toMatchObject({ judged: 1, outside: 0, unjudged: 0 });
    });
  });

  it('matches a customer across email case', () => {
    const mixed = [{ user_email: 'Mixed.Case@Example.com', agencies: AG, agencies_source: 'user_confirmed' }];
    const r = auditAgencyBoundary(mixed, [row('mixed.case@example.com', '2026-01-11', ['navy', 'gsa']), row(' MIXED.CASE@example.com ', '2026-01-11', ['navy'])], buyers, '2026-01-10');
    expect(r['daily alert'].after).toEqual({ customers: 1, deliveries: 2, judged: 3, outside: 2, unjudged: 0, customersOutside: 1, plays: 0, signals: 0 });
    const lower = [{ user_email: 'mixed.case@example.com', agencies: AG, agencies_source: 'user_confirmed' }];
    expect(auditAgencyBoundary(lower, [row('MIXED.CASE@EXAMPLE.COM', '2026-01-11', ['navy'])], buyers, '2026-01-10')['daily alert'].after.outside).toBe(1);
  });

  describe('extra delivered items (deadlines this week)', () => {
    const briefing = (items: unknown[], extraItems: unknown, count: number) => run([{ user_email: 'c@example.com', at: '2026-01-11', surface: 'daily briefing', items, count, extraItems }])['daily briefing'].after;

    it('an off-agency item that appears only in the deadlines fails the audit', () => {
      const after = briefing([{ noticeId: 'gsa' }], [{ noticeId: 'W912-SOL', samNoticeId: 'navy', title: 'd' }], 1);
      expect(after).toMatchObject({ judged: 2, outside: 1, unjudged: 0 });
      expect(boundaryVerdict(after)).toBe('fail');
    });

    it('an item in both lists is judged once, and extras never change the counted-vs-recorded check', () => {
      expect(briefing([{ noticeId: 'navy' }], [{ noticeId: 'x', samNoticeId: 'navy' }, { noticeId: 'navy' }], 1)).toMatchObject({ judged: 1, outside: 1, unjudged: 0 });
      expect(briefing([{ noticeId: 'gsa' }], [{ noticeId: 'gsa' }, { noticeId: 'gsa' }], 1)).toMatchObject({ judged: 1, outside: 0, unjudged: 0 });
    });

    it('a malformed extras payload is ignored', () => {
      expect(briefing([{ noticeId: 'gsa' }], null, 1)).toMatchObject({ judged: 1, unjudged: 0 });
    });
  });

  describe('teaming plays and market signals', () => {
    const items = [{ sourceId: 'gsa', agency: 'GENERAL SERVICES ADMINISTRATION' }];
    const weekly = (plays: unknown, signals?: unknown) => run([{ user_email: 'c@example.com', at: '2026-01-11', surface: 'weekly briefing', items, count: 1, plays, signals }])['weekly briefing'].after;

    it('one linked to a kept opportunity is judged inside', () => {
      const r = weekly([{ sourceId: 'gsa', strategyName: 'p' }], [{ sourceId: 'gsa', headline: 's' }]);
      expect(r).toMatchObject({ judged: 3, outside: 0, unjudged: 0, plays: 1, signals: 1 });
      expect(boundaryVerdict(r)).toBe('pass');
    });
    it('one linked to an opportunity outside the list fails, and counts the customer', () => {
      expect(boundaryVerdict(weekly([{ sourceId: 'navy' }]))).toBe('fail');
      expect(weekly([], [{ sourceId: 'navy' }])).toMatchObject({ outside: 1, customersOutside: 1, plays: 0, signals: 1 });
    });
    it('one with no link is unjudged whatever its wording says, so the surface cannot pass', () => {
      const r = weekly([{ strategyName: 'Navy Partnership' }, { strategyName: 'GSA Partnership' }], [{ headline: 'GSA news' }]);
      expect(r).toMatchObject({ judged: 1, outside: 0, unjudged: 3, plays: 2, signals: 1 });
      expect(boundaryVerdict(r)).toBe('unmeasured');
    });
    it('a link to an unknown opportunity is unjudged, and a malformed payload is ignored', () => {
      expect(weekly([{ sourceId: 'gone' }])).toMatchObject({ judged: 1, unjudged: 1 });
      expect(weekly({ not: 'a list' }, [null, 'x'])).toMatchObject({ judged: 1, unjudged: 0, plays: 0, signals: 0 });
    });
  });

  it('splits on the time it was sent', () => {
    const r = auditAgencyBoundary(profiles, [row('c@example.com', '2026-01-10T03:00:00Z', ['navy'])], buyers, '2026-01-10');
    expect(r['daily alert'].after.outside).toBe(1);
  });

  it('a surface with no deliveries is reported as unmeasured, never left out', () => {
    const r = run([row('c@example.com', '2026-01-11', ['gsa'])]);
    expect(Object.fromEntries(Object.entries(r).map(([k, v]) => [k, boundaryVerdict(v.after)]))).toEqual({
      'daily alert': 'pass', 'daily briefing': 'unmeasured', 'weekly alert': 'unmeasured', 'weekly briefing': 'unmeasured',
    });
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

describe('agencyListPopulations', () => {
  it('separates enforced lists from lists of unknown origin the seeder could not have written', () => {
    const list = (n: number) => Array.from({ length: n }, (_, i) => `A${i}`);
    const p = (user_email: string, n: number, agencies_source: string | null) => ({ user_email, agencies: list(n), agencies_source });
    const pop = agencyListPopulations([p('a', 3, 'user_confirmed'), p('b', 10, 'auto_seeded'), p('c', 11, null), p('d', 10, null), p('e', 0, null)]);
    expect(Object.fromEntries(Object.entries(pop).map(([k, v]) => [k, v.map((x) => x.user_email)])))
      .toEqual({ confirmed: ['a'], autoSeeded: ['b'], unknownLong: ['c'], unknownShort: ['d'] });
  });
});
