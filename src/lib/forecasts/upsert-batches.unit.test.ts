/**
 * Regression: the daily sync once concatenated DHS + DOE + Treasury rows and upserted them in 500-row slices.
 * supabase-js sends the UNION of keys per request and PostgREST writes NULL for a key a row lacks, so a mixed
 * slice wiped psc_code on DHS/DOE rows and program_office / pop_city / poc_* / solicitation_date /
 * anticipated_award_date / incumbent_contract_number / performance_end_date on Treasury rows.
 */
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  FORECAST_UPSERT_BATCH_SIZE,
  forecastUpsertGroups,
  upsertForecastRows,
  type ForecastUpsertClient,
} from './upsert-batches';
import { fetchTreasuryForecastRows } from './treasury-forecast';

const fx = (f: string) => JSON.parse(readFileSync(join(__dirname, '__fixtures__', 'treasury', f), 'utf8'));
const DATA = fx('getData.trimmed.json');

const dhsRow = (i: number) => ({
  source_agency: 'DHS', external_id: `DHS-${i}`, title: 't', program_office: 'PO', pop_city: 'C',
  poc_name: 'n', poc_email: 'e', poc_phone: 'p', solicitation_date: '2026-01-01', anticipated_award_date: null,
  map_lat: null, map_lng: null, map_loc_source: null,
});
const doeRow = (i: number) => ({
  ...dhsRow(i), source_agency: 'DOE', external_id: `DOE-${i}`,
  incumbent_contract_number: 'X', performance_end_date: '2025-01-01',
});

async function treasuryRows(): Promise<Record<string, unknown>[]> {
  const impl = async (_u: string, init: { body: string }) => {
    const method = JSON.parse(init.body).method as string;
    return { ok: true, status: 200, json: async () => (method === 'getData' ? DATA : { returnValue: [] }) };
  };
  const rows = await fetchTreasuryForecastRows(impl as never, () => new Date('2025-06-01T00:00:00Z'));
  return rows.map((r) => ({ ...r, map_lat: null, map_lng: null, map_loc_source: null }));
}

function recordingClient() {
  const calls: Array<Record<string, unknown>[]> = [];
  const client: ForecastUpsertClient = {
    from: () => ({
      upsert: async (rows) => { calls.push(rows); return { error: null }; },
    }),
  };
  return { client, calls };
}

const keyUnion = (rows: Record<string, unknown>[]) => new Set(rows.flatMap((r) => Object.keys(r)));
const isUniform = (rows: Record<string, unknown>[]) => {
  const u = keyUnion(rows);
  return rows.every((r) => Object.keys(r).length === u.size);
};

describe('fixture sanity: the sources really differ in columns', () => {
  it('Treasury writes psc_code and omits columns that DHS/DOE write', async () => {
    const [t] = await treasuryRows();
    expect(t).toHaveProperty('psc_code');
    expect(dhsRow(1)).not.toHaveProperty('psc_code');
    for (const col of ['program_office', 'pop_city', 'poc_name', 'solicitation_date', 'anticipated_award_date']) {
      expect(t).not.toHaveProperty(col);
      expect(dhsRow(1)).toHaveProperty(col);
    }
    expect(t).not.toHaveProperty('incumbent_contract_number');
  });
});

describe('the old combined-array batching (what shipped in 134f47da7)', () => {
  it('produced a mixed batch whose key union null-fills columns on rows that lack them', async () => {
    const all = [...[1, 2, 3].map(dhsRow), ...[1, 2].map(doeRow), ...(await treasuryRows())];
    const oldFirstBatch = all.slice(0, FORECAST_UPSERT_BATCH_SIZE);
    expect(new Set(oldFirstBatch.map((r) => r.source_agency))).toEqual(new Set(['DHS', 'DOE', 'Treasury']));
    expect(isUniform(oldFirstBatch)).toBe(false);
  });
});

describe('upsertForecastRows', () => {
  it('never mixes sources, and every upsert call carries one identical key set', async () => {
    const all = [...[1, 2, 3].map(dhsRow), ...[1, 2].map(doeRow), ...(await treasuryRows())];
    const { client, calls } = recordingClient();
    const n = await upsertForecastRows(client, all);
    expect(n).toBe(all.length);
    expect(calls.flat()).toHaveLength(all.length);
    for (const call of calls) {
      expect(new Set(call.map((r) => r.source_agency)).size).toBe(1);
      expect(isUniform(call)).toBe(true);
    }
    expect(new Set(calls.map((c) => String(c[0].source_agency)))).toEqual(new Set(['DHS', 'DOE', 'Treasury']));
  });

  it('keeps Treasury psc_code off DHS/DOE requests and DHS/DOE-only columns off Treasury requests', async () => {
    const all = [...[1, 2].map(dhsRow), ...[1].map(doeRow), ...(await treasuryRows())];
    const { client, calls } = recordingClient();
    await upsertForecastRows(client, all);
    for (const call of calls) {
      const keys = keyUnion(call);
      if (call[0].source_agency === 'Treasury') {
        expect(keys.has('psc_code')).toBe(true);
        expect(keys.has('program_office')).toBe(false);
        expect(keys.has('pop_city')).toBe(false);
      } else {
        expect(keys.has('psc_code')).toBe(false);
      }
    }
  });

  it('slices each source into batches of at most 500 rows', async () => {
    const dhs = Array.from({ length: 1201 }, (_, i) => dhsRow(i));
    const { client, calls } = recordingClient();
    await upsertForecastRows(client, [...dhs, ...(await treasuryRows())]);
    expect(Math.max(...calls.map((c) => c.length))).toBeLessThanOrEqual(500);
    expect(calls.filter((c) => c[0].source_agency === 'DHS').map((c) => c.length)).toEqual([500, 500, 201]);
  });

  it('splits a single source whose rows disagree on keys instead of padding with nulls', () => {
    const a = dhsRow(1);
    const { poc_email: _drop, ...b } = dhsRow(2);
    const groups = forecastUpsertGroups([a, b, dhsRow(3)]);
    expect(groups).toHaveLength(2);
    for (const g of groups) expect(isUniform(g.rows)).toBe(true);
  });

  it('uses the composite conflict key and throws naming the source on an error', async () => {
    const opts: unknown[] = [];
    const client: ForecastUpsertClient = {
      from: () => ({ upsert: async (_r, o) => { opts.push(o); return { error: { message: 'boom' } }; } }),
    };
    await expect(upsertForecastRows(client, [dhsRow(1)])).rejects.toThrow(/upsert failed for DHS.*boom/);
    expect(opts[0]).toEqual({ onConflict: 'source_agency,external_id' });
  });
});

describe('sync-forecasts route', () => {
  const SRC = readFileSync(join(__dirname, '../../app/api/cron/sync-forecasts/route.ts'), 'utf8');
  it('writes only through upsertForecastRows, never a bare combined-array .upsert(', () => {
    expect(SRC).toContain('upsertForecastRows(supabase, writable)');
    expect(SRC).not.toMatch(/\.upsert\(/);
  });
  it('header names all three sources', () => {
    expect(SRC).not.toContain('WHY ONLY THESE TWO');
    expect(SRC).toContain('WHY ONLY THESE THREE');
  });
});
