/**
 * Recompete facts test, step 1: pick contracts coming up for recompete and record their USAspending facts as the
 * answer key. Public API, no key. Writes out/cases.json.
 *
 *   npx tsx scripts/recompete-eval/build-cases.mts [--n 60] [--seed recompete-v1] [--from 2027-01-01] [--to 2027-12-31]
 *
 * Candidates: definitive contracts (type D) worth $1M-$500M, signed FY2020-FY2025, whose current period of
 * performance ends inside the window. At most --per-agency cases per top-tier agency, so one department does
 * not dominate. The sample is seeded and recorded with the date it was frozen: re-running later gives a
 * different key, because records change.
 */
import { createHash } from 'node:crypto';
import { join } from 'node:path';
import { competedFrom, setAsideCategory, type RecompeteCase } from '../../src/lib/evals/recompete/facts';
import { seededRandom } from '../../src/lib/evals/gao-protest/cases';
import { arg, OUT_DIR, writeJson } from './common.mjs';

const API = 'https://api.usaspending.gov/api/v2';
const n = Number(arg('n') ?? 60);
const seed = arg('seed') ?? 'recompete-v1';
const from = arg('from') ?? '2027-01-01';
const to = arg('to') ?? '2027-12-31';
const perAgency = Number(arg('per-agency') ?? 10);

async function post(path: string, body: unknown): Promise<any> {
  for (let i = 0; ; i++) {
    const res = await fetch(`${API}${path}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
    if (res.ok) return res.json();
    if (i >= 3 || res.status === 400) throw new Error(`${path}: HTTP ${res.status} ${(await res.text()).slice(0, 200)}`);
    await new Promise((r) => setTimeout(r, 2000 * 2 ** i));
  }
}

async function get(path: string): Promise<any> {
  for (let i = 0; ; i++) {
    const res = await fetch(`${API}${path}`);
    if (res.ok) return res.json();
    if (res.status === 404) return null;
    if (i >= 3) throw new Error(`${path}: HTTP ${res.status}`);
    await new Promise((r) => setTimeout(r, 2000 * 2 ** i));
  }
}

// 1. Candidates: one search per signing quarter, sorted by end date so the window is reached quickly.
const quarters: Array<[string, string]> = [];
for (let y = 2019; y <= 2025; y++) for (const [a, b] of [['01-01', '03-31'], ['04-01', '06-30'], ['07-01', '09-30'], ['10-01', '12-31']]) quarters.push([`${y}-${a}`, `${y}-${b}`]);
const candidates = new Map<string, { id: string; agency: string; end: string }>();
for (const [s, e] of quarters) {
  for (let page = 1; page <= 3; page++) {
    const r = await post('/search/spending_by_award/', {
      filters: { award_type_codes: ['D'], time_period: [{ start_date: s, end_date: e, date_type: 'date_signed' }], award_amounts: [{ lower_bound: 1_000_000, upper_bound: 500_000_000 }] },
      fields: ['Award ID', 'Award Amount', 'Awarding Agency', 'End Date', 'generated_internal_id'],
      limit: 100, page, sort: 'Award Amount', order: 'desc',
    });
    for (const x of r.results ?? []) {
      const end = x['End Date'];
      if (end && end >= from && end <= to) candidates.set(x.generated_internal_id, { id: x.generated_internal_id, agency: x['Awarding Agency'], end });
    }
    if (!r.page_metadata?.hasNext) break;
  }
  process.stdout.write('.');
}
console.log(`\n${candidates.size} candidates ending ${from} to ${to}`);

// 2. Seeded, agency-capped sample.
const rand = seededRandom(seed);
const shuffled = [...candidates.values()].map((c) => [rand(), c] as const).sort((a, b) => a[0] - b[0]).map(([, c]) => c);
const perAgencyCount = new Map<string, number>();
const picked: typeof shuffled = [];
for (const c of shuffled) {
  if (picked.length >= Math.ceil(n * 1.3)) break;
  const k = perAgencyCount.get(c.agency) ?? 0;
  if (k >= perAgency) continue;
  perAgencyCount.set(c.agency, k + 1);
  picked.push(c);
}

// 3. The answer key: each award's detail record.
const cases: RecompeteCase[] = [];
for (const p of picked) {
  if (cases.length >= n) break;
  const a = await get(`/awards/${encodeURIComponent(p.id)}/`);
  if (!a?.recipient?.recipient_name || !a.piid) continue;
  const ctr = a.latest_transaction_contract_data ?? {};
  const potentialEnd = a.period_of_performance?.potential_end_date?.slice(0, 10) ?? null;
  const offers = ctr.number_of_offers_received != null && ctr.number_of_offers_received !== '' ? Number(ctr.number_of_offers_received) : null;
  cases.push({
    id: p.id,
    piid: a.piid,
    agency: a.awarding_agency?.toptier_agency?.name ?? p.agency,
    sub_agency: a.awarding_agency?.subtier_agency?.name ?? p.agency,
    office: a.awarding_agency?.office_agency_name ?? null,
    naics: a.naics_hierarchy?.base_code?.code ?? ctr.naics ?? null,
    naics_description: a.naics_hierarchy?.base_code?.description ?? null,
    description: String(a.description ?? '').slice(0, 300),
    truth: {
      incumbent: a.recipient.recipient_name,
      incumbent_uei: a.recipient.recipient_uei ?? null,
      current_end_date: a.period_of_performance?.end_date ?? null,
      final_end_date: potentialEnd,
      potential_value_usd: typeof a.base_and_all_options === 'number' && a.base_and_all_options > 0 ? a.base_and_all_options : null,
      competed: competedFrom(ctr.extent_competed_description),
      number_of_offers: Number.isFinite(offers) ? offers : null,
      set_aside: setAsideCategory(ctr.type_set_aside_description),
      parent_vehicle: a.parent_award?.piid ?? null,
    },
  });
  process.stdout.write('+');
}

const frozen_at = new Date().toISOString();
const keyHash = createHash('sha256').update(JSON.stringify(cases)).digest('hex');
writeJson(join(OUT_DIR, 'cases.json'), {
  meta: { source: 'USAspending API v2 (api.usaspending.gov)', frozen_at, seed, window: { from, to }, candidates: candidates.size, per_agency_cap: perAgency, key_sha256: keyHash },
  cases,
});
console.log(`\n${cases.length} cases written, frozen ${frozen_at}`);
