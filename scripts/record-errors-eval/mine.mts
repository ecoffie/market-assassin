/**
 * Record-error test, step 1: pull real contract records from the public USAspending API and flag candidates.
 *
 *   npx tsx scripts/record-errors-eval/mine.mts [--per-month 200] [--detail 1500] [--seed record-errors-v1] [--fy 2024-2025] [--out records.json]
 *
 * Held-out sample (2026-12-06): --fy 2026 --seed record-errors-heldout-v1 --detail 150 --out heldout-records.json draws
 * contracts signed in FY2026 (after the rules were written), chosen at random, not by the rules.
 *
 * Takes contracts (types A-D, $250K+) signed each month of FY2024-FY2025, a seeded sample of their detail records,
 * and runs rules.ts over each. Writes out/records.json (every record looked at, with its flags). Labels are NOT
 * made here: each flagged record is checked by hand and written to labels.json with the evidence.
 */
import { join } from 'node:path';
import { seededRandom } from '../../src/lib/evals/gao-protest/cases';
import { flagsFor, type RecordView } from '../../src/lib/evals/record-errors/rules';
import { arg, OUT_DIR, writeJson } from './common.mjs';

const API = 'https://api.usaspending.gov/api/v2';
const perMonth = Number(arg('per-month') ?? 200);
const detailN = Number(arg('detail') ?? 1500);
const seed = arg('seed') ?? 'record-errors-v1';
const [fyFrom, fyTo] = (arg('fy') ?? '2024-2025').split('-').map(Number).concat([NaN]).map((v, i, a) => (Number.isNaN(v) ? a[0] : v)) as [number, number];
const outFile = arg('out') ?? 'records.json';
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function call(path: string, body?: unknown): Promise<any> {
  for (let i = 0; ; i++) {
    const res = await fetch(`${API}${path}`, body ? { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) } : {});
    if (res.ok) return res.json();
    if (res.status === 404) return null;
    if (i >= 3 || res.status === 400) throw new Error(`${path}: HTTP ${res.status} ${(await res.text()).slice(0, 200)}`);
    await sleep(2000 * 2 ** i);
  }
}

const ids = new Set<string>();
for (let y = fyFrom - 1; y <= fyTo; y++) for (let m = 1; m <= 12; m++) {
  if ((y === fyFrom - 1 && m < 10) || (y === fyTo && m > 9)) continue;
  const s = `${y}-${String(m).padStart(2, '0')}-01`;
  const e = new Date(Date.UTC(y, m, 0)).toISOString().slice(0, 10);
  for (let page = 1; page <= Math.ceil(perMonth / 100); page++) {
    const r = await call('/search/spending_by_award/', {
      filters: { award_type_codes: ['A', 'B', 'C', 'D'], time_period: [{ start_date: s, end_date: e, date_type: 'date_signed' }], award_amounts: [{ lower_bound: 250_000 }] },
      fields: ['Award ID', 'Award Amount', 'generated_internal_id'], limit: 100, page, sort: 'Award Amount', order: 'asc',
    });
    for (const x of r.results ?? []) ids.add(x.generated_internal_id);
    if (!r.page_metadata?.hasNext) break;
  }
  process.stdout.write('.');
}
console.log(`\n${ids.size} award ids`);

const rand = seededRandom(seed);
const sample = [...ids].map((id) => [rand(), id] as const).sort((a, b) => a[0] - b[0]).slice(0, detailN).map(([, id]) => id);
const num = (v: unknown) => (v == null || v === '' ? null : Number.isFinite(Number(v)) ? Number(v) : null);
const day = (v: unknown) => (typeof v === 'string' && v ? v.slice(0, 10) : null);

function view(a: any): RecordView {
  const ctr = a.latest_transaction_contract_data ?? {};
  const pop = a.place_of_performance ?? {};
  return {
    id: a.generated_unique_award_id, piid: a.piid, description: String(a.description ?? ''),
    agency: a.awarding_agency?.toptier_agency?.name ?? '', sub_agency: a.awarding_agency?.subtier_agency?.name ?? '', office: a.awarding_agency?.office_agency_name ?? null,
    recipient: a.recipient?.recipient_name ?? '', recipient_uei: a.recipient?.recipient_uei ?? null, parent_recipient: a.recipient?.parent_recipient_name ?? null,
    recipient_business_categories: a.recipient?.business_categories ?? [],
    naics: a.naics_hierarchy?.base_code?.code ?? ctr.naics ?? null, naics_description: a.naics_hierarchy?.base_code?.description ?? ctr.naics_description ?? null,
    psc: a.psc_hierarchy?.base_code?.code ?? ctr.product_or_service_code ?? null, psc_description: a.psc_hierarchy?.base_code?.description ?? ctr.product_or_service_description ?? null,
    obligated: num(a.total_obligation), base_and_exercised_options: num(a.base_exercised_options), base_and_all_options: num(a.base_and_all_options),
    start_date: day(a.period_of_performance?.start_date), current_end_date: day(a.period_of_performance?.end_date), final_end_date: day(a.period_of_performance?.potential_end_date),
    extent_competed: ctr.extent_competed_description ?? null, number_of_offers: num(ctr.number_of_offers_received), set_aside: ctr.type_set_aside_description ?? null,
    pop_country: pop.country_name ?? null, pop_state: pop.state_code ?? null, pop_city: pop.city_name ?? null,
    recipient_country: a.recipient?.location?.country_name ?? null, recipient_state: a.recipient?.location?.state_code ?? null,
    parent_vehicle: a.parent_award?.piid ?? null,
  };
}

const records: Array<RecordView & { flags: ReturnType<typeof flagsFor> }> = [];
let next = 0;
await Promise.all(Array.from({ length: 6 }, async () => {
  while (next < sample.length) {
    const id = sample[next++];
    const a = await call(`/awards/${encodeURIComponent(id)}/`).catch(() => null);
    if (!a?.piid) continue;
    const v = view(a);
    records.push({ ...v, flags: flagsFor(v) });
    if (records.length % 100 === 0) process.stdout.write('+');
  }
}));
records.sort((a, b) => a.id.localeCompare(b.id));
const byRule: Record<string, number> = {};
for (const r of records) for (const f of r.flags) byRule[f.rule] = (byRule[f.rule] ?? 0) + 1;
writeJson(join(OUT_DIR, outFile), { meta: { source: 'USAspending API v2', pulled_at: new Date().toISOString(), seed, fy: `${fyFrom}-${fyTo}`, ids: ids.size, sampled: records.length, by_rule: byRule }, records });
console.log(`\n${records.length} records, ${records.filter((r) => r.flags.length).length} flagged`, byRule);
