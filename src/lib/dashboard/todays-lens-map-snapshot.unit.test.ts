/**
 * ONE data snapshot, two surfaces: the Today's Lens CTA count (computeTodaysLens → the daily alert
 * "Explore N recommended") must EQUAL the Map API's market total (`marketTotalForFilters` from
 * GET /api/app/opportunity-map) for the lens link's params.
 *
 * Both read the same in-memory `sam_opportunities` fixture through a small PostgREST-shaped fake, so
 * this runs the REAL route handler and the REAL lens. The fixture carries the case that broke it:
 * one solicitation posted as several amendments, some with coordinates and some without.
 *
 * A customer report, 2026-10-25: rows (lens) vs listings (Map) made "Explore 24 recommended" open a Map
 * that said 20; the Map itself added distinct mapped listings to RAW unmapped rows.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { NextRequest } from 'next/server';

type Row = Record<string, unknown>;
const FUTURE = '2099-01-01T00:00:00Z';
const PAST = '2001-01-01T00:00:00Z';
const ALL3 = ['repeat_buyer', 'sb_friendly', 'sources_sought'];
const opp = (o: Partial<Row>): Row => ({
  notice_id: null, solicitation_number: null, naics_code: '541512', active: true, response_deadline: FUTURE,
  opportunity_dna_keys: ALL3, map_lat: 38.9, map_lng: -77.0, title: 't', ...o,
});

// The snapshot. Expected: 5 listings in the user's codes, 4 of them in the lens (all three strands).
const SAM: Row[] = [
  // L1 — ONE solicitation, THREE amendments: two have coordinates, one does not → 1 mapped listing.
  opp({ notice_id: 'n01', solicitation_number: 'W912-A' }),
  opp({ notice_id: 'n02', solicitation_number: 'W912-A' }),
  opp({ notice_id: 'n03', solicitation_number: 'w912-a ', map_lat: null, map_lng: null }), // same key, case/space
  // L2 — ONE solicitation, FOUR amendments, none locatable → 1 unmapped listing (raw rows said 4).
  ...['n04', 'n05', 'n06', 'n07'].map((id) => opp({ notice_id: id, solicitation_number: 'W912-B', naics_code: '238220', map_lat: null, map_lng: null })),
  // L3 — no solicitation number: its own notice is the listing.
  opp({ notice_id: 'n08' }),
  // L4 — in the user's codes but only one strand → a chip, not the lens.
  opp({ notice_id: 'n09', solicitation_number: 'X-1', opportunity_dna_keys: ['repeat_buyer'] }),
  // L5 — outside the user's codes → excluded everywhere.
  opp({ notice_id: 'n10', solicitation_number: 'Z-1', naics_code: '999999' }),
  // L6 — closed → excluded everywhere.
  opp({ notice_id: 'n11', solicitation_number: 'Z-2', response_deadline: PAST }),
  // L7 — one mapped notice plus an unmapped amendment → still ONE mapped listing.
  opp({ notice_id: 'n12', solicitation_number: 'W912-C' }),
  opp({ notice_id: 'n13', solicitation_number: 'W912-C', map_lat: null, map_lng: null }),
];
// Agency boundary corpus, on its own NAICS. The DoD rows carry the same strands as the civilian ones.
const agencyOpp = (id: string, department: string, sub_tier: string) =>
  opp({ notice_id: id, solicitation_number: `S-${id}`, naics_code: '493110', department, sub_tier });
SAM.push(
  agencyOpp('a1', 'DEPT OF DEFENSE', 'DEPT OF THE NAVY'),
  agencyOpp('a2', 'DEPT OF DEFENSE', 'DEFENSE LOGISTICS AGENCY'),
  agencyOpp('a3', 'GENERAL SERVICES ADMINISTRATION', 'PUBLIC BUILDINGS SERVICE'),
  agencyOpp('a4', 'COMMERCE, DEPARTMENT OF', 'NATIONAL OCEANIC AND ATMOSPHERIC ADMINISTRATION'),
  agencyOpp('a5', 'COMMERCE, DEPARTMENT OF', 'NATIONAL INSTITUTE OF STANDARDS AND TECHNOLOGY'),
);
// Cross-department sub-tiers whose NAMES contain a civilian department's identity word, on their own NAICS.
const sharedWord = (id: string, department: string, sub_tier: string) =>
  opp({ notice_id: id, solicitation_number: `S-${id}`, naics_code: '488119', department, sub_tier });
SAM.push(
  sharedWord('t1', 'TRANSPORTATION, DEPARTMENT OF', 'FEDERAL AVIATION ADMINISTRATION'),
  sharedWord('t2', 'DEPT OF DEFENSE', 'U.S. TRANSPORTATION COMMAND'),
  sharedWord('e1', 'EDUCATION, DEPARTMENT OF', 'FEDERAL STUDENT AID'),
  sharedWord('e2', 'DEPT OF DEFENSE', 'DEPARTMENT OF DEFENSE EDUCATION ACTIVITY'),
);
const CIVILIAN = { naics_codes: ['493110'], agencies: ['GSA', 'NOAA', 'NASA'] };
const PROFILES: Row[] = [
  { user_email: 'test-customer@example.com', naics_codes: ['541512', '238'] },
  { user_email: 'confirmed@example.com', ...CIVILIAN, agencies_source: 'user_confirmed' },
  { user_email: 'seeded@example.com', ...CIVILIAN, agencies_source: 'auto_seeded' },
  { user_email: 'unknown@example.com', ...CIVILIAN, agencies_source: null },
  { user_email: 'typos@example.com', naics_codes: ['493110'], agencies: ['IT services'], agencies_source: 'user_confirmed' },
  { user_email: 'shared-word@example.com', naics_codes: ['488119'], agencies: ['Department of Transportation', 'Department of Education'], agencies_source: 'user_confirmed' },
  { user_email: 'none-open@example.com', naics_codes: ['493110'], agencies: ['NASA'], agencies_source: 'user_confirmed' },
];

// ── a minimal PostgREST-shaped fake over the fixture. Unknown operators THROW, so a new filter the
// route or lens starts using cannot silently pass through as "matches everything".
function matchOr(row: Row, expr: string): boolean {
  // Split on top-level commas only: and(...) groups and quoted regexes stay whole.
  const clauses = expr.match(/(?:and\((?:"(?:[^"\\]|\\.)*"|[^"()])*\)|"(?:[^"\\]|\\.)*"|[^,"])+/g) ?? [];
  return clauses.some((c) => {
    if (c.startsWith('and(')) return c.slice(4, -1).split(/,(?=[a-z_]+\.)/).every((x) => matchOr(row, x));
    const re = /^([a-z_]+)\.imatch\."?(.*?)"?$/.exec(c);
    if (re) return new RegExp(re[2].replace(/\\+[mM]/g, '\\b').replace(/\\\\/g, '\\'), 'i').test(String(row[re[1]] ?? ''));
    const m = /^([a-z_]+)\.(eq|like)\.(.*)$/.exec(c);
    if (!m) throw new Error(`fake: unsupported or() clause ${c}`);
    const v = String(row[m[1]] ?? '');
    return m[2] === 'eq' ? v === m[3] : v.startsWith(m[3].replace(/%$/, ''));
  });
}
let sourceColumnMissing = false;
let profileReadError: { code: string; message: string } | null = null;
const profileReads: string[] = [];
function from(table: string) {
  const src = table === 'sam_opportunities' ? SAM : table === 'user_notification_settings' ? PROFILES : [];
  const preds: Array<(r: Row) => boolean> = [];
  let cols = '', withCount = false, head = false, lo = 0, hi = Infinity;
  // Only the selected columns come back, as from PostgREST.
  const pick = (r?: Row) => (r ? Object.fromEntries(cols.split(',').map((c) => [c.trim(), r[c.trim()] ?? null])) : null);
  const q = {
    select: (c: string, o?: { count?: string; head?: boolean }) => { cols = c; withCount = !!o?.count; head = !!o?.head; return q; },
    eq: (c: string, v: unknown) => { preds.push((r) => r[c] === v); return q; },
    gt: (c: string, v: string) => { preds.push((r) => String(r[c] ?? '') > v); return q; },
    gte: (c: string, v: number) => { preds.push((r) => r[c] != null && (r[c] as number) >= v); return q; },
    lte: (c: string, v: number) => { preds.push((r) => r[c] != null && (r[c] as number) <= v); return q; },
    is: (c: string, v: null) => { preds.push((r) => (r[c] ?? null) === v); return q; },
    not: (c: string, op: string, v: null) => { if (op !== 'is' || v !== null) throw new Error(`fake: not(${op})`); preds.push((r) => r[c] != null); return q; },
    or: (e: string) => { preds.push((r) => matchOr(r, e)); return q; },
    contains: (c: string, arr: string[]) => { preds.push((r) => Array.isArray(r[c]) && arr.every((k) => (r[c] as string[]).includes(k))); return q; },
    order: () => q,
    limit: (n: number) => { hi = Math.min(hi, n - 1); return q; },
    range: (a: number, b: number) => { lo = a; hi = b; return q; },
    maybeSingle: async () => table === 'user_notification_settings' && (profileReads.push(cols), profileReadError)
      ? { data: null, error: profileReadError }
      : sourceColumnMissing && cols.includes('agencies_source')
      ? { data: null, error: { code: '42703', message: 'column user_notification_settings.agencies_source does not exist' } }
      : ({ data: pick(src.filter((r) => preds.every((p) => p(r)))[0]), error: null }),
    then: (res: (v: unknown) => unknown, rej?: (e: unknown) => unknown) => {
      try {
        const all = src.filter((r) => preds.every((p) => p(r)))
          .sort((a, b) => String(a.notice_id).localeCompare(String(b.notice_id)));
        return Promise.resolve({ data: head ? null : all.slice(lo, hi + 1), count: withCount ? all.length : null, error: null }).then(res, rej);
      } catch (e) { return Promise.reject(e).then(res, rej); }
    },
  };
  return new Proxy(q, { get: (t, k) => { if (k in t) return t[k as keyof typeof t]; throw new Error(`fake: unsupported operator ${String(k)}`); } });
}
vi.mock('@supabase/supabase-js', () => ({ createClient: () => ({ from }) }));
vi.mock('@/lib/gov-contacts/dodaac-directory', () => ({ loadDodaacEarlySignal: async () => new Map() }));
vi.mock('@/lib/opportunities/early-signal-pins', () => ({
  decorateWithEarlySignal: async (x: unknown[]) => x, filterByEarlySignal: (x: unknown[]) => x, dodaacFromSolicitation: () => null,
}));
vi.mock('@/lib/opportunities/repeat-buyer', () => ({ isRepeatBuyer: () => false }));

const { computeTodaysLens } = await import('./todays-lens');
const { todaysLensMapPath } = await import('./todays-lens-link');
const { GET } = await import('@/app/api/app/opportunity-map/route');

beforeEach(() => { sourceColumnMissing = false; profileReadError = null; profileReads.length = 0; process.env.NEXT_PUBLIC_SUPABASE_URL = 'https://t.supabase.co'; process.env.SUPABASE_SERVICE_ROLE_KEY = 'k'; });

async function mapApi(path: string) {
  const u = new URL(path, 'https://getmindy.ai');
  u.searchParams.set('bbox', '-180,-90,180,90');
  const res = await GET(new NextRequest(u.toString()));
  return res.json();
}

describe('one snapshot: lens CTA count === Map API market total', () => {
  it('the email CTA count equals the Map API market total for the lens link', async () => {
    const lens = await computeTodaysLens('test-customer@example.com');
    expect(lens.lensStrategy).toBe('repeat_buyer,sb_friendly,sources_sought');
    const api = await mapApi(todaysLensMapPath(lens, { src: 'alert', sentOn: '2026-01-21' }));
    expect(api.success).toBe(true);
    expect(lens.lensCount).toBe(api.marketTotalForFilters);
    expect(lens.lensCount).toBe(4);                      // L1, L2, L3, L7 — not the 10 raw rows
  });

  it('the Map total includes listings without coordinates, one per listing', async () => {
    const lens = await computeTodaysLens('test-customer@example.com');
    const api = await mapApi(todaysLensMapPath(lens, { src: 'alert' }));
    expect(api.totalForFilters).toBe(3);                 // L1, L3, L7 have a pin
    expect(api.unmappedForFilters).toBe(1);              // L2 — 4 amendments, one listing (raw rows said 6)
    expect(api.totalForFilters + api.unmappedForFilters).toBe(api.marketTotalForFilters);
    expect(api.pins.length).toBe(3);                     // the pins agree with the mapped count
  });

  it('headline and strategy chips count the same unit (listings), never summed', async () => {
    const lens = await computeTodaysLens('test-customer@example.com');
    expect(lens.totalOpen).toBe(5);                      // L1, L2, L3, L4, L7 (11 raw rows → 5 listings)
    const by = Object.fromEntries(lens.strands.map((s) => [s.key, s.count]));
    expect(by).toEqual({ repeat_buyer: 5, sb_friendly: 4, sources_sought: 4 });
    // Overlapping chips sum past the headline — which is exactly why no surface may add them.
    expect(lens.strands.reduce((a, s) => a + s.count, 0)).toBeGreaterThan(lens.totalOpen);
  });
});

describe('a confirmed agency list bounds the lens, its link and the Map it opens', () => {
  it('counts only the chosen agencies, and the link opens exactly those', async () => {
    const lens = await computeTodaysLens('confirmed@example.com');
    expect(lens.totalOpen).toBe(2);                      // GSA + NOAA — not Navy, DLA or NIST
    for (const s of lens.strands) expect(s.count).toBe(2);
    expect(lens.lensAgencies).toEqual(['GENERAL SERVICES ADMINISTRATION', 'NATIONAL OCEANIC AND ATMOSPHERIC ADMINISTRATION']);
    const api = await mapApi(todaysLensMapPath(lens, { src: 'alert' }));
    expect(api.pins.map((p: { id?: string; nid?: string; sol?: string }) => p.sol).sort()).toEqual(['S-a3', 'S-a4']);
    expect(api.marketTotalForFilters).toBe(2);
    expect(lens.lensCount).toBe(2);
  });

  // Codex P1 on #3615: the link carried SAM's department name through the Map's free-text buyer path, which
  // reduces "TRANSPORTATION, DEPARTMENT OF" to the word "transportation" and matched DoD's sub-tiers too.
  it('a department whose name is a word inside another department\'s sub-tier stays that department', async () => {
    const lens = await computeTodaysLens('shared-word@example.com');
    expect(lens.totalOpen).toBe(2);                      // t1 + e1 — not USTRANSCOM, not DoDEA
    expect(lens.lensAgencies).toEqual(['EDUCATION, DEPARTMENT OF', 'TRANSPORTATION, DEPARTMENT OF']);
    expect(lens.lensCount).toBe(2);
    const api = await mapApi(todaysLensMapPath(lens, { src: 'alert' }));
    expect(api.pins.map((p: { sol?: string }) => p.sol).sort()).toEqual(['S-e1', 'S-t1']);
    expect(api.marketTotalForFilters).toBe(2);
    expect(lens.lensCount).toBe(api.marketTotalForFilters);
  });

  it.each([
    ['TRANSPORTATION, DEPARTMENT OF', ['S-t1']],
    ['EDUCATION, DEPARTMENT OF', ['S-e1']],
  ])('the Map opened with agency=%s returns only that department', async (agency, sols) => {
    const api = await mapApi(`/opportunity-map?strategy=repeat_buyer&naics=488119&agency=${encodeURIComponent(agency)}`);
    expect(api.pins.map((p: { sol?: string }) => p.sol).sort()).toEqual(sols);
    expect(api.marketTotalForFilters).toBe(1);
  });

  it('a chosen agency with nothing open is an honest quiet day, never the unfiltered market', async () => {
    const lens = await computeTodaysLens('none-open@example.com');
    expect(lens).toMatchObject({ grounded: false, totalOpen: 0, strands: [], lensAgencies: [] });
  });

  it.each(['seeded@example.com', 'unknown@example.com'])('%s: an unconfirmed list is not enforced', async (email) => {
    const lens = await computeTodaysLens(email);
    expect(lens.totalOpen).toBe(5);
    expect(lens.lensAgencies).toEqual([]);
    expect(todaysLensMapPath(lens, { src: 'alert' })).not.toContain('agency=');
  });

  it('a confirmed list naming no known agency falls back to unfiltered, like the alert list', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const lens = await computeTodaysLens('typos@example.com');
    expect(lens.totalOpen).toBe(5);
    expect(lens.lensAgencies).toEqual([]);
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('[todays-lens] All 1 profile agency entries'));
    warn.mockRestore();
  });

  it('before the agencies_source migration the lens still renders, unbounded', async () => {
    sourceColumnMissing = true;
    const lens = await computeTodaysLens('confirmed@example.com');
    expect(lens.totalOpen).toBe(5);
    expect(lens.lensAgencies).toEqual([]);
  });

  // The boundary is a hard customer choice. Only a PROVEN missing column (42703) may be read around; every
  // other failure must surface, never silently become "no agencies chosen" (the unfiltered market).
  it.each([
    ['PGRST204', "Could not find the 'agencies_source' column of 'user_notification_settings' in the schema cache"],
    ['42501', 'permission denied for table user_notification_settings (agencies_source)'],
    ['PGRST100', 'failed to parse select parameter (agencies_source)'],
  ])('a profile read failing with %s fails closed: it throws, and never re-reads without agencies_source', async (code, message) => {
    profileReadError = { code, message };
    await expect(computeTodaysLens('confirmed@example.com')).rejects.toThrow(`profile read failed: ${message}`);
    expect(profileReads).toHaveLength(1);
    expect(profileReads[0]).toContain('agencies_source');
  });

  it('only 42703 re-reads without the column (and then enforces nothing)', async () => {
    sourceColumnMissing = true;
    await computeTodaysLens('confirmed@example.com');
    expect(profileReads).toHaveLength(2);
    expect(profileReads[0]).toContain('agencies_source');
    expect(profileReads[1]).not.toContain('agencies_source');
  });
});
