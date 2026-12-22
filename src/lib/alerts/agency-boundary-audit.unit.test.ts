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

  it('a sent row that recorded a count but no items is unjudged; a sent row with none is not', () => {
    const sent = (items: unknown, count: number | null) => ({ user_email: 'c@example.com', at: '2026-01-11', surface: 'daily alert', items, count });
    const clean = row('c@example.com', '2026-01-11', ['gsa']);
    expect(boundaryVerdict(run([clean, sent(null, 3)])['daily alert'].after)).toBe('unmeasured');
    expect(boundaryVerdict(run([clean, sent([], null)])['daily alert'].after)).toBe('unmeasured');
    expect(boundaryVerdict(run([clean, sent([], 0)])['daily alert'].after)).toBe('pass');
  });

  it('items counted but not recorded are unjudged; a hidden match does not stand in for one', () => {
    const sent = (items: unknown[], count: number) => run([{ user_email: 'c@example.com', at: '2026-01-11', surface: 'weekly alert', items, count }])['weekly alert'].after;
    const gsa = { noticeId: 'gsa' };
    expect(sent([gsa, gsa, gsa, gsa, gsa], 15)).toMatchObject({ judged: 5, outside: 0, unjudged: 10 });
    expect(sent([gsa, { ...gsa, hiddenMatch: true }], 2)).toMatchObject({ judged: 2, unjudged: 1 });
    expect(sent([gsa, { ...gsa, hiddenMatch: true }], 1)).toMatchObject({ judged: 2, unjudged: 0 });
  });

  it('judges a weekly briefing item by its logged agency when its source id is not a SAM notice', () => {
    const weekly = (agency: string, subAgency?: string) => ({ user_email: 'c@example.com', at: '2026-01-11', surface: 'weekly briefing', items: [{ contractName: 'x', sourceId: 'PIID-1', agency, subAgency }] });
    expect(run([weekly('Department of the Navy')])['weekly briefing'].after).toMatchObject({ judged: 1, outside: 1, unjudged: 0 });
    expect(run([weekly('General Services Administration')])['weekly briefing'].after).toMatchObject({ judged: 1, outside: 0, unjudged: 0 });
    expect(run([weekly('Department of Commerce')])['weekly briefing'].after).toMatchObject({ judged: 0, unjudged: 1 }); // could be NOAA
    expect(run([weekly('Department of Commerce', 'National Institute of Standards and Technology')])['weekly briefing'].after).toMatchObject({ judged: 1, outside: 1 });
    expect(run([weekly('Somebody')])['weekly briefing'].after).toMatchObject({ judged: 0, unjudged: 1 });
  });

  it('splits on the time it was sent', () => {
    const r = auditAgencyBoundary(profiles, [row('c@example.com', '2026-01-10T03:00:00Z', ['navy'])], buyers, '2026-01-10');
    expect(r['daily alert'].after.outside).toBe(1);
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
