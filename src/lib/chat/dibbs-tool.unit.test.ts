import { describe, it, expect } from 'vitest';
import type { SupabaseClient } from '@supabase/supabase-js';
import { makeDibbsTool, SEARCH_DIBBS_TOOL_DEF, DIBBS_STATUS_NOTE } from './dibbs-tool';
import { chatToolPolicy } from './chat-tool-policy';

type Call = [string, ...unknown[]];
interface Fake { calls: Call[][]; db: SupabaseClient }

/** A chainable PostgREST stand-in: records every call per query and resolves to the next scripted result. */
function fake(results: Array<{ data: unknown; error?: unknown; count?: number | null }>): Fake {
  const calls: Call[][] = [];
  let i = 0;
  const db = {
    from(table: string) {
      const mine: Call[] = [['from', table]];
      calls.push(mine);
      const res = results[i++] ?? { data: null, error: { message: 'no script' } };
      const b: Record<string, unknown> = {};
      for (const m of ['select', 'or', 'ilike', 'order', 'limit']) b[m] = (...a: unknown[]) => { mine.push([m, ...a]); return b; };
      b.maybeSingle = () => { mine.push(['maybeSingle']); return Promise.resolve({ error: null, count: null, ...res }); };
      b.then = (ok: (v: unknown) => unknown, bad: (e: unknown) => unknown) => Promise.resolve({ error: null, count: null, ...res }).then(ok, bad);
      return b;
    },
  } as unknown as SupabaseClient;
  return { calls, db };
}

const ROW = { solicitation_number: 'SPE7L1-25-T-1234', nsn: '5340-01-234-5678', fsc: '5340', description: 'BRACKET, MOUNTING', quantity: 40, unit_of_issue: 'EA', return_by_date: '2026-11-20', status: 'Open', url: 'https://www.dibbs.bsm.dla.mil/rfq/x' };

/** Any date-like string: ISO dates/timestamps, month names with a day, numeric dates. */
const DATE_RX = /\b\d{4}-\d{2}-\d{2}|\b(?:Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Sept|Oct|Nov|Dec)[a-z]*\.? \d{1,2}\b|\b\d{1,2}\/\d{1,2}\/\d{2,4}\b|\bsince\b/i;

describe('search_dibbs_rfqs (listings not being updated)', () => {
  it('the tool definition says the listings are not being updated, with no date, and how to treat an empty result', () => {
    const d = SEARCH_DIBBS_TOOL_DEF.function.description;
    expect(d).toMatch(/not being updated right now/);
    expect(d).toMatch(/never call these RFQs current, live or complete/);
    expect(d).toMatch(/never give a date for when the listings were collected or stopped/);
    expect(d).toMatch(/not none at DLA/);
    expect(d).not.toMatch(DATE_RX);
  });

  it("the status note is Eric's wording and contains no date", () => {
    expect(DIBBS_STATUS_NOTE).toBe("DIBBS listings in Mindy aren't being updated right now; check DIBBS directly for current RFQs; these rows may be closed or changed.");
    expect(DIBBS_STATUS_NOTE).not.toMatch(DATE_RX);
  });

  it('is an allowed read in the chat tool policy', () => {
    expect(chatToolPolicy('search_dibbs_rfqs', true).decision).toBe('allowed_read');
  });

  it('every result carries the words-only note; nothing the model can repeat holds a freshness date', async () => {
    const f = fake([{ data: [ROW], count: 3 }]);
    const r = await makeDibbsTool({ db: () => f.db, today: () => '2026-11-10' }).execute({ query: 'bracket' }) as Record<string, any>;
    expect(r.ok).toBe(true);
    expect(r.status).toEqual({ note: DIBBS_STATUS_NOTE });
    expect(r.matching_stored).toBe(3);
    expect(r.rfqs[0]).toMatchObject({ solicitation_number: 'SPE7L1-25-T-1234', past_return_by: false, dibbs_url: 'https://www.dibbs.bsm.dla.mil/rfq/x' });
    expect(r.rules[0]).toBe(`Say plainly: "${DIBBS_STATUS_NOTE}"`);
    // Everything except the RFQs' own return-by dates (a fact of each RFQ, not freshness) is date-free.
    const { rfqs, ...rest } = r;
    expect(JSON.stringify(rest)).not.toMatch(DATE_RX);
    expect(rfqs.map((x: Record<string, unknown>) => Object.keys(x)).flat()).not.toContain('synced_at');
    // No collection-time read at all: one query, against the RFQ columns only.
    expect(f.calls).toHaveLength(1);
    expect(JSON.stringify(f.calls[0])).not.toMatch(/synced_at|scraped_at/);
  });

  it('an unknown count is null, never 0', async () => {
    const f = fake([{ data: [], count: null }]);
    const r = await makeDibbsTool({ db: () => f.db, today: () => '2026-11-28' }).execute({ fsc: '5340' }) as Record<string, any>;
    expect(r.matching_stored).toBeNull();
  });

  it('hides past return-by dates by default (keeps unknown dates) and shows them on request', async () => {
    const f = fake([{ data: [] }, { data: null }]);
    await makeDibbsTool({ db: () => f.db, today: () => '2026-11-28' }).execute({ nsn: '5340-01' });
    expect(f.calls[0]).toContainEqual(['or', 'return_by_date.gte.2026-11-28,return_by_date.is.null']);
    expect(f.calls[0]).toContainEqual(['ilike', 'nsn', '5340-01%']);
    const g = fake([{ data: [{ ...ROW, return_by_date: '2026-11-03' }] }, { data: null }]);
    const r = await makeDibbsTool({ db: () => g.db, today: () => '2026-11-28' }).execute({ fsc: '5340', include_expired: true }) as Record<string, any>;
    expect(g.calls[0].some((c) => c[0] === 'or')).toBe(false);
    expect(r.rfqs[0].past_return_by).toBe(true);
  });

  it('customer text cannot break the filter grammar; FSC/NSN keep digits only; the limit is capped', async () => {
    const f = fake([{ data: [] }, { data: null }]);
    await makeDibbsTool({ db: () => f.db, today: () => '2026-11-28' }).execute({ query: 'valve),status.eq.x,(*', fsc: '53a4b0', limit: 500 });
    const or = f.calls[0].find((c) => c[0] === 'or' && String(c[1]).startsWith('description'))!;
    expect(String(or[1])).not.toMatch(/[()*]/);
    expect(String(or[1])).toBe('description.ilike.%valve status.eq.x%,solicitation_number.ilike.%valve status.eq.x%');
    expect(f.calls[0]).toContainEqual(['ilike', 'fsc', '5340%']);
    expect(f.calls[0]).toContainEqual(['limit', 15]);
  });

  it('only reads: no insert, update, upsert or delete is ever called', async () => {
    const f = fake([{ data: [ROW] }, { data: null }]);
    await makeDibbsTool({ db: () => f.db, today: () => '2026-11-28' }).execute({ query: 'bracket' });
    const methods = f.calls.flat().map((c) => c[0]);
    expect(methods.filter((m) => /insert|update|upsert|delete|rpc/.test(String(m)))).toEqual([]);
  });

  it('no search terms, no database, or a read error: a plain refusal that is never an empty market', async () => {
    const tool = makeDibbsTool({ db: () => null });
    expect(await tool.execute({})).toMatchObject({ ok: false, error_category: 'missing_search' });
    const down = await tool.execute({ query: 'x' }) as Record<string, any>;
    expect(down).toMatchObject({ ok: false, error_category: 'unavailable' });
    expect(down.message).toMatch(/Do not describe DIBBS as empty/);
    expect(down.status.note).toBe(DIBBS_STATUS_NOTE);
    expect(JSON.stringify(down)).not.toMatch(DATE_RX);
    const f = fake([{ data: null, error: { message: 'timeout' } }, { data: null }]);
    expect(await makeDibbsTool({ db: () => f.db }).execute({ query: 'x' })).toMatchObject({ ok: false, error_category: 'unavailable' });
  });

  it('a non-https row link is dropped rather than passed to the customer', async () => {
    const f = fake([{ data: [{ ...ROW, url: 'javascript:alert(1)' }] }, { data: null }]);
    const r = await makeDibbsTool({ db: () => f.db, today: () => '2026-11-10' }).execute({ query: 'bracket' }) as Record<string, any>;
    expect(r.rfqs[0].dibbs_url).toBeNull();
  });
});
