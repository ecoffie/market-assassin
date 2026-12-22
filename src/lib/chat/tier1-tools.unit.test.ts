/**
 * Tier-1 chat tools — behavior tests (public data, no per-user isolation).
 * Focus: correct filtering (active + open only), no-fabrication on empty,
 * clean schema, arg validation.
 */
import { afterAll, beforeAll, describe, it, expect, vi } from 'vitest';
import noticeTextCases from '@/lib/sam/__fixtures__/notice-text/regression-cases.json';
import { collapseSamVersions, makeTier1Tools, TIER1_TOOL_DEFS, TIER1_TOOL_NAMES, pickNarrowerTokenHits, type Tier1Db } from './tier1-tools';

// Mock the vocabulary lib.
const vocabCalls: string[][] = [];
vi.mock('@/lib/market/vocabulary', () => ({
  getVocabularyForCodes: vi.fn(async (codes: string[]) => {
    vocabCalls.push(codes);
    if (codes.includes('000000')) return [];
    return [
      { term: 'cybersecurity', kind: 'word', weight: 9.1, df: 420 },
      { term: 'incident response', kind: 'bigram', weight: 7.3, df: 130 },
    ];
  }),
}));

/** Stub Supabase that records the filters applied and returns `rows`. */
function stubDb(rows: unknown[], captured: { table?: string; calls: Array<[string, unknown]> }): Tier1Db {
  const chain: Record<string, unknown> = {};
  const rec = (name: string, ...a: unknown[]) => { captured.calls.push([name, a[0]]); return chain; };
  chain.select = () => chain;
  chain.eq = (c: string, v: unknown) => rec(`eq:${c}`, v);
  chain.in = (c: string, v: unknown) => rec(`in:${c}`, v);
  chain.gte = (c: string, v: unknown) => rec(`gte:${c}`, v);
  chain.ilike = (c: string, v: unknown) => rec(`ilike:${c}`, v);
  chain.textSearch = (c: string, q: unknown) => rec(`textSearch:${c}`, q);
  chain.order = () => chain;
  chain.limit = async (n: number) => { captured.calls.push(['limit', n]); return { data: rows, error: null }; };
  return {
    from(table: string) { captured.table = table; return chain as unknown as ReturnType<Tier1Db['from']>; },
  };
}

describe('Tier-1 tool definitions', () => {
  it('registers exactly the two SHARED (MCP-safe) Tier-1 tools', () => {
    expect([...TIER1_TOOL_NAMES].sort()).toEqual(['get_market_vocabulary', 'search_sam_opportunities']);
  });
  it('forbids extra properties on every tool', () => {
    for (const def of TIER1_TOOL_DEFS) expect(def.function.parameters.additionalProperties).toBe(false);
  });
  it('sam search requires a keyword; vocabulary requires naics', () => {
    const sam = TIER1_TOOL_DEFS.find((t) => t.function.name === 'search_sam_opportunities')!;
    const vocab = TIER1_TOOL_DEFS.find((t) => t.function.name === 'get_market_vocabulary')!;
    expect(sam.function.parameters.required).toContain('keyword');
    expect(vocab.function.parameters.required).toContain('naics');
  });
});

describe('search_sam_opportunities', () => {
  it('filters to active + not-yet-closed and runs FTS on the keyword', async () => {
    const captured = { calls: [] as Array<[string, unknown]> };
    const db = stubDb([{ title: 'Cyber Support', department: 'DHS', response_deadline: '2026-08-01' }], captured);
    const tools = makeTier1Tools(db);
    await tools.execute('search_sam_opportunities', { keyword: 'cybersecurity' });

    expect(captured.table).toBe('sam_opportunities');
    const names = captured.calls.map(([n]) => n);
    expect(names).toContain('eq:active');            // active only
    expect(names).toContain('gte:response_deadline'); // not-yet-closed
    expect(names.some((n) => n === 'textSearch:search_tsv')).toBe(true); // FTS, not ILIKE
  });

  // We read the LOCAL sam_opportunities cache. Default is a compact page of 10
  // (plus one lookahead so has_more is honest). Ask for a larger limit or offset
  // to page. Ceiling is a context guard, not a data-cost guard.
  it('defaults to a compact page of 10 and clamps a caller-supplied limit to [1, 50]', async () => {
    const limitFor = async (limit: unknown) => {
      const captured = { calls: [] as Array<[string, unknown]> };
      const tools = makeTier1Tools(stubDb([], captured));
      await tools.execute('search_sam_opportunities', { keyword: 'it', limit });
      const found = captured.calls.find(([n]) => n === 'limit');
      return found?.[1];
    };
    expect(await limitFor(undefined)).toBe(11); // default 10 + 1 lookahead for has_more
    expect(await limitFor(40)).toBe(41);         // honored within range
    expect(await limitFor(999)).toBe(51);        // clamped to 50 + 1
    expect(await limitFor(0)).toBe(2);           // floored to 1 + 1
    expect(await limitFor('nope')).toBe(11);     // invalid → default
  });

  it('applies optional naics + set_aside filters when given', async () => {
    const captured = { calls: [] as Array<[string, unknown]> };
    const tools = makeTier1Tools(stubDb([], captured));
    await tools.execute('search_sam_opportunities', { keyword: 'it', naics: '541512', set_aside: 'WOSB' });
    expect(captured.calls).toContainEqual(['eq:naics_code', '541512']);
    // The CODE column, never an ILIKE over the free-text description.
    expect(captured.calls).toContainEqual(['in:set_aside_code', ['WOSB', 'WOSBSS']]);
    expect(captured.calls.some(([n]) => n === 'ilike:set_aside_description')).toBe(false);
  });

  // Regression: 2026-07-17. The filter was ilike('set_aside_description','%8(a)%')
  // and the tool's own description told the model to send "8(a)". SAM writes the
  // COMPETED notices as "8a Competed" (no parens), so that matched 66 rows and
  // missed all 130 competed ones — returning ZERO for a state with only competed
  // notices, with no error. Live data at the time: 66 vs 196.
  it('"8(a)" matches BOTH competed (8A) and sole-source (8AN) — the substring never could', async () => {
    const captured = { calls: [] as Array<[string, unknown]> };
    const tools = makeTier1Tools(stubDb([], captured));
    await tools.execute('search_sam_opportunities', { keyword: 'construction', set_aside: '8(a)' });
    expect(captured.calls).toContainEqual(['in:set_aside_code', ['8A', '8AN']]);
  });

  it('accepts the human spellings and raw codes for the same program', async () => {
    for (const term of ['8(a)', '8a', '8A']) {
      const captured = { calls: [] as Array<[string, unknown]> };
      const tools = makeTier1Tools(stubDb([], captured));
      await tools.execute('search_sam_opportunities', { keyword: 'x', set_aside: term });
      expect(captured.calls).toContainEqual(['in:set_aside_code', ['8A', '8AN']]);
    }
    // A raw code still resolves to exactly itself (precision when asked for).
    const cap = { calls: [] as Array<[string, unknown]> };
    await makeTier1Tools(stubDb([], cap)).execute('search_sam_opportunities', { keyword: 'x', set_aside: '8AN' });
    expect(cap.calls).toContainEqual(['in:set_aside_code', ['8AN']]);
  });

  it('an unknown set-aside is an ERROR listing valid options — never a silent zero', async () => {
    const captured = { calls: [] as Array<[string, unknown]> };
    const tools = makeTier1Tools(stubDb([], captured));
    const res = await tools.execute('search_sam_opportunities', { keyword: 'it', set_aside: 'banana' });
    expect(res.ok).toBe(false);
    expect(res.error).toBe('unknown_set_aside');
    expect(String(res.message)).toContain('8(a)');
    // and it must not have silently queried
    expect(captured.calls.some(([n]) => n === 'in:set_aside_code')).toBe(false);
  });

  it('a zero-result note names the set-aside filter that produced it', async () => {
    const tools = makeTier1Tools(stubDb([], { calls: [] }));
    const res = await tools.execute('search_sam_opportunities', { keyword: 'roofing', set_aside: '8(a)' });
    expect(res.count).toBe(0);
    // "nothing exists" vs "nothing matched THIS filter" must be distinguishable.
    expect(String(res.note)).toContain('8(a)');
    expect(String(res.note)).toContain('8A/8AN');
  });

  it('empty keyword is rejected (never a bare all-SAM dump)', async () => {
    const tools = makeTier1Tools(stubDb([], { calls: [] }));
    const res = await tools.execute('search_sam_opportunities', { keyword: '  ' });
    expect(res.ok).toBe(false);
    expect(res.error).toBe('keyword_required');
  });

  it('no matches → honest note + count 0 (no fabrication surface)', async () => {
    const tools = makeTier1Tools(stubDb([], { calls: [] }));
    const res = await tools.execute('search_sam_opportunities', { keyword: 'zzznomatch' });
    expect(res.ok).toBe(true);
    expect(res.count).toBe(0);
    expect(res.items).toEqual([]);
    expect(String(res.note)).toMatch(/no open sam/i);
  });

  it('phrase miss keeps the narrower token, not the union', () => {
    const best = pickNarrowerTokenHits([
      { token: 'remediation', rows: [1, 2, 3, 4, 5, 6, 7] },
      { token: 'PFAS', rows: [1, 2, 3, 4] },
    ]);
    expect(best?.token).toBe('PFAS');
    expect(best?.rows).toHaveLength(4);
    expect(pickNarrowerTokenHits([{ token: 'x', rows: [] }])).toBeNull();
  });

  it('maps rows to the citable shape (notice_id/agency/deadline/link) and paginates', async () => {
    const rows = [{
      notice_id: 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
      title: 'Cyber Support', department: 'DHS', naics_code: '541512',
      response_deadline: '2026-08-01', ui_link: 'https://sam.gov/x',
    }];
    const tools = makeTier1Tools(stubDb(rows, { calls: [] }));
    const res = await tools.execute('search_sam_opportunities', { keyword: 'cyber' }) as {
      count: number; has_more: boolean; offset: number; limit: number; items: Array<Record<string, unknown>>;
    };
    expect(res.count).toBe(1);
    expect(res.has_more).toBe(false);
    expect(res.limit).toBe(10);
    expect(res.items[0]).toMatchObject({
      notice_id: 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
      title: 'Cyber Support', agency: 'DHS', naics: '541512', link: 'https://sam.gov/x',
    });
  });
});

describe('get_market_vocabulary', () => {
  it('passes the NAICS codes through to the vocabulary lib', async () => {
    vocabCalls.length = 0;
    const tools = makeTier1Tools(stubDb([], { calls: [] }));
    await tools.execute('get_market_vocabulary', { naics: ['541512', '541519'] });
    expect(vocabCalls[0]).toEqual(['541512', '541519']);
  });

  it('returns terms with award counts', async () => {
    const tools = makeTier1Tools(stubDb([], { calls: [] }));
    const res = await tools.execute('get_market_vocabulary', { naics: ['541512'] }) as { count: number; terms: Array<Record<string, unknown>> };
    expect(res.count).toBe(2);
    expect(res.terms[0]).toMatchObject({ term: 'cybersecurity', awards: 420 });
  });

  it('empty naics rejected; unindexed NAICS → honest note', async () => {
    const tools = makeTier1Tools(stubDb([], { calls: [] }));
    const bad = await tools.execute('get_market_vocabulary', { naics: [] });
    expect(bad.ok).toBe(false);
    const none = await tools.execute('get_market_vocabulary', { naics: ['000000'] });
    expect(none.count).toBe(0);
    expect(String(none.note)).toMatch(/no market vocabulary/i);
  });
});

describe('execute — unknown tool', () => {
  it('never silently succeeds', async () => {
    const tools = makeTier1Tools(stubDb([], { calls: [] }));
    const res = await tools.execute('drop_all', {});
    expect(res.ok).toBe(false);
    expect(String(res.error)).toMatch(/unknown_tool/);
  });
});

// Regression case notice-body-overrides-status (2026-12-22): the notice's own latest words win over its dates.
describe('search_sam_opportunities — notice text overrides dates', () => {
  // Fixed clock: the day the regression case was confirmed (fixture dates are relative to it).
  beforeAll(() => { vi.useFakeTimers({ toFake: ['Date'] }); vi.setSystemTime(new Date('2026-12-20T12:00:00Z')); });
  afterAll(() => { vi.useRealTimers(); });
  const fx = Object.fromEntries(noticeTextCases.map((c) => [c.case, c]));
  const row = (c: (typeof noticeTextCases)[number], extra: Record<string, unknown> = {}) => ({
    notice_id: c.notice_id, title: c.case, solicitation_number: c.solicitation_number, notice_type: c.notice_type,
    response_deadline: '2027-01-25T18:00:00+00:00', description: c.description, posted_date: '2026-12-18T00:00:00+00:00', ...extra,
  });

  it('a notice whose latest version is withdrawn is left out, with its older versions, and named', async () => {
    const olderCnects = row(fx.FA251827RCNECTS, {
      notice_id: 'older-cnects', posted_date: '2026-11-01T00:00:00+00:00', description: 'Request for proposals for CNECTS services.',
    });
    const plain = { notice_id: 'plain', title: 'Network support', solicitation_number: 'FA000027R0001', response_deadline: '2027-02-01', description: 'Request for proposals for network support.', posted_date: '2026-12-01' };
    const db = stubDb([row(fx.FA251827RCNECTS, { posted_date: '2026-12-11T00:00:00+00:00' }), olderCnects, row(fx.W912EP27RA009), plain], { calls: [] });
    const out = await makeTier1Tools(db).execute('search_sam_opportunities', { keyword: 'network' }) as {
      items: Array<{ notice_id: string }>; withdrawn_excluded: Array<{ solicitation: string; quote: string; replaced_by: string | null }>;
    };
    expect(out.items.map((i) => i.notice_id)).toEqual(['plain']);
    expect(out.withdrawn_excluded.map((w) => w.solicitation).sort()).toEqual(['FA251827RCNECTS', 'W912EP27RA009']);
    expect(out.withdrawn_excluded.find((w) => w.solicitation === 'W912EP27RA009')?.replaced_by).toBe('W912EP27RA012');
    expect(fx.FA251827RCNECTS.description).toContain(out.withdrawn_excluded.find((w) => w.solicitation === 'FA251827RCNECTS')!.quote);
    // The notice text is read, never returned whole.
    expect(JSON.stringify(out.items)).not.toContain('Request for proposals for network support');
  });

  it('a notice restricted to existing BPA holders stays visible but is never biddable', async () => {
    const db = stubDb([row(fx['1240BG27Q0004'])], { calls: [] });
    const out = await makeTier1Tools(db).execute('search_sam_opportunities', { keyword: 'weed' }) as {
      items: Array<{ not_biddable?: boolean; notice_text?: { restricted: boolean; note: string } }>;
    };
    expect(out.items[0].not_biddable).toBe(true);
    expect(out.items[0].notice_text?.restricted).toBe(true);
    expect(out.items[0].notice_text?.note).toContain('restricted to those approved companies eligible for call orders');
  });

  /** Search queries return `search` cut to the asked limit; the unfiltered newer-version read returns `versions`. */
  const splitDb = (search: unknown[], versions: unknown[]): Tier1Db => {
    const make = () => {
      let newerRead = false;
      const chain: Record<string, unknown> = {};
      for (const m of ['select', 'eq', 'gte', 'ilike', 'textSearch', 'order', 'or', 'like']) chain[m] = () => chain;
      chain.in = (c: string) => { if (c === 'solicitation_number') newerRead = true; return chain; };
      chain.limit = async (n: number) => ({ data: newerRead ? versions : search.slice(0, n), error: null });
      return chain;
    };
    return { from: () => make() as unknown as ReturnType<Tier1Db['from']> };
  };
  const plainRow = (id: string, sol: string, posted: string) => ({
    notice_id: id, title: `Network ${id}`, solicitation_number: sol, response_deadline: '2027-02-01T00:00:00+00:00',
    posted_date: posted, description: 'Request for proposals for network support.',
  });

  // Codex on #3607: offsets counted collapsed listings against a raw-row window, so B and D were never shown.
  it('pages over listings, not raw amendment rows: every listing appears exactly once', async () => {
    const search = [
      plainRow('A1', 'FA000027RA001', '2026-12-01'), plainRow('A2', 'FA000027RA001', '2026-12-02'),
      plainRow('A3', 'FA000027RA001', '2026-12-03'), plainRow('B', 'FA000027RB001', '2026-12-01'),
      plainRow('C', 'FA000027RC001', '2026-12-01'), plainRow('D', 'FA000027RD001', '2026-12-01'),
    ];
    const seen: string[] = [];
    let last: { has_more: boolean; note?: string } = { has_more: true };
    for (const offset of [0, 2, 4]) {
      const out = await makeTier1Tools(splitDb(search, [])).execute('search_sam_opportunities', { keyword: 'network', limit: 2, offset }) as {
        items: Array<{ notice_id: string }>; has_more: boolean; note?: string;
      };
      seen.push(...out.items.map((i) => i.notice_id));
      last = out;
      if (offset === 0) expect(out.has_more).toBe(true);
    }
    expect(seen).toEqual(['A3', 'B', 'C', 'D']);
    expect(last.has_more).toBe(false);
    expect(last.note ?? '').not.toMatch(/no longer stands/);
  });

  // Codex round 4 on #3607: a withdrawal found in the raw window and one found by the newer-version read must give the
  // same listing positions, so no offset skips a live listing.
  it('offsets are stable when a withdrawn amendment sits deep in the raw window', async () => {
    const a1 = plainRow('A1', 'FA000027RA001', '2026-12-01');
    const a2 = { ...plainRow('A2', 'FA000027RA001', '2026-12-05'), description: 'This solicitation is cancelled.' };
    const search = [a1, plainRow('B', 'FA000027RB001', '2026-12-01'), plainRow('C', 'FA000027RC001', '2026-12-01'), a2];
    const seen: string[] = [];
    for (const offset of [0, 1, 2]) {
      const out = await makeTier1Tools(splitDb(search, [a1, a2])).execute('search_sam_opportunities', { keyword: 'network', limit: 1, offset }) as {
        items: Array<{ notice_id: string }>;
      };
      seen.push(...out.items.map((i) => i.notice_id));
    }
    expect(seen).toEqual(['B', 'C']);
  });

  // Neon review on #3607: a failed widening read was taken as the end of the matches (has_more false, no note).
  it('a failed widening read keeps has_more true and says the read was cut short', async () => {
    const amendments = Array.from({ length: 11 }, (_, i) => plainRow(`A${i}`, 'FA000027RA001', `2026-12-${String(i + 1).padStart(2, '0')}`));
    const make = () => {
      let newerRead = false;
      const chain: Record<string, unknown> = {};
      for (const m of ['select', 'eq', 'gte', 'ilike', 'textSearch', 'order', 'or', 'like']) chain[m] = () => chain;
      chain.in = (c: string) => { if (c === 'solicitation_number') newerRead = true; return chain; };
      chain.limit = async (n: number) => {
        if (newerRead) return { data: [], error: null };
        return n > 11 ? { data: null, error: { message: 'timeout' } } : { data: amendments.slice(0, n), error: null };
      };
      return chain;
    };
    const db: Tier1Db = { from: () => make() as unknown as ReturnType<Tier1Db['from']> };
    const out = await makeTier1Tools(db).execute('search_sam_opportunities', { keyword: 'network', limit: 10, offset: 0 }) as {
      items: unknown[]; has_more: boolean; window_partial?: boolean; window_note?: string;
    };
    expect(out.items).toHaveLength(1);
    expect(out.has_more).toBe(true);
    expect(out.window_partial).toBe(true);
    expect(out.window_note).toMatch(/more matches may exist/);
  });

  // Codex round 5 on #3607: offsets past a capped raw window re-sliced the same prefix with has_more true forever.
  it('a raw window filled by withdrawn matches stops paging and says more may exist', async () => {
    const dead = Array.from({ length: 1000 }, (_, i) => ({ ...plainRow(`W${i}`, `FA000027RW${String(i).padStart(3, '0')}`, '2026-12-01'), description: 'This solicitation is cancelled.' }));
    const search = [...dead, plainRow('S', 'FA000027RS001', '2026-12-01')];
    const out = await makeTier1Tools(splitDb(search, [])).execute('search_sam_opportunities', { keyword: 'network', limit: 1, offset: 0 }) as {
      items: unknown[]; has_more: boolean; window_capped?: boolean; window_note?: string;
    };
    expect(out.items).toEqual([]);
    expect(out.has_more).toBe(false);
    expect(out.window_capped).toBe(true);
    expect(out.window_note).toMatch(/more matches may exist/);
  });

  // Codex round 8 on #3607: a failed newer-version read must not leave the older text deciding.
  it('a failed newer-version read leaves an ordinary notice unknown and not biddable', async () => {
    const make = () => {
      let newerRead = false;
      const chain: Record<string, unknown> = {};
      for (const m of ['select', 'eq', 'gte', 'ilike', 'textSearch', 'order', 'or', 'like']) chain[m] = () => chain;
      chain.in = (c: string) => { if (c === 'solicitation_number') newerRead = true; return chain; };
      chain.limit = async (n: number) => (newerRead ? { data: null, error: { message: 'timeout' } } : { data: [plainRow('P', 'FA000027RP001', '2026-12-01')].slice(0, n), error: null });
      return chain;
    };
    const db = { from: () => make() as unknown as ReturnType<Tier1Db['from']> } as Tier1Db;
    const out = await makeTier1Tools(db).execute('search_sam_opportunities', { keyword: 'network' }) as {
      items: Array<Record<string, unknown>>; latest_version_unchecked?: boolean;
    };
    expect(out.items[0]).toMatchObject({ notice_id: 'P', status: 'unknown', not_biddable: true, notice_text_unavailable: true });
    expect(out.latest_version_unchecked).toBe(true);
  });

  it('a notice whose text cannot be read is listed as unknown and not biddable', async () => {
    const out = await makeTier1Tools(splitDb([{ ...plainRow('U', 'FA000027RU001', '2026-12-01'), description: null }], [])).execute('search_sam_opportunities', { keyword: 'network' }) as {
      items: Array<{ notice_text_unavailable?: boolean; not_biddable?: boolean; status?: string }>;
    };
    expect(out.items[0]).toMatchObject({ notice_text_unavailable: true, not_biddable: true, status: 'unknown' });
  });

  // Codex on #3607: the newest version's text replaces the shown one's in full, not only when it is adverse.
  it('a newer unrestricted version lifts an older restriction', async () => {
    const older = row(fx['1240BG27Q0004'], { notice_id: 'older-1240', posted_date: '2026-12-01T00:00:00+00:00' });
    const newer = { notice_id: 'newer-1240', solicitation_number: older.solicitation_number, posted_date: '2026-12-10T00:00:00+00:00', description: 'Request for quotes for weed control. Full and open competition.' };
    const out = await makeTier1Tools(splitDb([older], [newer])).execute('search_sam_opportunities', { keyword: 'weed' }) as {
      items: Array<{ not_biddable?: boolean; notice_text?: unknown }>;
    };
    expect(out.items[0].not_biddable).toBeUndefined();
    expect(out.items[0].notice_text).toBeUndefined();
  });

  it('a newer version with no readable text makes the shown notice unknown', async () => {
    const older = plainRow('older-x', 'FA000027RX001', '2026-12-01T00:00:00+00:00');
    const newer = { notice_id: 'newer-x', solicitation_number: 'FA000027RX001', posted_date: '2026-12-10T00:00:00+00:00', description: null };
    const out = await makeTier1Tools(splitDb([older], [newer])).execute('search_sam_opportunities', { keyword: 'network' }) as {
      items: Array<{ notice_text_unavailable?: boolean }>;
    };
    expect(out.items[0].notice_text_unavailable).toBe(true);
  });

  // Codex round 3 on #3607 (1f75a8a9): a withdrawn match left before its newer versions were read, so a later version
  // that missed the search could never reopen it.
  describe('a withdrawn match is excluded only after its newer versions are read', () => {
    const cancelled = { ...plainRow('older-c', 'FA000027RC009', '2026-12-01T00:00:00+00:00'), description: 'This solicitation is cancelled.' };
    type Out = { count: number; items: Array<{ notice_id: string }>; withdrawn_excluded?: Array<{ notice_id: string | null }>; latest_version_unchecked?: boolean };
    const run = (versions: unknown[]) => makeTier1Tools(splitDb([cancelled], versions)).execute('search_sam_opportunities', { keyword: 'network' }) as Promise<Out>;

    it('a newer unrestricted version reopens it: shown, nothing attributed to the latest version', async () => {
      const out = await run([{ notice_id: 'newer-c', solicitation_number: 'FA000027RC009', posted_date: '2026-12-10T00:00:00+00:00', description: 'Request for proposals reissued. Full and open competition.' }]);
      expect(out.items.map((i) => i.notice_id)).toEqual(['older-c']);
      expect(out.withdrawn_excluded).toBeUndefined();
    });
    it('a newer version that is also withdrawn keeps it out', async () => {
      const out = await run([{ notice_id: 'newer-c', solicitation_number: 'FA000027RC009', posted_date: '2026-12-10T00:00:00+00:00', description: 'This posting is no longer valid.' }]);
      expect(out.items).toEqual([]);
      // The quote is the newer version's words, so it is attributed to that version (Neon review on #3607).
      expect(out.withdrawn_excluded?.map((w) => w.notice_id)).toEqual(['newer-c']);
      expect((out.withdrawn_excluded as Array<{ quote?: string }>)[0].quote).toBe('This posting is no longer valid.');
    });
    it('no newer version at all: still withdrawn, and checked', async () => {
      const out = await run([]);
      expect(out.items).toEqual([]);
      expect(out.withdrawn_excluded).toHaveLength(1);
      expect(out.latest_version_unchecked).toBeUndefined();
    });
    it('a newer-version read cut off at the row cap leaves it withdrawn and says the read is unchecked', async () => {
      const filler = Array.from({ length: 1000 }, (_, i) => ({ notice_id: `f${i}`, solicitation_number: 'OTHER27R0001', posted_date: '2026-12-01T00:00:00+00:00', description: 'x' }));
      const out = await run(filler);
      expect(out.items).toEqual([]);
      expect(out.latest_version_unchecked).toBe(true);
    });
  });

  it('a page whose every match is withdrawn says notices matched, never "nothing matched"', async () => {
    const db = stubDb([row(fx.FA251827RCNECTS)], { calls: [] });
    const out = await makeTier1Tools(db).execute('search_sam_opportunities', { keyword: 'network' }) as { count: number; note: string; withdrawn_excluded: unknown[] };
    expect(out.count).toBe(0);
    expect(out.note).toMatch(/^Notices matched "network", but every one on this page says it no longer stands/);
    expect(out.withdrawn_excluded).toHaveLength(1);
  });

  // Step 36 (2026-12-21, from Eric's fix-notice-integrity-unseen12 worktree): this search returned uncollapsed
  // amendment rows, stale deadlines first, so Opus read the Dec 14 RFI deadline instead of the Dec 16 amendment's.
  it('collapses same-solicitation amendments to the latest posted version and reports version_count + deadline_conflict', async () => {
    const rows = [
      {
        notice_id: '96cf7b8d4c794b6ab87aeba851561356', solicitation_number: '797-FSS-00-0115-R5',
        title: 'RFP-797-FSS-00-0115-R4: 621I Healthcare Staffing', department: 'VETERANS AFFAIRS, DEPARTMENT OF',
        posted_date: '2026-12-14T00:00:00+00:00', response_deadline: '2027-01-14T23:00:00+00:00',
        description: 'Response deadline: January 14, 2027 at 6:00 pm CT. RFI Disclaimer: This RFI does not constitute a solicitation.',
      },
      {
        notice_id: '3e68158b511f453d9a1ae77874333399', solicitation_number: '797-FSS-00-0115-R5',
        title: 'RFI - FSS 797-FSS-00-0115 - 621I Healthcare Staffing', department: 'VETERANS AFFAIRS, DEPARTMENT OF',
        posted_date: '2026-12-16T00:00:00+00:00', response_deadline: '2027-01-15T23:00:00+00:00',
        description: 'Response deadline: January 15, 2027 at 6:00 pm CT. RFI Disclaimer: This RFI does not constitute a solicitation.',
      },
    ];
    const res = await makeTier1Tools(stubDb(rows, { calls: [] })).execute('search_sam_opportunities', { keyword: 'healthcare staffing' }) as {
      count: number; items: Array<Record<string, unknown>>;
    };
    expect(res.count).toBe(1);
    expect(res.items[0]).toMatchObject({
      notice_id: '3e68158b511f453d9a1ae77874333399', posted_date: '2026-12-16T00:00:00+00:00',
      deadline: '2027-01-15T23:00:00+00:00', version_count: 2, deadline_conflict: true,
    });
    // An RFI saying it is not a solicitation stays answerable.
    expect(res.items[0].not_biddable).toBeUndefined();
    expect(res.items[0].notice_text).toBeUndefined();
  });

  it('a notice without readable text is marked unknown, never confirmed', async () => {
    const db = stubDb([{ notice_id: 'nodesc', title: 'X', response_deadline: '2027-02-01', description: null }], { calls: [] });
    const out = await makeTier1Tools(db).execute('search_sam_opportunities', { keyword: 'x' }) as { items: Array<Record<string, unknown>> };
    expect(out.items[0].notice_text_unavailable).toBe(true);
    expect(out.items[0]).toMatchObject({ not_biddable: true, status: 'unknown' }); // unreadable = unknown, never biddable (Codex round 4)
  });
});

/** A stub that honors .limit() on the search and answers the newer-version lookup (.in('solicitation_number')) separately. */
function versionedDb(searchRows: unknown[], versionRows: unknown[] = []): Tier1Db {
  return {
    from() {
      let versions = false;
      const chain: Record<string, unknown> = {};
      const self = () => chain;
      for (const m of ['select', 'eq', 'gte', 'ilike', 'textSearch', 'order', 'or', 'like', 'not', 'is']) chain[m] = self;
      chain.in = (c: string) => { if (c === 'solicitation_number') versions = true; return chain; };
      chain.limit = async (n: number) => ({ data: (versions ? versionRows : searchRows).slice(0, n), error: null });
      return chain as unknown as ReturnType<Tier1Db['from']>;
    },
  };
}

// Codex review of PR #3607 (2026-12-22).
describe('search_sam_opportunities — pagination is over canonical listings', () => {
  const amend = (sol: string, n: number) => ({
    notice_id: `${sol}-${n}`, solicitation_number: sol, title: `${sol} amendment ${n}`, response_deadline: '2027-02-01',
    posted_date: `2026-12-0${n}T00:00:00+00:00`, description: 'Request for proposals for network support.',
  });
  const one = (sol: string) => ({ ...amend(sol, 1), title: sol });
  const rows = [amend('SOL-AAAA1', 1), amend('SOL-AAAA1', 2), amend('SOL-AAAA1', 3), one('SOL-BBBB1'), one('SOL-CCCC1'), one('SOL-DDDD1')];
  type Out = { items: Array<{ solicitation: string }>; has_more: boolean; count: number };
  const page = async (offset: number) => await makeTier1Tools(versionedDb(rows)).execute('search_sam_opportunities', { keyword: 'network', limit: 2, offset }) as unknown as Out;

  it('A1 A2 A3 B C D with limit 2 pages A,B then C,D — no ordinary opportunity is skipped', async () => {
    const p0 = await page(0);
    const p1 = await page(2);
    expect(p0.items.map((i) => i.solicitation)).toEqual(['SOL-AAAA1', 'SOL-BBBB1']);
    expect(p0.has_more).toBe(true);
    expect(p1.items.map((i) => i.solicitation)).toEqual(['SOL-CCCC1', 'SOL-DDDD1']);
    expect(p1.has_more).toBe(false);
  });

  it('an offset past the last listing is an honest empty page, not "withdrawn"', async () => {
    const out = await page(4) as unknown as { count: number; has_more: boolean; note: string };
    expect(out).toMatchObject({ count: 0, has_more: false });
    expect(out.note).toMatch(/No more open notices matched/);
  });
});

describe('search_sam_opportunities — the newest version decides, even when it clears an older finding', () => {
  beforeAll(() => { vi.useFakeTimers({ toFake: ['Date'] }); vi.setSystemTime(new Date('2026-12-20T12:00:00Z')); });
  afterAll(() => { vi.useRealTimers(); });
  const BPA = 'This procurement is restricted to those approved companies eligible for call orders under the Land Management Integrated Resources BPA (LMIR) for USFS.';
  const base = { solicitation_number: '1240BG27Q0004', title: 'Weed treatment', response_deadline: '2027-02-01' };
  const older = (description: string | null) => ({ ...base, notice_id: 'v1', posted_date: '2026-12-01T00:00:00+00:00', description });
  const newer = (description: string | null) => ({ ...base, notice_id: 'v2', posted_date: '2026-12-10T00:00:00+00:00', description });
  const run = async (search: unknown[], versions: unknown[]) =>
    (await makeTier1Tools(versionedDb(search, versions)).execute('search_sam_opportunities', { keyword: 'weed' })) as unknown as { items: Array<Record<string, unknown>> };

  it('an older BPA-restricted version followed by a newer unrestricted version is biddable', async () => {
    const out = await run([older(BPA)], [newer('Quotes for weed treatment services are due 1 February 2027.')]);
    expect(out.items[0].not_biddable).toBeUndefined();
    expect(out.items[0].notice_text).toBeUndefined();
    expect(out.items[0].notice_text_unavailable).toBeUndefined();
  });

  it('an ordinary older version followed by a newer null description reports notice_text_unavailable', async () => {
    const out = await run([older('Quotes for weed treatment services are due 1 February 2027.')], [newer(null)]);
    expect(out.items[0].notice_text_unavailable).toBe(true);
    expect(out.items[0]).toMatchObject({ not_biddable: true, status: 'unknown' }); // unreadable = unknown, never biddable (Codex round 4)
  });

  it('an older BPA-restricted version followed by a newer null description is unknown, not still restricted', async () => {
    const out = await run([older(BPA)], [newer(null)]);
    expect(out.items[0].notice_text_unavailable).toBe(true);
    expect(out.items[0]).toMatchObject({ not_biddable: true, status: 'unknown' }); // unreadable = unknown, never biddable (Codex round 4)
    expect(out.items[0].notice_text).toBeUndefined();
  });

  it('a newer restricted version still makes an ordinary older version not biddable', async () => {
    const out = await run([older('Quotes for weed treatment services are due 1 February 2027.')], [newer(BPA)]);
    expect(out.items[0].not_biddable).toBe(true);
  });

  it('a newer withdrawn version still removes the listing', async () => {
    const out = await run([older('Quotes are due 1 February 2027.')], [newer('This posting is no longer valid.')]) as unknown as { items: unknown[]; withdrawn_excluded: unknown[] };
    expect(out.items).toEqual([]);
    expect(out.withdrawn_excluded).toHaveLength(1);
  });
});

describe('collapseSamVersions: versions without a posted_date', () => {
  const v = (notice_id: string, posted_date: string | null) => ({ notice_id, solicitation_number: 'W912EP27RA009', title: 'T', posted_date, response_deadline: '2027-01-15T00:00:00Z' });
  it('two undated versions fall back to the greater notice_id (never NaN, never first-seen)', () => {
    expect(collapseSamVersions([v('bbb', null), v('aaa', null)])[0].notice_id).toBe('bbb');
    expect(collapseSamVersions([v('aaa', null), v('bbb', null)])[0].notice_id).toBe('bbb');
  });
  it('a dated version beats an undated one, and the latest dated one wins', () => {
    expect(collapseSamVersions([v('zzz', null), v('aaa', '2026-12-01T00:00:00Z')])[0].notice_id).toBe('aaa');
    expect(collapseSamVersions([v('aaa', '2026-12-01T00:00:00Z'), v('bbb', '2026-12-11T00:00:00Z')])[0].notice_id).toBe('bbb');
  });
});
