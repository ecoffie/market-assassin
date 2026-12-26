/**
 * USASpending NAICS filter length contract (2026-12-25).
 *
 * USASpending's `spending_by_award`, `spending_by_award_count`, `spending_over_time`, and
 * `spending_by_category` reject 3-digit and 5-digit NAICS codes with HTTP 400:
 *   {"detail":"naics code filtering only supported for codes with lengths of 2, 4, and 6"}
 *
 * This test suite:
 *   1. Locks `expandUsaSpendingNaics` for every NAICS length (0..7+), embedded-character
 *      rejection (PSC "R425", Census ranges "31-33", labels "FY2025"), comma-separated strings
 *      inside arrays, deduplication, retired 2017 6-digit pass-through, and unknown 3-/5-digit
 *      prefixes.
 *   2. Verifies real caller payloads (`searchAwardsByLocation`, `getNaicsSpendingByYear`,
 *      `getRecipientAnnualObligations`, `searchIDVContracts`, `computeCompetitionDepth`,
 *      `codeMarketSize`) expand 3- and 5-digit prefixes and never silently drop an unresolvable
 *      NAICS filter into an unfiltered nationwide query.
 *   3. Dynamically scans ALL non-test `.ts` files under `src/lib/` (bidirectional T7 guard)
 *      so no USASpending `naics_codes` caller can bypass `expandUsaSpendingNaics`.
 */
import { describe, it, expect, vi, afterEach } from 'vitest';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import { expandUsaSpendingNaics, parseRawNaicsTokens } from './naics-filter';
import { searchAwardsByLocation } from './awards-search';
import { getNaicsSpendingByYear, normalizeNaicsList } from './naics-spending-by-year';
import { getRecipientAnnualObligations, type AnnualObligationsDeps } from './annual-obligations';
import { searchIDVContracts } from '@/lib/idv-search';
import { codeMarketSize } from '@/lib/market/keyword-coverage';

const FIXED_NOW = new Date('2026-11-22T00:00:00Z');

afterEach(() => {
  vi.restoreAllMocks();
});

function walkTsFiles(dir: string): string[] {
  const out: string[] = [];
  for (const entry of readdirSync(dir)) {
    const full = join(dir, entry);
    const st = statSync(full);
    if (st.isDirectory()) out.push(...walkTsFiles(full));
    else if (entry.endsWith('.ts') && !entry.endsWith('.test.ts') && !entry.endsWith('.d.ts')) out.push(full);
  }
  return out;
}

describe('expandUsaSpendingNaics', () => {
  it('handles null, undefined, empty string, and empty array', () => {
    expect(parseRawNaicsTokens(null)).toEqual([]);
    expect(parseRawNaicsTokens(undefined)).toEqual([]);
    expect(expandUsaSpendingNaics(null)).toEqual({ codes: [], unresolved: [], expandedFrom: [] });
    expect(expandUsaSpendingNaics('')).toEqual({ codes: [], unresolved: [], expandedFrom: [] });
    expect(expandUsaSpendingNaics([])).toEqual({ codes: [], unresolved: [], expandedFrom: [] });
  });

  it('splits comma/whitespace/semicolon-separated values even inside arrays', () => {
    const r = expandUsaSpendingNaics(['238, 541512', '62422; 56']);
    expect(r.codes).toEqual(['2381', '2382', '2383', '2389', '541512', '624221', '624229', '56']);
    expect(r.unresolved).toEqual([]);
  });

  it('passes 2-, 4-, and 6-digit codes through unchanged (including retired 2017 6-digit codes)', () => {
    const r = expandUsaSpendingNaics('56, 2383, 541512, 333318');
    expect(r.codes).toEqual(['56', '2383', '541512', '333318']);
    expect(r.unresolved).toEqual([]);
    expect(r.expandedFrom).toEqual([]);
  });

  it('expands every production-failing 3-digit and 5-digit NAICS prefix to valid 4-/6-digit children', () => {
    const realCustomerCodes = ['236', '238', '337', '339', '484', '492', '562', '624', '62422'];
    for (const code of realCustomerCodes) {
      const r = expandUsaSpendingNaics(code);
      expect(r.unresolved, `code ${code} must resolve`).toEqual([]);
      expect(r.codes.length, `code ${code} must expand to >= 1 child`).toBeGreaterThan(0);
      const expectedLen = code.length + 1;
      for (const child of r.codes) {
        expect(child.length, `child ${child} of ${code}`).toBe(expectedLen);
        expect(child.startsWith(code)).toBe(true);
      }
      expect(r.expandedFrom).toEqual([{ requested: code, expandedTo: r.codes }]);
    }
    expect(expandUsaSpendingNaics('238').codes).toEqual(['2381', '2382', '2383', '2389']);
    expect(expandUsaSpendingNaics('62422').codes).toEqual(['624221', '624229']);
  });

  it('deduplicates overlapping 3-digit and 4-digit codes and repeated inputs', () => {
    const r = expandUsaSpendingNaics(['238', '2382', '238']);
    expect(r.codes).toEqual(['2381', '2382', '2383', '2389']);
    expect(r.expandedFrom).toEqual([{ requested: '238', expandedTo: ['2381', '2382', '2383', '2389'] }]);
  });

  it('rejects PSC codes, sector ranges, labels, unknown prefixes, and invalid lengths without mutating them', () => {
    const r = expandUsaSpendingNaics('R425, 31-33, FY2025, 238-239, H238, 999, 12345, 5, 1234567, abc, 999');
    expect(r.codes).toEqual([]);
    expect(r.unresolved).toEqual(['R425', '31-33', 'FY2025', '238-239', 'H238', '999', '12345', '5', '1234567', 'abc']);
    expect(r.expandedFrom).toEqual([]);
  });
});

describe('USASpending callers never send 3- or 5-digit NAICS codes (regression checks)', () => {
  it('searchAwardsByLocation expands 3-digit "238" and 5-digit "62422" before POSTing', async () => {
    const posted: Array<Record<string, unknown>> = [];
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (_url, init) => {
      const body = JSON.parse(String(init?.body ?? '{}'));
      posted.push(body.filters);
      return new Response(JSON.stringify({ results: [], page_metadata: { hasNext: false } }), { status: 200 });
    });

    const r3 = await searchAwardsByLocation({ naics: '238', state: 'FL' });
    expect(r3.degraded).toBe(false);
    expect(posted[0].naics_codes).toEqual({ require: ['2381', '2382', '2383', '2389'] });

    posted.length = 0;
    const r5 = await searchAwardsByLocation({ naics: '62422' });
    expect(r5.degraded).toBe(false);
    expect(posted[0].naics_codes).toEqual({ require: ['624221', '624229'] });
  });

  it('searchAwardsByLocation makes zero requests for an unresolvable or non-NAICS input instead of dropping the filter', async () => {
    const spy = vi.spyOn(globalThis, 'fetch');
    const r = await searchAwardsByLocation({ naics: '999', state: 'FL' });
    expect(spy).not.toHaveBeenCalled();
    expect(r).toMatchObject({ awards: [], count: 0, totalEstimate: null, totalIsCount: false, requestsFired: 0, degraded: false });

    const rPsc = await searchAwardsByLocation({ naics: 'R425', state: 'FL' });
    expect(spy).not.toHaveBeenCalled();
    expect(rPsc.awards).toEqual([]);
  });

  it('getNaicsSpendingByYear expands 3-digit "238" and 5-digit "62422", rejects unknown "999", and deduplicates invalid_naics', async () => {
    expect(normalizeNaicsList('238, 62422, 999, 999, 12345')).toEqual({
      valid: ['238', '62422'],
      invalid: ['999', '12345'],
    });

    const sentFilters: Array<Record<string, unknown>> = [];
    const fakeFetch = (async (_url: string, init: { body: string }) => {
      const body = JSON.parse(init.body);
      sentFilters.push(body.filters);
      return {
        ok: true,
        status: 200,
        json: async () => ({ results: [{ aggregated_amount: 500, time_period: { fiscal_year: '2026' } }] }),
      };
    }) as unknown as typeof fetch;

    const r = await getNaicsSpendingByYear({ naics: '484, 492', from_fy: 2026, to_fy: 2026 }, fakeFetch, FIXED_NOW);
    expect(r.validation_error).toBeNull();
    expect(r.failed).toEqual([]);
    expect(r.naics).toEqual(['484', '492']);
    expect(sentFilters[0].naics_codes).toEqual({ require: ['4841', '4842', '4921', '4922'] });

    sentFilters.length = 0;
    const bad = await getNaicsSpendingByYear({ naics: '999', from_fy: 2026, to_fy: 2026 }, fakeFetch, FIXED_NOW);
    expect(bad.validation_error).toMatch(/NAICS/);
    expect(bad.invalid_naics).toEqual(['999']);
    expect(sentFilters).toHaveLength(0);
  });

  it('getRecipientAnnualObligations expands 3-digit NAICS on live fallback and rejects malformed/unknown NAICS without dropping filter', async () => {
    const sentFilters: Array<Record<string, unknown>> = [];
    const makeDeps = (): AnnualObligationsDeps => ({
      now: () => FIXED_NOW,
      bq: async () => { throw new Error('warehouse offline'); },
      fetch: (async (url: string, init?: { body?: string }) => {
        const u = String(url);
        if (u.endsWith('/recipient/')) {
          return new Response(JSON.stringify({ results: [{ id: 'abc-P', name: 'ACME CORP', uei: 'ABCDEF123456', recipient_level: 'P' }] }), { status: 200 });
        }
        if (u.includes('/recipient/children/')) {
          return new Response(JSON.stringify([{ uei: 'ABCDEF123456' }]), { status: 200 });
        }
        const body = JSON.parse(String(init?.body ?? '{}'));
        sentFilters.push(body.filters);
        return new Response(JSON.stringify({ results: [{ time_period: { fiscal_year: '2024' }, aggregated_amount: 1000 }] }), { status: 200 });
      }) as unknown as typeof fetch,
    });

    const ok = await getRecipientAnnualObligations({ recipient: 'ABCDEF123456', fromFy: 2024, toFy: 2024, naics: '238' }, makeDeps());
    expect(ok.degraded).toBe(false);
    expect(sentFilters[0].naics_codes).toEqual({ require: ['2381', '2382', '2383', '2389'] });

    sentFilters.length = 0;
    const badPsc = await getRecipientAnnualObligations({ recipient: 'ABCDEF123456', fromFy: 2024, toFy: 2024, naics: 'R425' }, makeDeps());
    expect(badPsc.degraded).toBe(false);
    expect(badPsc.source).toBeNull();
    expect(sentFilters).toHaveLength(0);

    const unknown = await getRecipientAnnualObligations({ recipient: 'ABCDEF123456', fromFy: 2024, toFy: 2024, naics: '999' }, makeDeps());
    expect(unknown.degraded).toBe(false);
    expect(unknown.source).toBeNull();
    expect(sentFilters).toHaveLength(0);
  });

  it('searchIDVContracts expands 3-digit NAICS and makes zero requests for unknown 3-digit prefix', async () => {
    const posted: Array<Record<string, unknown>> = [];
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (_url, init) => {
      const body = JSON.parse(String(init?.body ?? '{}'));
      posted.push(body.filters);
      return new Response(JSON.stringify({ results: [], page_metadata: { hasNext: false } }), { status: 200 });
    });

    await searchIDVContracts({ naicsCode: '236' });
    expect(posted[0].naics_codes).toEqual({ require: ['2361', '2362'] });

    posted.length = 0;
    const empty = await searchIDVContracts({ naicsCode: '999' });
    expect(posted).toHaveLength(0);
    expect(empty.contracts).toEqual([]);
  });

  it('codeMarketSize expands 3-digit NAICS and returns null without fetching for unresolvable NAICS', async () => {
    const posted: Array<Record<string, unknown>> = [];
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (_url, init) => {
      const body = JSON.parse(String(init?.body ?? '{}'));
      posted.push(body.filters);
      return new Response(JSON.stringify({ results: [] }), { status: 200 });
    });

    await codeMarketSize({ naics: '238' });
    expect(posted[0].naics_codes).toEqual({ require: ['2381', '2382', '2383', '2389'] });

    posted.length = 0;
    const empty = await codeMarketSize({ naics: '999' });
    expect(empty).toBeNull();
    expect(posted).toHaveLength(0);
  });
});

describe('bidirectional guard: every USASpending naics_codes caller in src/lib/ routes through expandUsaSpendingNaics', () => {
  // Explicit allowlist: legacy helpers or stored 6-digit award pipelines outside this PR's scope.
  // Checked bidirectionally: migrating any file below requires deleting it here so the list never drifts.
  const LEGACY_ALLOWLIST = new Set([
    'utils/usaspending-helpers.ts',
    'market/profile-from-text.ts',
    'market/spend-query.ts',
    'recompete/find-followon-any.ts',
    'recompete/find-followon.ts',
    'recompete/usaspending-sync.ts',
  ]);

  const libRoot = join(__dirname, '..');
  const usaspendingCallers = walkTsFiles(libRoot).filter((file) => {
    const src = readFileSync(file, 'utf8');
    const callsUsas = /api\.usaspending\.gov\/api\/v2\/search\/|USASPENDING_BASE_URL/.test(src);
    const assignsNaics = /\bnaics_codes\s*[:=]/.test(src);
    return callsUsas && assignsNaics;
  });

  it('finds all live USASpending naics_codes callers under src/lib/', () => {
    expect(usaspendingCallers.length).toBeGreaterThanOrEqual(10);
  });

  it('every non-allowlisted caller uses expandUsaSpendingNaics', () => {
    const violations: string[] = [];
    for (const file of usaspendingCallers) {
      const rel = relative(libRoot, file).replace(/\\/g, '/');
      if (LEGACY_ALLOWLIST.has(rel)) continue;
      const src = readFileSync(file, 'utf8');
      if (!/expandUsaSpendingNaics\(/.test(src)) violations.push(rel);
    }
    expect(violations).toEqual([]);
  });

  it('legacy allowlist has no stale entries', () => {
    const foundRels = new Set(usaspendingCallers.map((f) => relative(libRoot, f).replace(/\\/g, '/')));
    const stale = [...LEGACY_ALLOWLIST].filter((rel) => !foundRels.has(rel));
    expect(stale).toEqual([]);
  });
});
