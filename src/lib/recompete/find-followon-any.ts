/**
 * USAspending side of follow-on matching with any winner (see followon-match.ts for the rules and the measured
 * failures of find-followon.ts this replaces). Public API, no key.
 *
 * A failed lookup is reported as `failed`, never as "no follow-on": the caller must not read an outage as a loss or
 * as "not recompeted yet".
 */
import { matchFollowOn, familyMatch, type FollowOnCandidate, type FollowOnMatch, type FollowOnParentRecord } from './followon-match';
import { parseUsaspendingNaics, type CapturedFollowOn } from './find-followon';
import { geocodeCity } from '@/lib/geo/city-geocode';
import { reportedAmount } from '@/lib/usaspending/award-detail';

const SEARCH = 'https://api.usaspending.gov/api/v2/search/spending_by_award/';
const RECIPIENT = 'https://api.usaspending.gov/api/v2/recipient/';
const SEARCH_LIMIT = 100;
const MAX_SEARCH_PAGES = 3;

export interface FindAnyOptions {
  fetchImpl?: typeof fetch;
  signal?: AbortSignal;
  /** Replay harnesses compare matcher versions on one captured pool. Production uses the default. */
  matcher?: typeof matchFollowOn;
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
  for (const filters of queries) {
    for (let page = 1; page <= MAX_SEARCH_PAGES; page++) {
      let res: Response;
      try {
        signal.throwIfAborted();
        res = await f(SEARCH, { signal, method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ filters, fields: FIELDS, sort: 'Award Amount', order: 'desc', limit: SEARCH_LIMIT, page }) });
      } catch (err) {
        return { status: 'failed', error: `USAspending search: ${(err as Error).message}` };
      }
      if (!res.ok) return { status: 'failed', error: `USAspending search: HTTP ${res.status}` };
      const j = (await res.json().catch(() => null)) as { results?: Row[]; page_metadata?: { hasNext?: boolean } } | null;
      if (!j || !Array.isArray(j.results)) return { status: 'failed', error: 'USAspending search: unreadable response' };
      pool.push(...j.results.map(toCandidate));
      if (j.page_metadata?.hasNext === false || (j.page_metadata?.hasNext == null && j.results.length < SEARCH_LIMIT)) break;
      if (page === MAX_SEARCH_PAGES || j.page_metadata?.hasNext !== true || j.results.length === 0) {
        return { status: 'failed', error: 'USAspending search: incomplete candidate pool' };
      }
    }
  }

  const m = (opts.matcher ?? matchFollowOn)(p, pool);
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
          if (fam) return { status: 'ok', ...m, award: withParent, outcome: 'kept', family: fam, reasons: [...m.reasons, 'winner shares the incumbent\'s parent company'] };
          return { status: 'ok', ...m, award: withParent };
        }
      } catch { /* parent lookup is a refinement; the match stands */ }
      return { status: 'ok', ...m, reasons: [...m.reasons, 'winner parent company not checked (lookup failed)'] };
    }
  }
  return { status: 'ok', ...m };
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
    data_source: 'usaspending_followon',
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
