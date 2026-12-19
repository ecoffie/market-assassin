/**
 * Treasury forecast refresh (Phase 1 of docs/PLAN-data-coverage-loop.md). Treasury sat 133 days stale because it was
 * loaded once by hand and never scheduled. The guest Apex endpoint answers a plain POST, so the daily sync can fetch it.
 * Fixture: a trimmed capture of the live payload (December 2026), point-of-contact fields removed.
 */
import { describe, it, expect, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  fetchTreasuryForecastRows, treasuryApexBody, TREASURY_APEX_URL, TREASURY_LOOKUP_METHODS,
} from './treasury-forecast';
import { resolveForecastAgencies, forecastAgencyOrExpr } from './agency-identity';

const fx = (f: string) => JSON.parse(readFileSync(join(__dirname, '__fixtures__', 'treasury', f), 'utf8'));
const DATA = fx('getData.trimmed.json');
const VENDORS = fx('vendors.trimmed.json');
const NOW = () => new Date('2025-06-01T20:00:00Z');

function fakeFetch(over: Partial<Record<string, unknown>> = {}) {
  const calls: Array<{ url: string; body: Record<string, unknown> }> = [];
  const impl = vi.fn(async (url: string, init: { body: string }) => {
    const body = JSON.parse(init.body);
    calls.push({ url, body });
    const key = body.method as string;
    if (key in over) {
      const v = over[key];
      if (v instanceof Error) throw v;
      if (typeof v === 'number') return { ok: false, status: v, json: async () => ({}) };
      return { ok: true, status: 200, json: async () => v };
    }
    if (key === 'getData') return { ok: true, status: 200, json: async () => DATA };
    if (key === 'getListForFilter_VendorName') return { ok: true, status: 200, json: async () => VENDORS };
    return { ok: true, status: 200, json: async () => ({ returnValue: [] }) };
  });
  return { impl, calls };
}

describe('fetchTreasuryForecastRows', () => {
  it('passes one shared abort deadline to every request, and a hung endpoint rejects instead of hanging', async () => {
    const f = fakeFetch();
    await fetchTreasuryForecastRows(f.impl as never, NOW);
    const signals = f.impl.mock.calls.map((c) => (c[1] as { signal?: AbortSignal }).signal);
    expect(signals.every((s) => s instanceof AbortSignal)).toBe(true);
    expect(new Set(signals).size).toBe(1);

    const hung = vi.fn((_u: string, init: { signal?: AbortSignal }) => new Promise<never>((_res, rej) => {
      init.signal?.addEventListener('abort', () => rej(new Error('aborted')));
    }));
    await expect(fetchTreasuryForecastRows(hung as never, NOW, 20)).rejects.toThrow('aborted');
  });

  it('makes exactly the 4 guest calls the live page makes (data + 3 lookups), to the guest endpoint', async () => {
    const f = fakeFetch();
    await fetchTreasuryForecastRows(f.impl as never, NOW);
    expect(f.calls.map((c) => c.body.method)).toEqual(['getData', ...TREASURY_LOOKUP_METHODS]);
    expect(new Set(f.calls.map((c) => c.url))).toEqual(new Set([TREASURY_APEX_URL]));
    expect(TREASURY_APEX_URL).toMatch(/asGuest=true/);
    expect(JSON.parse(treasuryApexBody('data')).params.bureauFilter).toEqual([]); // unfiltered: every bureau
  });

  it('maps every DISTINCT fixture forecast to one row with the existing TREAS- id scheme', async () => {
    const rows = await fetchTreasuryForecastRows(fakeFetch().impl as never, NOW);
    // 23 array entries in the fixture = 17 distinct forecasts (an item is listed in several arrays).
    expect(rows).toHaveLength(17);
    for (const r of rows) {
      expect(r.source_agency).toBe('Treasury');
      expect(String(r.external_id)).toMatch(/^TREAS-[A-Z0-9-]+$/);
      expect(r.last_synced_at).toBe('2025-06-01T20:00:00.000Z');
      expect(r.status).toBe('forecasted');
    }
    // Same scheme as the rows already in production (e.g. TREAS-A0RSJ000001GT5B2AA) → refresh updates, never duplicates.
    expect(new Set(rows.map((r) => r.external_id)).size).toBe(rows.length);
  });

  it('bureau names are the exact values the IRS and BEP child identities anchor on', async () => {
    const rows = await fetchTreasuryForecastRows(fakeFetch().impl as never, NOW);
    const bureaus = new Set(rows.map((r) => r.bureau));
    expect(bureaus).toEqual(new Set(['INTERNAL REVENUE SERVICE', 'BUREAU OF ENGRAVING AND PRINTING']));
    expect(forecastAgencyOrExpr(resolveForecastAgencies('IRS'))).toContain('"INTERNAL REVENUE SERVICE"');
    expect(forecastAgencyOrExpr(resolveForecastAgencies('BEP'))).toContain('"BUREAU OF ENGRAVING AND PRINTING"');
  });

  it('decodes NAICS / PSC from the record and incumbents from the vendor lookup — never an opaque Salesforce id', async () => {
    const rows = await fetchTreasuryForecastRows(fakeFetch().impl as never, NOW);
    const sfid = /^[a-zA-Z0-9]{15,18}$/;
    expect(rows.filter((r) => r.naics_code).length).toBeGreaterThan(0);
    for (const r of rows) {
      for (const f of ['naics_code', 'psc_code', 'incumbent_name']) if (r[f]) expect(String(r[f]), f).not.toMatch(sfid);
    }
    expect(rows.filter((r) => r.incumbent_name).length).toBeGreaterThan(0);
  });

  it('a vendor lookup with no entry leaves incumbent EMPTY (unknown), never the raw id', async () => {
    const rows = await fetchTreasuryForecastRows(fakeFetch({ getListForFilter_VendorName: { returnValue: [] } }).impl as never, NOW);
    expect(rows.every((r) => r.incumbent_name === null)).toBe(true);
  });

  it('writes no point-of-contact data', async () => {
    const rows = await fetchTreasuryForecastRows(fakeFetch().impl as never, NOW);
    for (const r of rows) expect(Object.keys(r).filter((k) => /poc|contact|email/i.test(k))).toEqual([]);
  });

  it.each([
    ['HTTP error', { getData: 503 }, /HTTP 503/],
    ['controller changed (no returnValue)', { getData: { error: 'Apex class not found' } }, /no returnValue/],
    ['empty data', { getData: { returnValue: [] } }, /parsed to 0 rows/],
    ['network failure', { getData: new Error('ECONNRESET') }, /ECONNRESET/],
    ['lookup failure', { getListForFilter_VendorName: 500 }, /HTTP 500/],
  ])('FAILS LOUD on %s — never returns an empty success', async (_n, over, msg) => {
    await expect(fetchTreasuryForecastRows(fakeFetch(over as never).impl as never, NOW)).rejects.toThrow(msg);
  });
});

describe('sync-forecasts schedules Treasury', () => {
  const SRC = readFileSync(join(process.cwd(), 'src/app/api/cron/sync-forecasts/route.ts'), 'utf8');
  it('Treasury is a source of the daily forecast sync, with a floor that catches a shape change', () => {
    expect(SRC).toMatch(/\{ name: 'Treasury', fetch: \(\) => fetchTreasuryForecastRows\(\) \}/);
    expect(SRC).toMatch(/Treasury: 50/);
  });
});
