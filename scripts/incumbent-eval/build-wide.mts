/**
 * Incumbent retention test (T4), WIDE post-cutoff build: many more parents than build-cases.mts, prefiltered so a
 * person only reads parents that plausibly have a follow-on signed on or after the cutoff.
 *
 *   npx tsx scripts/incumbent-eval/build-wide.mts --out-dir out/postcutoff-wide --from 2026-01-01 --to 2027-03-31 \
 *     [--cutoff 2026-07-01] [--sign-from 2012] [--sign-to 2025] [--min 1000000] [--max 200000000] [--n 3000] \
 *     [--per-agency 40] [--concurrency 3] [--seed incumbent-postcutoff-wide-v1] [--exclude-labels labels-postcutoff.json]
 *
 * Stage 0  pool: every COMPETED definitive contract (type D; extent-competed A/D/E/F) signed in each month of the signing range in the amount band,
 *          paged to the end (cached per month), kept when the current end date is in [from, to], services only.
 * Stage A  cheap prefilter on a seeded, per-agency-capped sample: any award signed on/after the cutoff by the same
 *          sub-agency that is the incumbent's own (UEI) or looks like the same work (text overlap, same PSC+NAICS).
 * Stage B  for parents that pass: parent detail (competed only) + the same candidate sets as build-cases.mts
 *          (same buyer+PSC, and the incumbent's own, signed end-12mo..end+9mo). Output schema = build-cases.mts.
 * Nothing here decides an outcome; every parent is still read and labelled.
 * Public USAspending API only, no key. Responses are cached under <out-dir>/cache, so a re-run resumes.
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { seededRandom } from '../../src/lib/evals/gao-protest/cases';
import { arg, OUT_DIR, writeJson } from './common.mjs';

const API = 'https://api.usaspending.gov/api/v2';
const from = arg('from') ?? '2026-01-01';
const to = arg('to') ?? '2027-03-31';
const cutoff = arg('cutoff') ?? '2026-07-01';
const signFrom = Number(arg('sign-from') ?? 2012);
const signTo = Number(arg('sign-to') ?? 2025);
const minAmt = Number(arg('min') ?? 1_000_000);
const maxAmt = Number(arg('max') ?? 200_000_000);
const n = Number(arg('n') ?? 3000);
const perAgency = Number(arg('per-agency') ?? 40);
const concurrency = Number(arg('concurrency') ?? 3);
const seed = arg('seed') ?? 'incumbent-postcutoff-wide-v1';
const excludeFile = arg('exclude-labels');
const cacheDir = join(OUT_DIR, 'cache');
mkdirSync(cacheDir, { recursive: true });

async function raw(path: string, body?: unknown): Promise<any> {
  for (let i = 0; ; i++) {
    try {
      const res = await fetch(`${API}${path}`, body ? { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) } : undefined);
      if (res.ok) return res.json();
      if (res.status === 404) return null;
      if (i >= 4 || res.status === 400) throw new Error(`${path}: HTTP ${res.status} ${(await res.text()).slice(0, 200)}`);
    } catch (e) {
      if (i >= 4) throw e;
    }
    await new Promise((r) => setTimeout(r, 2000 * 2 ** i));
  }
}
async function cached(key: string, fn: () => Promise<any>): Promise<any> {
  const f = join(cacheDir, key.replace(/[^a-zA-Z0-9._-]+/g, '_') + '.json');
  if (existsSync(f)) return JSON.parse(readFileSync(f, 'utf8'));
  const v = await fn();
  writeFileSync(f, JSON.stringify(v));
  return v;
}
async function pool<T, R>(items: T[], k: number, fn: (t: T, i: number) => Promise<R>): Promise<R[]> {
  const out: R[] = new Array(items.length);
  let next = 0;
  await Promise.all(Array.from({ length: Math.min(k, items.length) }, async () => { while (next < items.length) { const i = next++; out[i] = await fn(items[i], i); } }));
  return out;
}

const FIELDS = ['Award ID', 'Recipient Name', 'Recipient UEI', 'Awarding Agency', 'Awarding Sub Agency', 'PSC', 'NAICS', 'Start Date', 'End Date', 'Award Amount', 'Description', 'Contract Award Type', 'generated_internal_id'];
const addMonths = (iso: string, m: number) => { const d = new Date(iso + 'T00:00:00Z'); d.setUTCMonth(d.getUTCMonth() + m); return d.toISOString().slice(0, 10); };
const services = (psc: string | undefined) => !!psc && /^[B-XZ]/.test(psc) && !/^[YZ]/.test(psc) && !/^(J9|V1)/.test(psc);
const ENDED_AGENCIES = new Set(['Agency for International Development']);
const today = new Date().toISOString().slice(0, 10);
const lastDay = (y: number, m: number) => new Date(Date.UTC(y, m, 0)).getUTCDate();

// ---- Stage 0: pool -------------------------------------------------------------------------------------------
const months: Array<[number, number]> = [];
for (let y = signFrom; y <= signTo; y++) for (let m = 1; m <= 12; m++) months.push([y, m]);
const poolMap = new Map<string, any>();
let done = 0;
await pool(months, concurrency, async ([y, m]) => {
  const key = `poolc-${y}-${m}-${minAmt}-${maxAmt}-${from}-${to}`;
  const hits = await cached(key, async () => {
    const keep: any[] = [];
    const mm = String(m).padStart(2, '0');
    for (let page = 1; page <= 80; page++) {
      const r = await raw('/search/spending_by_award/', {
        filters: { award_type_codes: ['D'], extent_competed_type_codes: ['A', 'D', 'E', 'F'], time_period: [{ start_date: `${y}-${mm}-01`, end_date: `${y}-${mm}-${lastDay(y, m)}`, date_type: 'date_signed' }], award_amounts: [{ lower_bound: minAmt, upper_bound: maxAmt }] },
        fields: FIELDS, limit: 100, page, sort: 'Award Amount', order: 'desc',
      });
      for (const x of r?.results ?? []) {
        const end = x['End Date'];
        if (end && end >= from && end <= to && services(x.PSC?.code) && !ENDED_AGENCIES.has(x['Awarding Agency'])) keep.push(x);
      }
      if (!r?.page_metadata?.hasNext) break;
    }
    return keep;
  });
  for (const x of hits) poolMap.set(x.generated_internal_id, x);
  if (++done % 12 === 0) process.stdout.write(`pool ${done}/${months.length} (${poolMap.size})\n`);
});
console.log(`pool: ${poolMap.size} service contracts ending ${from}..${to}`);

// Drop parents already labelled in an earlier build.
const already = new Set<string>(excludeFile ? Object.keys(JSON.parse(readFileSync(excludeFile, 'utf8')).labels) : []);
const rand = seededRandom(seed);
const shuffled = [...poolMap.values()].filter((x) => !already.has(x['Award ID'])).map((c) => [rand(), c] as const).sort((a, b) => a[0] - b[0]).map(([, c]) => c);
const perCount = new Map<string, number>();
const sample: any[] = [];
for (const c of shuffled) {
  if (sample.length >= n) break;
  const k = perCount.get(c['Awarding Sub Agency']) ?? 0;
  if (k >= perAgency) continue;
  perCount.set(c['Awarding Sub Agency'], k + 1);
  sample.push(c);
}
console.log(`sample: ${sample.length} parents (cap ${perAgency}/sub-agency; ${already.size} already labelled skipped)`);

// ---- Stage A: cheap prefilter -------------------------------------------------------------------------------
const STOP = new Set('THE AND FOR OF TO IN A AN ON AT BY WITH SERVICES SERVICE SUPPORT CONTRACT FY IGF OT CT CL PROVIDE PROVIDES TASK ORDER BASE YEAR OPTION PERIOD NEW AWARD THIS IS'.split(' '));
const toks = (s: string) => new Set(String(s).toUpperCase().replace(/[^A-Z0-9 ]/g, ' ').split(/\s+/).filter((w) => w.length > 2 && !STOP.has(w) && !/^\d+$/.test(w)));
const jac = (a: Set<string>, b: Set<string>) => { let i = 0; for (const x of a) if (b.has(x)) i++; return a.size + b.size ? i / (a.size + b.size - i) : 0; };
const row = (x: any) => ({
  id: x.generated_internal_id, piid: x['Award ID'], recipient: x['Recipient Name'], uei: x['Recipient UEI'] ?? null,
  sub_agency: x['Awarding Sub Agency'], psc: x.PSC?.code ?? null, naics: x.NAICS?.code ?? null, start: x['Start Date'], end: x['End Date'],
  amount: x['Award Amount'], type: x['Contract Award Type'] ?? null, description: String(x.Description ?? '').slice(0, 240),
});
const post = [{ start_date: cutoff, end_date: today, date_type: 'date_signed' }];
let aDone = 0;
const passed: any[] = [];
await pool(sample, concurrency, async (p) => {
  const agencies = [{ type: 'awarding', tier: 'subtier', name: p['Awarding Sub Agency'] }];
  const found = await cached(`A-${p.generated_internal_id}`, async () => {
    const all: any[] = [];
    const buyer = await raw('/search/spending_by_award/', { filters: { award_type_codes: ['A', 'B', 'C', 'D'], time_period: post, agencies, psc_codes: [p.PSC?.code] }, fields: FIELDS, limit: 100, page: 1, sort: 'Award Amount', order: 'desc' });
    all.push(...(buyer?.results ?? []));
    if (p['Recipient UEI']) {
      const inc = await raw('/search/spending_by_award/', { filters: { award_type_codes: ['A', 'B', 'C', 'D'], time_period: post, agencies, recipient_search_text: [p['Recipient UEI']] }, fields: FIELDS, limit: 50, page: 1, sort: 'Award Amount', order: 'desc' });
      all.push(...(inc?.results ?? []).map((x: any) => ({ ...x, __inc: true })));
    }
    return all;
  });
  const pt = toks(p.Description);
  const ok = found.some((c: any) => {
    if (c['Award ID'] === p['Award ID']) return false;
    const sim = jac(pt, toks(c.Description));
    const ratio = p['Award Amount'] > 0 && c['Award Amount'] > 0 ? Math.abs(Math.log10(c['Award Amount'] / p['Award Amount'])) : 2;
    return sim >= 0.2 || (c.__inc && sim >= 0.1) || (c.NAICS?.code === p.NAICS?.code && c.PSC?.code === p.PSC?.code && ratio < 0.5);
  });
  if (ok) passed.push(p);
  if (++aDone % 100 === 0) process.stdout.write(`A ${aDone}/${sample.length} passed ${passed.length}\n`);
});
console.log(`stage A: ${passed.length} of ${sample.length} parents have a plausible follow-on signed on/after ${cutoff}`);

// ---- Stage B: detail + candidates ---------------------------------------------------------------------------
const parents: any[] = [];
const cands: Record<string, any[]> = {};
const skipped = { not_competed: 0, placeholder_recipient: 0 };
await pool(passed, concurrency, async (p) => {
  const a = await cached(`D-${p.generated_internal_id}`, () => raw(`/awards/${encodeURIComponent(p.generated_internal_id)}/`));
  if (!a?.piid) return;
  const ctr = a.latest_transaction_contract_data ?? {};
  if (!/COMPET/i.test(ctr.extent_competed_description ?? '') || /NOT COMPETED|NOT AVAILABLE/i.test(ctr.extent_competed_description ?? '')) { skipped.not_competed++; return; }
  if (/CONSOLIDATED REPORTING|MISCELLANEOUS FOREIGN|REDACTED|PRIVACY|UNDISCLOSED/i.test(a.recipient?.recipient_name ?? '')) { skipped.placeholder_recipient++; return; }
  const parent = {
    ...row(p),
    office: a.awarding_agency?.office_agency_name ?? null,
    parent_uei: a.recipient?.parent_recipient_uei ?? null,
    parent_name: a.recipient?.parent_recipient_name ?? null,
    pop_state: a.place_of_performance?.state_code ?? null,
    potential_end: a.period_of_performance?.potential_end_date?.slice(0, 10) ?? null,
    base_and_all_options: a.base_and_all_options ?? null,
    extent_competed: ctr.extent_competed_description ?? null,
    offers: ctr.number_of_offers_received ?? null,
    set_aside: ctr.type_set_aside_description ?? null,
    full_description: String(a.description ?? '').slice(0, 600),
  };
  const win = [{ start_date: addMonths(parent.end, -12), end_date: addMonths(parent.end, 9) > today ? today : addMonths(parent.end, 9), date_type: 'date_signed' }];
  const agencies = [{ type: 'awarding', tier: 'subtier', name: parent.sub_agency }];
  const seen = await cached(`B-${p.generated_internal_id}`, async () => {
    const m = new Map<string, any>();
    const buyer = await raw('/search/spending_by_award/', { filters: { award_type_codes: ['A', 'B', 'C', 'D'], time_period: win, agencies, psc_codes: [parent.psc] }, fields: FIELDS, limit: 100, page: 1, sort: 'Award Amount', order: 'desc' });
    for (const x of buyer?.results ?? []) if (x['Award ID'] !== parent.piid) m.set(x.generated_internal_id, { ...row(x), found_by: 'buyer' });
    if (parent.uei) {
      const inc = await raw('/search/spending_by_award/', { filters: { award_type_codes: ['A', 'B', 'C', 'D'], time_period: win, agencies, recipient_search_text: [parent.uei] }, fields: FIELDS, limit: 50, page: 1, sort: 'Award Amount', order: 'desc' });
      for (const x of inc?.results ?? []) {
        if (x['Award ID'] === parent.piid) continue;
        const prev = m.get(x.generated_internal_id);
        m.set(x.generated_internal_id, { ...row(x), found_by: prev ? 'both' : 'incumbent' });
      }
    }
    return [...m.values()];
  });
  parents.push(parent);
  cands[parent.id] = seen;
});
parents.sort((a, b) => a.piid.localeCompare(b.piid));
writeJson(join(OUT_DIR, 'parents.json'), { meta: { source: 'USAspending API v2', frozen_at: new Date().toISOString(), seed, window: { from, to }, cutoff, signing_years: [signFrom, signTo], band: [minAmt, maxAmt], pool: poolMap.size, sampled: sample.length, stage_a_passed: passed.length, per_agency_cap: perAgency, skipped }, parents });
writeJson(join(OUT_DIR, 'candidates.json'), cands);
console.log(`${parents.length} parents, ${Object.values(cands).reduce((s, c) => s + c.length, 0)} candidate follow-ons`);
