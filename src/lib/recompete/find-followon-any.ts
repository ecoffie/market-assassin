/**
 * USAspending side of follow-on matching with any winner (see followon-match.ts for the rules and the measured
 * failures of find-followon.ts this replaces). Public API, no key.
 *
 * A failed lookup is reported as `failed`, never as "no follow-on": the caller must not read an outage as a loss or
 * as "not recompeted yet".
 */
import { matchFollowOn, familyMatch, parentYearlyValue, MIN_YEARLY_SHARE, type FollowOnCandidate, type FollowOnMatch, type FollowOnParentRecord } from './followon-match';
import { parseUsaspendingNaics, type CapturedFollowOn } from './find-followon';
import { geocodeCity } from '@/lib/geo/city-geocode';
import { reportedAmount } from '@/lib/usaspending/award-detail';
import { CAPTURED_FOLLOW_ON_SOURCE_V2 } from './unverified-follow-on';
import { partsReorderReason } from './parts-reorder';

const SEARCH = 'https://api.usaspending.gov/api/v2/search/spending_by_award/';
const COUNT = 'https://api.usaspending.gov/api/v2/search/spending_by_award_count/';
const RECIPIENT = 'https://api.usaspending.gov/api/v2/recipient/';
const SEARCH_LIMIT = 100;
const MAX_SEARCH_PAGES = 3;
/** Search requests (pages and counts) one lookup may spend. Three queries at three pages is 9; the rest is for oversized pools. */
export const MAX_SEARCH_REQUESTS = 24;

export interface FindAnyOptions {
  fetchImpl?: typeof fetch;
  signal?: AbortSignal;
  /** Replay harnesses compare matcher versions on one captured pool. Production uses the default. */
  matcher?: typeof matchFollowOn;
  maxSearchRequests?: number;
}
export type FindAnyResult = (FollowOnMatch & { status: 'ok' }) | { status: 'failed'; error: string };

const FIELDS = [
  'Award ID', 'Recipient Name', 'Recipient UEI', 'recipient_id', 'Start Date', 'End Date', 'Award Amount', 'Description',
  'Awarding Office', 'Awarding Sub Agency', 'Place of Performance State Code', 'NAICS', 'PSC', 'generated_internal_id',
];

function shiftMonths(ymd: string, months: number): string {
  const m = ymd.match(/^(\d{4})-(\d{2})-(\d{2})/);
  if (!m) return ymd;
  const d = new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3])));
  d.setUTCMonth(d.getUTCMonth() + months);
  return d.toISOString().slice(0, 10);
}
const s = (v: unknown) => (v == null ? '' : String(v)).trim();
const code = (v: unknown) => (v && typeof v === 'object' ? s((v as { code?: unknown }).code) : s(v).split(/\s/)[0]) || null;

type Row = Record<string, unknown> & { _recipient_id?: string };
const toCandidate = (r: Row): FollowOnCandidate & { recipient_id: string | null } => ({
  piid: s(r['Award ID']),
  recipient_name: s(r['Recipient Name']) || null,
  recipient_uei: s(r['Recipient UEI']) || null,
  recipient_id: s(r['recipient_id']) || null,
  start: s(r['Start Date']) || null,
  end: s(r['End Date']) || null,
  amount: reportedAmount(s(r['Award Amount'])),
  description: s(r['Description']) || null,
  awarding_office: s(r['Awarding Office']) || null,
  awarding_sub_agency: s(r['Awarding Sub Agency']) || null,
  place_state: s(r['Place of Performance State Code']) || null,
  naics_code: parseUsaspendingNaics(r['NAICS']).code,
  psc_code: code(r['PSC']),
  source_url: s(r['generated_internal_id']) ? `https://www.usaspending.gov/award/${s(r['generated_internal_id'])}` : null,
});

export async function findFollowOnAnyWinner(p: FollowOnParentRecord, opts: FindAnyOptions = {}): Promise<FindAnyResult> {
  const f = opts.fetchImpl ?? fetch;
  const signal = opts.signal ?? AbortSignal.timeout(8_000);
  // A one-time parts order has no follow-on (#3341: every v2 link in production was a DLA parts re-order). No search, no row.
  const reorder = partsReorderReason(p);
  if (reorder) return { status: 'ok', outcome: 'unknown', award: null, similarity: null, family: null, reasons: [reorder], runner_up: null };
  const end = p.period_of_performance_current_end;
  if (!end) return { status: 'ok', outcome: 'unknown', award: null, similarity: null, family: null, reasons: ['parent has no end date'], runner_up: null };
  const window = [{ start_date: shiftMonths(end, -9), end_date: shiftMonths(end, 18), date_type: 'new_awards_only' }];
  const base = { award_type_codes: ['A', 'B', 'C', 'D'], time_period: window };
  const office = p.awarding_sub_agency ? [{ type: 'awarding', tier: 'subtier', name: p.awarding_sub_agency }] : null;
  const queries: Array<Record<string, unknown>> = [];
  if (office && p.naics_code) queries.push({ ...base, agencies: office, naics_codes: [p.naics_code] });
  if (office && p.psc_code) queries.push({ ...base, agencies: office, psc_codes: [p.psc_code] });
  const family = [p.incumbent_uei, p.incumbent_parent_uei].filter((x): x is string => !!x && !!x.trim());
  if (family.length) queries.push({ ...base, recipient_search_text: [...new Set(family)] });
  if (!queries.length) return { status: 'ok', outcome: 'unknown', award: null, similarity: null, family: null, reasons: ['parent has no sub-agency, NAICS, PSC or UEI to search on'], runner_up: null };

  const pool: Array<FollowOnCandidate & { recipient_id: string | null }> = [];
  const maxRequests = opts.maxSearchRequests ?? MAX_SEARCH_REQUESTS;
  let requests = 0;
  const post = (url: string, body: unknown) => {
    requests++;
    signal.throwIfAborted();
    return f(url, { signal, method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  };
  const pageOf = async (filters: Record<string, unknown>, page: number) => {
    const res = await post(SEARCH, { filters, fields: FIELDS, sort: 'Award Amount', order: 'desc', limit: SEARCH_LIMIT, page });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const j = (await res.json().catch(() => null)) as { results?: Row[]; page_metadata?: { hasNext?: boolean } } | null;
    if (!j || !Array.isArray(j.results)) throw new Error('unreadable response');
    return { rows: j.results, hasNext: j.page_metadata?.hasNext ?? (j.results.length < SEARCH_LIMIT ? false : null) };
  };
  const incomplete = { status: 'failed' as const, error: 'USAspending search: incomplete candidate pool' };

  // #3160: a pool too big to read whole is narrowed, step by step, and read whole at the first step that fits. Each step
  // only drops awards the matcher could not pick (too small) or that leave the parent's work or place, and each is
  // recorded in the answer's reasons. A pool still too big after the last step stays incomplete, never partly ranked.
  const yearly = parentYearlyValue(p);
  const floor = yearly !== null ? Math.ceil(MIN_YEARLY_SHARE * yearly) : null;
  const state = (p.place_of_performance_state ?? '').trim().toUpperCase();
  const narrowSteps = (filters: Record<string, unknown>): Array<{ filters: Record<string, unknown>; note: string }> => {
    const steps: Array<{ filters: Record<string, unknown>; note: string }> = [];
    const parts: string[] = [];
    let f = filters;
    // Each step keeps the earlier ones, so its note lists everything the search was narrowed by.
    const add = (next: Record<string, unknown>, part: string) => { f = next; parts.push(part); steps.push({ filters: f, note: parts.join(' + ') }); };
    if (floor !== null) add({ ...f, award_amounts: [{ lower_bound: floor }] }, `awards of $${floor.toLocaleString('en-US')} or more`);
    if (f.recipient_search_text && office && !f.agencies) add({ ...f, agencies: office }, 'the incumbent\'s awards at this sub-agency');
    if ((f.naics_codes || f.psc_codes) && p.naics_code && p.psc_code && !(f.naics_codes && f.psc_codes)) {
      add({ ...f, naics_codes: [p.naics_code], psc_codes: [p.psc_code] }, 'the same NAICS and PSC');
    }
    if (/^[A-Z]{2}$/.test(state)) add({ ...f, place_of_performance_locations: [{ country: 'USA', state }] }, `place of performance ${state}`);
    return steps;
  };
  const narrowed: string[] = [];
  const sizeOf = async (filters: Record<string, unknown>): Promise<number | null> => {
    const cr = await post(COUNT, { filters });
    if (!cr.ok) throw new Error(`HTTP ${cr.status}`);
    const total = ((await cr.json().catch(() => null)) as { results?: { contracts?: unknown } } | null)?.results?.contracts;
    return typeof total === 'number' && Number.isFinite(total) ? total : null;
  };
  /** Every row of a pool whose exact size is known; null when the pages do not add up to the count. */
  const readWhole = async (filters: Record<string, unknown>, total: number, have: Row[] = []): Promise<Row[] | null> => {
    const rows = [...have];
    const lastPage = Math.ceil(total / SEARCH_LIMIT);
    const fromPage = Math.floor(have.length / SEARCH_LIMIT) + 1;
    const pages = Array.from({ length: Math.max(0, lastPage - fromPage + 1) }, (_, i) => fromPage + i);
    for (const r of await Promise.all(pages.map((page) => pageOf(filters, page)))) rows.push(...r.rows);
    // The count and the pages are separate reads; a pool that does not add up to the count was not read whole.
    return new Set(rows.map((r, i) => s(r['generated_internal_id']) || `row-${i}`)).size < total ? null : rows;
  };

  for (const filters of queries) {
    let rows: Row[] = [];
    try {
      let more: boolean | null = false;
      for (let page = 1; page <= MAX_SEARCH_PAGES; page++) {
        const r = await pageOf(filters, page);
        rows.push(...r.rows);
        more = r.hasNext;
        if (more === false) break;
        if (more !== true || r.rows.length === 0) return incomplete;
      }
      if (more) {
        // Still more after the cheap pages. Ask for the exact size, then read the rest at once, or narrow the search
        // until one step fits the budget: a pool we could not finish is never ranked (a partial pool reads a missing
        // follow-on as a loss).
        const total = await sizeOf(filters);
        if (total === null) return incomplete;
        if (requests + (Math.ceil(total / SEARCH_LIMIT) - MAX_SEARCH_PAGES) <= maxRequests) {
          const whole = await readWhole(filters, total, rows);
          if (!whole) return incomplete;
          rows = whole;
        } else {
          let done = false;
          for (const step of narrowSteps(filters)) {
            if (requests + 1 > maxRequests) break;
            const n = await sizeOf(step.filters);
            if (n === null) return incomplete;
            if (requests + Math.ceil(n / SEARCH_LIMIT) > maxRequests) continue;
            const whole = await readWhole(step.filters, n);
            if (!whole) return incomplete;
            rows = whole;
            narrowed.push(step.note);
            done = true;
            break;
          }
          if (!done) return incomplete;
        }
      }
    } catch (err) {
      return { status: 'failed', error: `USAspending search: ${(err as Error).message}` };
    }
    const seen = new Set<string>();
    pool.push(...rows.filter((r) => { const id = s(r['generated_internal_id']); return !id || (!seen.has(id) && !!seen.add(id)); }).map(toCandidate));
  }

  const matched = (opts.matcher ?? matchFollowOn)(p, pool);
  // A narrowed pool shows presence, not absence: the incumbent's follow-on may sit outside the narrowing (a smaller
  // first obligation, a changed code, another state). It can confirm a KEPT; it cannot prove a LOSS, which needs the
  // whole pool. On the 109 labels, every loss called from a narrowed pool was wrong (3 of 3).
  const finish = (r: FollowOnMatch & { status: 'ok' }): FindAnyResult => (narrowed.length && r.outcome === 'lost'
    ? { ...r, outcome: 'unknown', reasons: [...r.reasons, `narrowed search cannot show the incumbent lost (best other award: ${r.award?.piid ?? '-'})`] }
    : r);
  const m = narrowed.length ? { ...matched, reasons: [...matched.reasons, `search narrowed to fit: ${[...new Set(narrowed)].join('; ')}`] } : matched;
  // A loss on name and UEI alone may still be the incumbent's parent company: check the winner's parent UEI once.
  if (m.outcome === 'lost' && m.award) {
    const rid = pool.find((c) => c.piid === m.award!.piid)?.recipient_id;
    if (rid) {
      try {
        signal.throwIfAborted();
        const r = await f(`${RECIPIENT}${encodeURIComponent(rid)}/`, { signal });
        if (r.ok) {
          const j = (await r.json()) as { parent_uei?: string | null };
          const withParent = { ...m.award, recipient_parent_uei: j.parent_uei ?? null };
          const fam = familyMatch(p, withParent);
          if (fam) return finish({ status: 'ok', ...m, award: withParent, outcome: 'kept', family: fam, reasons: [...m.reasons, 'winner shares the incumbent\'s parent company'] });
          return finish({ status: 'ok', ...m, award: withParent });
        }
      } catch { /* parent lookup is a refinement; the match stands */ }
      return finish({ status: 'ok', ...m, reasons: [...m.reasons, 'winner parent company not checked (lookup failed)'] });
    }
  }
  return finish({ status: 'ok', ...m });
}

/**
 * The follow-on as a recompete row, for the sync's upsert. The row's incumbent is the WINNER of the follow-on (on a
 * loss that is another company: that is the point), stamped with the predecessor it continues. Only for a confident
 * match: `unknown` and `failed` write nothing.
 */
export function followOnRow(
  p: FollowOnParentRecord & { awarding_agency?: string | null },
  m: FollowOnMatch,
  nowIso: string,
): CapturedFollowOn | null {
  if (m.outcome === 'unknown' || !m.award) return null;
  const a = m.award;
  const id = a.source_url?.match(/\/award\/([^/?#]+)/)?.[1] ?? a.piid;
  const geo = a.place_state ? geocodeCity(null, a.place_state, seedFromPiid(a.piid)) : null;
  return {
    contract_id: id,
    award_id: a.piid,
    piid: a.piid,
    incumbent_name: a.recipient_name || 'Unknown',
    incumbent_uei: a.recipient_uei,
    awarding_agency: p.awarding_agency || 'Unknown',
    awarding_sub_agency: p.awarding_sub_agency,
    awarding_office: a.awarding_office,
    funding_agency: null,
    naics_code: a.naics_code || p.naics_code,
    naics_description: null,
    psc_code: a.psc_code,
    description: a.description,
    total_obligation: a.amount,
    potential_total_value: a.amount,
    period_of_performance_start: a.start,
    period_of_performance_current_end: a.end,
    place_of_performance_state: a.place_state,
    place_of_performance_city: null,
    contract_type: null,
    // Its own source (step 1, Eric 2026-12-11): measured and verified apart from the legacy cohort; unverified until then.
    data_source: CAPTURED_FOLLOW_ON_SOURCE_V2,
    source_url: a.source_url ?? '',
    last_synced_at: nowIso,
    predecessor_piid: p.piid,
    followon_captured_at: nowIso,
    map_lat: geo ? geo.lat : null,
    map_lng: geo ? geo.lng : null,
    map_loc_source: geo ? 'state_approx' : null,
  };
}

function seedFromPiid(piid: string): number {
  let h = 0;
  for (let i = 0; i < piid.length; i++) h = (h * 31 + piid.charCodeAt(i)) & 0x7fffffff;
  return h;
}
