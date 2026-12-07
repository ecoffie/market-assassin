/**
 * Incumbent retention test (T4), step 1: contracts whose period of performance ended in a past window, and the
 * candidate follow-on awards for each. Public USAspending API, no key. Writes out/parents.json and
 * out/candidates.json for hand adjudication (step 2 writes labels.json).
 *
 *   npx tsx scripts/incumbent-eval/build-cases.mts [--n 60] [--seed incumbent-v1] [--from 2024-01-01] [--to 2025-03-31] [--out-dir out/x] [--allow-recent] [--sign-from 2017] [--sign-to 2023] [--per-agency 8]
 *
 * Parents: COMPETED definitive contracts (type D) with a named recipient, for services (PSC starts with a letter; construction Y/Z and R&D A left
 * out because they are usually one-time work), $2M-$200M, signed 2017-2023, current end date inside the window.
 * The window closes at least 20 months before the run so a follow-on has had time to be awarded; --allow-recent
 * overrides that (post-cutoff builds, where the follow-on may not exist yet and such parents are labelled PENDING/EXCLUDED).
 * --out-dir writes somewhere other than out/ (relative to this folder).
 *
 * Candidates are found two ways, because a follow-on is not linked to its predecessor in USAspending:
 *   - same buyer: same sub-agency and PSC, signed from 12 months before to 9 months after the parent ended;
 *   - same incumbent: the incumbent's own later awards at the same sub-agency (the way Mindy's follow-on finder
 *     works today, which by construction can only find follow-ons the incumbent won).
 * Nothing here decides the outcome. Title matching is known to produce confident wrong matches
 * (src/lib/recompete/find-followon.ts), so every case is read and labelled by hand.
 */
import { join } from 'node:path';
import { seededRandom } from '../../src/lib/evals/gao-protest/cases';
import { arg, flag, OUT_DIR, writeJson } from './common.mjs';

const API = 'https://api.usaspending.gov/api/v2';
const n = Number(arg('n') ?? 60);
const seed = arg('seed') ?? 'incumbent-v1';
const from = arg('from') ?? '2024-01-01';
const to = arg('to') ?? '2025-03-31';
const perAgency = Number(arg('per-agency') ?? 8);
if (!flag('allow-recent') && Date.parse(to) > Date.now() - 20 * 30.4375 * 864e5) {
  throw new Error(`--to ${to} is less than 20 months ago, so follow-ons may not exist yet; pass --allow-recent to build anyway`);
}

async function call(path: string, body?: unknown): Promise<any> {
  for (let i = 0; ; i++) {
    const res = await fetch(`${API}${path}`, body ? { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) } : undefined);
    if (res.ok) return res.json();
    if (res.status === 404) return null;
    if (i >= 3 || res.status === 400) throw new Error(`${path}: HTTP ${res.status} ${(await res.text()).slice(0, 200)}`);
    await new Promise((r) => setTimeout(r, 2000 * 2 ** i));
  }
}

const FIELDS = ['Award ID', 'Recipient Name', 'Recipient UEI', 'Awarding Agency', 'Awarding Sub Agency', 'PSC', 'NAICS', 'Start Date', 'End Date', 'Award Amount', 'Description', 'Contract Award Type', 'generated_internal_id'];
const addMonths = (iso: string, m: number) => { const d = new Date(iso + 'T00:00:00Z'); d.setUTCMonth(d.getUTCMonth() + m); return d.toISOString().slice(0, 10); };
// Services only, minus work that does not recur (ship availabilities J9xx, ship charters V1xx) - pilot lesson.
const services = (psc: string | undefined) => !!psc && /^[B-XZ]/.test(psc) && !/^[YZ]/.test(psc) && !/^(J9|V1)/.test(psc);
// USAID closed in 2025, so its 2024-25 contracts have no follow-on to find (16 of 60 pilot cases).
const ENDED_AGENCIES = new Set(['Agency for International Development']);

// 1. Parent candidates, one search per signing quarter.
const candidates = new Map<string, any>();
for (let y = Number(arg('sign-from') ?? 2017); y <= Number(arg('sign-to') ?? 2023); y++) {
  for (const [a, b] of [['01-01', '03-31'], ['04-01', '06-30'], ['07-01', '09-30'], ['10-01', '12-31']]) {
    for (let page = 1; page <= 3; page++) {
      const r = await call('/search/spending_by_award/', {
        filters: { award_type_codes: ['D'], time_period: [{ start_date: `${y}-${a}`, end_date: `${y}-${b}`, date_type: 'date_signed' }], award_amounts: [{ lower_bound: 2_000_000, upper_bound: 200_000_000 }] },
        fields: FIELDS, limit: 100, page, sort: 'Award Amount', order: 'desc',
      });
      for (const x of r.results ?? []) {
        const end = x['End Date'];
        if (end && end >= from && end <= to && services(x.PSC?.code) && !ENDED_AGENCIES.has(x['Awarding Agency'])) candidates.set(x.generated_internal_id, x);
      }
      if (!r.page_metadata?.hasNext) break;
    }
    process.stdout.write('.');
  }
}
console.log(`\n${candidates.size} service contracts ending ${from} to ${to}`);

// 2. Seeded sample, capped per sub-agency so one buyer does not dominate.
const rand = seededRandom(seed);
const shuffled = [...candidates.values()].map((c) => [rand(), c] as const).sort((a, b) => a[0] - b[0]).map(([, c]) => c);
const count = new Map<string, number>();
const picked: any[] = [];
for (const c of shuffled) {
  if (picked.length >= n * 3) break;
  const k = count.get(c['Awarding Sub Agency']) ?? 0;
  if (k >= perAgency) continue;
  count.set(c['Awarding Sub Agency'], k + 1);
  picked.push(c);
}

// 3. Parent detail + candidate follow-ons.
const row = (x: any) => ({
  id: x.generated_internal_id, piid: x['Award ID'], recipient: x['Recipient Name'], uei: x['Recipient UEI'] ?? null,
  sub_agency: x['Awarding Sub Agency'], psc: x.PSC?.code ?? null, naics: x.NAICS?.code ?? null, start: x['Start Date'], end: x['End Date'],
  amount: x['Award Amount'], type: x['Contract Award Type'] ?? null, description: String(x.Description ?? '').slice(0, 240),
});
const parents: any[] = [];
const cands: Record<string, any[]> = {};
const skipped = { not_competed: 0, placeholder_recipient: 0 };
for (const p of picked) {
  if (parents.length >= n) break;
  const a = await call(`/awards/${encodeURIComponent(p.generated_internal_id)}/`);
  if (!a?.piid) continue;
  const ctr = a.latest_transaction_contract_data ?? {};
  // Only work other firms could bid on: a sole-source award has no incumbent at risk in the usual sense.
  if (!/COMPET/i.test(ctr.extent_competed_description ?? '') || /NOT COMPETED|NOT AVAILABLE/i.test(ctr.extent_competed_description ?? '')) { skipped.not_competed++; continue; }
  if (/CONSOLIDATED REPORTING|MISCELLANEOUS FOREIGN|REDACTED|PRIVACY/i.test(a.recipient?.recipient_name ?? '')) { skipped.placeholder_recipient++; continue; }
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
  parents.push(parent);
  const win = [{ start_date: addMonths(parent.end, -12), end_date: addMonths(parent.end, 9), date_type: 'date_signed' }];
  const agencies = [{ type: 'awarding', tier: 'subtier', name: parent.sub_agency }];
  const seen = new Map<string, any>();
  const buyer = await call('/search/spending_by_award/', {
    filters: { award_type_codes: ['A', 'B', 'C', 'D'], time_period: win, agencies, psc_codes: [parent.psc] },
    fields: FIELDS, limit: 100, page: 1, sort: 'Award Amount', order: 'desc',
  });
  for (const x of buyer?.results ?? []) if (x['Award ID'] !== parent.piid) seen.set(x.generated_internal_id, { ...row(x), found_by: 'buyer' });
  if (parent.uei) {
    const inc = await call('/search/spending_by_award/', {
      filters: { award_type_codes: ['A', 'B', 'C', 'D'], time_period: win, agencies, recipient_search_text: [parent.uei] },
      fields: FIELDS, limit: 50, page: 1, sort: 'Award Amount', order: 'desc',
    });
    for (const x of inc?.results ?? []) {
      if (x['Award ID'] === parent.piid) continue;
      const prev = seen.get(x.generated_internal_id);
      seen.set(x.generated_internal_id, { ...row(x), found_by: prev ? 'both' : 'incumbent' });
    }
  }
  cands[parent.id] = [...seen.values()];
  process.stdout.write('+');
}

writeJson(join(OUT_DIR, 'parents.json'), { meta: { source: 'USAspending API v2', frozen_at: new Date().toISOString(), seed, window: { from, to }, pool: candidates.size, per_agency_cap: perAgency, skipped }, parents });
writeJson(join(OUT_DIR, 'candidates.json'), cands);
console.log(`\n${parents.length} parents, ${Object.values(cands).reduce((s, c) => s + c.length, 0)} candidate follow-ons`);
