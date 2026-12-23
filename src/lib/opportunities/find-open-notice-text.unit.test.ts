/**
 * Regression case notice-body-overrides-status (2026-12-22, step 36 Notice Verify on the unseen-12 answers).
 * Open now chose by dates alone. CNECTS (latest body "This posting is no long valid.") and the South Atlantic dredging
 * MATOC (latest body: "Solicitation W912EP27RA009 has to be canceled and it will be replace with solicitation
 * W912EP27RA012") were shown as open; the Medford weed-thinning Special Notice (restricted to LMIR BPA holders) was
 * made a customer's first move. Real notice text, frozen in the fixture.
 */
import { afterAll, beforeAll, describe, it, expect, vi } from 'vitest';
import cases from '@/lib/sam/__fixtures__/notice-text/regression-cases.json';
import { findOpportunities } from './find-opportunities';

type Row = Record<string, unknown>;
const fx = Object.fromEntries(cases.map((c) => [c.case, c]));
const row = (c: (typeof cases)[number], title: string, extra: Row = {}): Row => ({
  notice_id: c.notice_id, solicitation_number: c.solicitation_number, title, description: c.description,
  department: 'DEPT OF DEFENSE', naics_code: '237990', psc_code: 'Z1KF', notice_type: c.notice_type,
  response_deadline: '2027-01-25T18:00:00+00:00', posted_date: '2026-12-18T00:00:00+00:00', ui_link: `https://sam.gov/opp/${c.notice_id}`,
  pop_state: 'FL', updated_at: '2026-12-20T00:00:00Z', ...extra,
});
const PLAIN: Row = {
  notice_id: 'plain-dredge', solicitation_number: 'W912EP27R0099', title: 'Maintenance dredging, Jacksonville Harbor',
  description: 'Request for proposals for maintenance dredging of Jacksonville Harbor.', department: 'DEPT OF DEFENSE', naics_code: '237990',
  psc_code: 'Z1KF', notice_type: 'Solicitation', response_deadline: '2027-02-10T18:00:00+00:00', posted_date: '2026-12-10T00:00:00+00:00',
  ui_link: 'https://sam.gov/opp/plain-dredge', pop_state: 'FL', updated_at: '2026-12-20T00:00:00Z',
};

// eslint-disable-next-line @typescript-eslint/no-explicit-any
function client(rows: Row[]): any {
  const make = (table: string) => {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const chain: any = new Proxy(function () {}, {
      get: (_t, k) => (k === 'then'
        ? (res: (v: unknown) => unknown) => res(table === 'sam_opportunities' ? { data: rows, count: rows.length, error: null } : { data: [], count: 0, error: null })
        : () => chain),
      apply: () => chain,
    });
    return chain;
  };
  return { from: (t: string) => make(t), rpc: () => make('rpc') };
}
/** The search sees only `searched`; the unfiltered newer-version read (select with posted_date + description) sees `all`. */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
function splitClient(searched: Row[], all: Row[] | 'error'): any {
  const make = (table: string) => {
    let cols = '';
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const chain: any = new Proxy(function () {}, {
      get: (_t, k) => {
        if (k === 'then') {
          const newerRead = cols === 'notice_id, solicitation_number, posted_date, description';
          if (newerRead && all === 'error') return (res: (v: unknown) => unknown) => res({ data: null, count: null, error: { message: 'timeout' } });
          const data = table !== 'sam_opportunities' ? [] : newerRead ? all as Row[] : searched;
          return (res: (v: unknown) => unknown) => res({ data, count: data.length, error: null });
        }
        if (k === 'select') return (c: string) => { cols = c; return chain; };
        return () => chain;
      },
      apply: () => chain,
    });
    return chain;
  };
  return { from: (t: string) => make(t), rpc: () => make('rpc') };
}
const OPEN_ONLY = { open_now: true, coming_back: false, coming_soon: false };

describe('Open now: the latest notice text overrides its dates', () => {
  // Fixed clock: the day the regression case was confirmed (fixture dates are relative to it).
  beforeAll(() => { vi.useFakeTimers({ toFake: ['Date'] }); vi.setSystemTime(new Date('2026-12-20T12:00:00Z')); });
  afterAll(() => { vi.useRealTimers(); });
  it('withdrawn notices (no longer valid, canceled and replaced) are not Open now, and are named with their own words', async () => {
    const rows = [row(fx.W912EP27RA009, 'Maintenance dredging MATOC'), row(fx.FA251827RCNECTS, 'Maintenance dredging network services'), PLAIN];
    const r = await findOpportunities({ query: 'maintenance dredging', limit_per_horizon: 10, horizons: OPEN_ONLY }, { client: client(rows) });
    const open = r.horizons.open_now;
    expect(open.items.map((i) => i.notice_id)).toEqual(['plain-dredge']);
    expect(open.withdrawn_excluded?.count).toBe(2);
    const dredge = open.withdrawn_excluded!.notices.find((n) => n.solicitation_number === 'W912EP27RA009')!;
    expect(dredge.replaced_by).toBe('W912EP27RA012');
    expect(fx.W912EP27RA009.description).toContain(dredge.quote);
    expect(r.presentation.host_rules.some((h) => h.includes('withdrawn_excluded'))).toBe(true);
  });

  it('an older version with ordinary text does not bring a withdrawn notice back (latest version wins)', async () => {
    const older = row(fx.FA251827RCNECTS, 'Maintenance dredging network services', {
      notice_id: 'older-cnects', posted_date: '2026-11-01T00:00:00+00:00', description: 'Request for proposals for CNECTS.',
    });
    const latest = row(fx.FA251827RCNECTS, 'Maintenance dredging network services', { posted_date: '2026-12-11T00:00:00+00:00' });
    const r = await findOpportunities({ query: 'maintenance dredging', limit_per_horizon: 10, horizons: OPEN_ONLY }, { client: client([older, latest, PLAIN]) });
    expect(r.horizons.open_now.items.map((i) => i.notice_id)).toEqual(['plain-dredge']);
  });

  it('a notice restricted to existing BPA holders is shown but never biddable, with its quote', async () => {
    const lmir = row(fx['1240BG27Q0004'], 'Weed thinning for Medford Forest Nursery', { naics_code: '115310', psc_code: 'F114', pop_state: 'OR' });
    const r = await findOpportunities({ query: 'weed thinning', limit_per_horizon: 10, horizons: OPEN_ONLY }, { client: client([lmir]) });
    const item = r.horizons.open_now.items[0];
    expect(item.notice_id).toBe(fx['1240BG27Q0004'].notice_id);
    expect(item.not_biddable).toBe(true);
    const nt = item.notice_text as { restricted: boolean; findings: Array<{ quote: string }>; note: string };
    expect(nt.restricted).toBe(true);
    for (const f of nt.findings) expect(fx['1240BG27Q0004'].description).toContain(f.quote);
  });

  it('ordinary notices are unchanged', async () => {
    const r = await findOpportunities({ query: 'maintenance dredging', limit_per_horizon: 10, horizons: OPEN_ONLY }, { client: client([PLAIN]) });
    const item = r.horizons.open_now.items[0];
    expect(item.not_biddable).toBeUndefined();
    expect(item.notice_text).toBeUndefined();
    expect(r.horizons.open_now.withdrawn_excluded).toBeUndefined();
  });

  it('a newer version that misses the search words still withdraws the older version the search found', async () => {
    const older = row(fx.FA251827RCNECTS, 'Maintenance dredging network services', {
      notice_id: 'older-cnects', posted_date: '2026-11-01T00:00:00+00:00', description: 'Request for proposals for maintenance dredging network services.',
    });
    // The latest version's text ("This posting is no long valid.") has none of the search words.
    const latest = row(fx.FA251827RCNECTS, 'Maintenance dredging network services', { posted_date: '2026-12-11T00:00:00+00:00' });
    const r = await findOpportunities({ query: 'maintenance dredging', limit_per_horizon: 10, horizons: OPEN_ONLY }, { client: splitClient([older, PLAIN], [older, latest, PLAIN]) });
    const open = r.horizons.open_now;
    expect(open.items.map((i) => i.notice_id)).toEqual(['plain-dredge']);
    expect(open.withdrawn_excluded?.notices.map((n) => n.notice_id)).toEqual([fx.FA251827RCNECTS.notice_id]);
  });
  // Reviewer B on #3607: a complete window's totals must not count a notice that a newer version withdrew on the page.
  it('a complete window does not count a page notice that a newer version withdrew', async () => {
    const older = row(fx.FA251827RCNECTS, 'Maintenance dredging network services', {
      notice_id: 'older-cnects', posted_date: '2026-11-01T00:00:00+00:00', description: 'Request for proposals for maintenance dredging network services.',
    });
    const latest = row(fx.FA251827RCNECTS, 'Maintenance dredging network services', { posted_date: '2026-12-11T00:00:00+00:00' });
    const ask = (searched: Row[], all: Row[]) => findOpportunities({ query: 'maintenance dredging', limit_per_horizon: 10, horizons: OPEN_ONLY }, { client: splitClient(searched, all) });
    const control = (await ask([PLAIN], [PLAIN])).horizons.open_now;
    const open = (await ask([older, PLAIN], [older, latest, PLAIN])).horizons.open_now;
    expect(open.items.map((i) => i.notice_id)).toEqual(['plain-dredge']);
    // 2 rows were read, 1 stands: the total, the evidence split and the unmapped count describe the 1.
    expect(open.matched_count).toBe(1);
    expect(open.matched_count).toBe(control.matched_count);
    expect(open.evidence_counts).toEqual(control.evidence_counts);
    expect(open.unmapped_count).toBe(control.unmapped_count);
    expect(open.window_size).toBe(1); // a withdrawn row leaves before ranking, so no offset counts it (Codex round 4)
  });

  // Codex round 3 on #3607 (1f75a8a9): a withdrawn match left before its newer versions were read.
  describe('a withdrawn match leaves only after its newer versions are read', () => {
    const cancelled = { ...PLAIN, notice_id: 'older-cancel', description: 'This solicitation is cancelled. Maintenance dredging, Jacksonville Harbor.', posted_date: '2026-12-01T00:00:00+00:00' };
    const ask = (all: Row[]) => findOpportunities({ query: 'maintenance dredging', limit_per_horizon: 10, horizons: OPEN_ONLY }, { client: splitClient([cancelled], all) });
    it('a newer version that missed the search and reopens the solicitation brings it back', async () => {
      const reissued = { ...PLAIN, notice_id: 'newer-reissue', description: 'Request for proposals reissued. Full and open competition.', posted_date: '2026-12-10T00:00:00+00:00' };
      const open = (await ask([cancelled, reissued])).horizons.open_now;
      expect(open.items.map((i) => i.notice_id)).toEqual(['older-cancel']);
      expect(open.withdrawn_excluded).toBeUndefined();
      expect(open.latest_version_unchecked).toBeUndefined();
    });
    it('a newer version that is also withdrawn keeps it out', async () => {
      const dead = { ...PLAIN, notice_id: 'newer-dead', description: 'This posting is no longer valid.', posted_date: '2026-12-10T00:00:00+00:00' };
      const open = (await ask([cancelled, dead])).horizons.open_now;
      expect(open.items).toEqual([]);
      expect(open.withdrawn_excluded?.notices.map((n) => n.notice_id)).toEqual(['newer-dead']);
    });
    it('no newer version: withdrawn by its own text, as before', async () => {
      const open = (await ask([cancelled])).horizons.open_now;
      expect(open.items).toEqual([]);
      expect(open.withdrawn_excluded?.notices.map((n) => n.notice_id)).toEqual(['older-cancel']);
    });
    it('a newer-version read cut off at the row cap keeps it out and says so', async () => {
      const filler = Array.from({ length: 1000 }, (_, i) => ({ notice_id: `f${i}`, solicitation_number: 'OTHER27R0001', posted_date: '2026-12-01T00:00:00+00:00', description: 'x' }));
      const open = (await ask([cancelled, ...filler])).horizons.open_now;
      expect(open.items).toEqual([]);
      expect(open.latest_version_unchecked).toBe(true);
    });
  });

  // Codex on #3607: the newest version's text replaces the shown one's in full, not only when it is adverse.
  it('a newer unrestricted version lifts an older restriction, and a newer unreadable one makes it unknown', async () => {
    const older = row(fx['1240BG27Q0004'], 'Weed thinning for Medford Forest Nursery', {
      notice_id: 'older-1240', naics_code: '115310', psc_code: 'F114', pop_state: 'OR', posted_date: '2026-12-01T00:00:00+00:00',
    });
    const lifted = { ...older, notice_id: 'newer-1240', posted_date: '2026-12-10T00:00:00+00:00', description: 'Request for quotes for weed thinning. Full and open competition.' };
    const r1 = await findOpportunities({ query: 'weed thinning', limit_per_horizon: 10, horizons: OPEN_ONLY }, { client: splitClient([older], [older, lifted]) });
    expect(r1.horizons.open_now.items[0].not_biddable).toBeUndefined();
    expect(r1.horizons.open_now.items[0].notice_text).toBeUndefined();

    const olderPlain = { ...PLAIN, notice_id: 'older-plain', posted_date: '2026-12-01T00:00:00+00:00' };
    const blank = { ...PLAIN, notice_id: 'newer-blank', posted_date: '2026-12-15T00:00:00+00:00', description: null };
    const r2 = await findOpportunities({ query: 'maintenance dredging', limit_per_horizon: 10, horizons: OPEN_ONLY }, { client: splitClient([olderPlain], [olderPlain, blank]) });
    expect(r2.horizons.open_now.items[0]).toMatchObject({ notice_text_unavailable: true, not_biddable: true, status: 'unknown' });
  });

  // Codex on #3607 (86e41a05): a page whose every notice a newer version withdraws returned has_more with next_offset 0.
  it('a page where every notice is withdrawn by a newer version still advances past it', async () => {
    const mk = (n: string, day: string): Row => ({
      ...PLAIN, notice_id: `plain-${n}`, solicitation_number: `W912EP27R00${n}`, title: `Maintenance dredging ${n}`,
      posted_date: '2026-12-01T00:00:00+00:00', response_deadline: `2027-02-${day}T18:00:00+00:00`,
    });
    const a = mk('11', '10'); const b = mk('12', '11'); const c = mk('13', '12');
    const withdrawnLater = (r: Row): Row => ({ ...r, notice_id: `${r.notice_id}-later`, posted_date: '2026-12-15T00:00:00+00:00', description: 'This posting is no longer valid.' });
    const all = [a, b, c, withdrawnLater(a), withdrawnLater(b)];
    const seen: Array<string | null> = [];
    let offset = 0;
    for (let i = 0; i < 4; i += 1) {
      const r = await findOpportunities({ query: 'maintenance dredging', limit_per_horizon: 2, offset_per_horizon: offset, horizons: OPEN_ONLY }, { client: splitClient([a, b, c], all) });
      const open = r.horizons.open_now;
      seen.push(...open.items.map((x) => x.notice_id));
      if (!open.page?.has_more) break;
      expect(open.page.next_offset).toBeGreaterThan(offset);
      offset = open.page.next_offset!;
    }
    // Withdrawn rows leave before ranking (Codex round 4), so the one standing notice is on the first page and nothing follows.
    expect(seen).toEqual(['plain-13']);
    expect(offset).toBe(0);
  });

  // Codex round 8 on #3607: a failed newer-version read must not leave the older text deciding.
  it('a failed newer-version read leaves an ordinary notice unknown and not biddable', async () => {
    const r = await findOpportunities({ query: 'maintenance dredging', limit_per_horizon: 10, horizons: OPEN_ONLY }, { client: splitClient([PLAIN], 'error') });
    const open = r.horizons.open_now;
    expect(open.items[0]).toMatchObject({ notice_id: PLAIN.notice_id, status: 'unknown', not_biddable: true, notice_text_unavailable: true });
    expect(open.latest_version_unchecked).toBe(true);
  });
});
