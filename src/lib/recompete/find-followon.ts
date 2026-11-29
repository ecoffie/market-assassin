/**
 * Follow-on capture (Eric 2026-07-27, the NRWA case).
 *
 * The recompete sync only ingests contracts expiring within ~18 months, so a freshly-awarded LONG
 * follow-on (a 5-yr award ending years out) never enters the table — while its expired predecessor
 * lingered (now pruned). Result: when a tracked contract recompetes, the winner vanishes from view.
 *
 * This finds that follow-on the ONLY safe way: anchored on the recipient's exact **UEI**. A prior
 * hand-analysis proved that phrase/title matching returns confident GARBAGE — "technical assistance"
 * matched NRWA to Radiance Technologies' missile-defense SETA and to a Navy contractor "Group W".
 * UEI is an exact identity, so `recipient_uei = X AND naics = Y AND a LATER award` cannot drift to an
 * unrelated company. Verified live: from 12SAD121C0001 (NRWA, UEI FHNNYNLC22N3, NAICS 541611, expired
 * 2026-04-30) this returns exactly 12RADA26C0001 (NRWA, 2026-05-01→2030-12-31, $14.58M) — the real
 * follow-on, nothing else.
 *
 * STRICT, no-guess contract (skip → null rather than ingest a wrong row):
 *   - no UEI on the parent            → null (can't anchor safely)
 *   - zero later awards to that UEI+NAICS → null (honest: not recompeted yet, or a different vehicle)
 *   - the ONLY match is the parent's own PIID → null (that's the same award, not a follow-on)
 * A follow-on's PoP end must also be AFTER the parent's (a genuine successor, not an older award).
 */
import type { SyncedContract } from './usaspending-sync';
import { geocodeCity } from '@/lib/geo/city-geocode';

const API_URL = 'https://api.usaspending.gov/api/v2/search/spending_by_award/';

export interface FollowOnParent {
  piid: string;
  incumbent_uei: string | null;
  naics_code: string | null;
  awarding_agency: string | null;
  period_of_performance_current_end: string | null; // the parent's expiry (the "after" anchor)
}

export interface FindFollowOnOptions {
  fetchImpl?: typeof fetch;
  nowIso?: string; // injectable for tests; defaults to new Date().toISOString()
}

type AwardRow = Record<string, unknown>;
const str = (v: unknown): string => (v == null ? '' : String(v)).trim();

/**
 * USASpending's spending_by_award `NAICS` field is an OBJECT ({ code, description }), not a string.
 * `String(obj)` stored the literal "[object Object]" as a follow-on row's naics_code; the staleness
 * queue then handed that "NAICS" to the sync, and USASpending rejected it on every attempt
 * ("Invalid value in 'filters|naics_codes'"). Accept the object, a "541611" string, or a
 * "541611 - Description" string; anything else yields null so the caller falls back to the parent's
 * code, never a made-up one.
 */
export function parseUsaspendingNaics(v: unknown): { code: string | null; description: string | null } {
  if (v && typeof v === 'object') {
    const o = v as { code?: unknown; description?: unknown };
    const code = typeof o.code === 'string' || typeof o.code === 'number' ? String(o.code).trim() : '';
    const description = typeof o.description === 'string' ? o.description.trim() : '';
    return { code: /^\d{2,6}$/.test(code) ? code : null, description: description || null };
  }
  if (typeof v === 'string' || typeof v === 'number') {
    const m = String(v).trim().match(/^(\d{2,6})\s*(?:-\s*(.*))?$/);
    if (m) return { code: m[1], description: m[2]?.trim() || null };
  }
  return { code: null, description: null };
}

/**
 * A dollar amount, or NULL when USASpending sent nothing parseable. Unknown is never zero (CLAUDE.md rule 5):
 * the old num() turned a missing or garbled amount into 0, which then read as "a $0 contract".
 */
const amountOrNull = (v: unknown): number | null => {
  if (v == null || (typeof v === 'string' && v.trim() === '')) return null;
  const n = typeof v === 'number' ? v : Number.parseFloat(String(v));
  return Number.isFinite(n) ? n : null;
};

/**
 * Look up the already-awarded follow-on for an expired recompete contract. Returns a
 * SyncedContract ready to upsert (stamped with predecessor provenance), or null when there is no
 * safe, unambiguous match. NEVER throws — a lookup failure returns null (the caller just skips).
 */
export type CapturedFollowOn = SyncedContract & {
  predecessor_piid: string;
  followon_captured_at: string;
  map_lat: number | null;
  map_lng: number | null;
  map_loc_source: string | null;
};

export async function findFollowOnAward(
  parent: FollowOnParent,
  opts: FindFollowOnOptions = {},
): Promise<CapturedFollowOn | null> {
  const fetchImpl = opts.fetchImpl ?? fetch;
  const uei = str(parent.incumbent_uei);
  const naics = str(parent.naics_code);
  const parentEnd = str(parent.period_of_performance_current_end);
  // UEI + NAICS are the anchor; without a UEI we refuse to guess (that's the garbage path).
  if (!uei || !naics) return null;

  // New awards to this exact recipient in this NAICS, starting on/after the parent's expiry window.
  // Bound the window from ~6 months BEFORE the parent's end (agencies often award the follow-on
  // shortly before expiry, with a small gap or overlap) through ~5 years out.
  const startWindow = shiftMonths(parentEnd || (opts.nowIso ?? new Date().toISOString()).slice(0, 10), -6);
  const endWindow = shiftMonths((opts.nowIso ?? new Date().toISOString()).slice(0, 10), 60);

  const body = {
    filters: {
      award_type_codes: ['A', 'B', 'C', 'D'],
      recipient_search_text: [uei], // UEI — exact identity, the anti-garbage anchor
      naics_codes: [naics],
      time_period: [{ start_date: startWindow, end_date: endWindow, date_type: 'new_awards_only' }],
    },
    fields: [
      'Award ID', 'Recipient Name', 'recipient_id', 'Start Date', 'End Date', 'Award Amount',
      'Awarding Agency', 'Awarding Sub Agency', 'NAICS', 'generated_internal_id', 'Contract Award Type',
      // Place of performance → geocode the pin (city is usually null on a parent award, so this
      // resolves to a state-centroid = honest 'state' precision, matching the sync's convention).
      'Place of Performance State Code', 'Place of Performance City Name',
    ],
    sort: 'Start Date',
    order: 'desc',
    limit: 25,
    page: 1,
  };

  let rows: AwardRow[];
  try {
    const res = await fetchImpl(API_URL, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
    if (!res.ok) return null;
    const j = (await res.json()) as { results?: AwardRow[] };
    rows = Array.isArray(j.results) ? j.results : [];
  } catch {
    return null; // fetch/JSON failure → skip, never throw into the cron
  }

  // Keep only genuine SUCCESSORS: a different PIID than the parent AND an end date after the parent's.
  const candidates = rows.filter((r) => {
    const piid = str(r['Award ID']);
    const end = str(r['End Date']);
    if (!piid || piid === parent.piid) return false;             // same award ≠ a follow-on
    if (parentEnd && end && end <= parentEnd) return false;       // must extend beyond the parent
    return true;
  });
  if (candidates.length === 0) return null;

  // Prefer the one with the LATEST start date (the freshest successor). Ties are rare; take the first.
  candidates.sort((a, b) => str(b['Start Date']).localeCompare(str(a['Start Date'])));
  const w = candidates[0];

  const piid = str(w['Award ID']);
  const nowIso = opts.nowIso ?? new Date().toISOString();
  const amount = amountOrNull(w['Award Amount']);
  const followNaics = parseUsaspendingNaics(w['NAICS']);

  // Geocode the pin from place-of-performance, using THE canonical resolver + the sync's convention:
  // a city (rare on a parent award) → precision 'city'; state only → an honest state-centroid stamped
  // map_loc_source='state_approx' (exactly what the recompete-map route treats as state precision).
  // No recognized state → NO coordinate (map_lat/map_lng stay null; the row still shows in list/drawer
  // and can be geocoded later by the backfill — never fabricate a pin).
  const popState = str(w['Place of Performance State Code']) || null;
  const popCity = str(w['Place of Performance City Name']) || null;
  const geo = popState ? geocodeCity(popCity, popState, seedFromPiid(piid)) : null;

  return {
    contract_id: str(w['generated_internal_id']) || piid,
    award_id: piid,
    piid,
    incumbent_name: str(w['Recipient Name']) || 'Unknown',
    incumbent_uei: uei,
    awarding_agency: str(w['Awarding Agency']) || str(parent.awarding_agency) || 'Unknown',
    awarding_sub_agency: str(w['Awarding Sub Agency']) || null,
    awarding_office: null,
    funding_agency: null,
    // The code and description travel together: on fallback to the parent's code, the follow-on's own
    // description would describe a different code, so it is dropped rather than mismatched.
    naics_code: followNaics.code || naics,
    naics_description: followNaics.code ? followNaics.description : null,
    psc_code: null,
    description: null,
    total_obligation: amount,
    potential_total_value: amount,
    period_of_performance_start: str(w['Start Date']) || null,
    period_of_performance_current_end: str(w['End Date']) || null,
    place_of_performance_state: popState,
    place_of_performance_city: popCity,
    contract_type: str(w['Contract Award Type']) || null,
    data_source: 'usaspending_followon',
    source_url: str(w['generated_internal_id'])
      ? `https://www.usaspending.gov/award/${str(w['generated_internal_id'])}`
      : '',
    last_synced_at: nowIso,
    predecessor_piid: parent.piid,
    followon_captured_at: nowIso,
    // Pin coordinates (null when the state is unrecognized — honest, never fabricated).
    map_lat: geo ? geo.lat : null,
    map_lng: geo ? geo.lng : null,
    map_loc_source: geo ? (geo.precision === 'city' ? 'task_order_city' : 'state_approx') : null,
  };
}

/** Stable integer seed from a PIID so two rows at one state-centroid jitter apart (deterministic). */
function seedFromPiid(piid: string): number {
  let h = 0;
  for (let i = 0; i < piid.length; i++) h = (h * 31 + piid.charCodeAt(i)) & 0x7fffffff;
  return h;
}

/** Shift a YYYY-MM-DD date by N months (N may be negative). Pure, no Date-now dependency. */
function shiftMonths(ymd: string, months: number): string {
  const m = ymd.match(/^(\d{4})-(\d{2})-(\d{2})/);
  if (!m) return ymd;
  const d = new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3])));
  d.setUTCMonth(d.getUTCMonth() + months);
  return d.toISOString().slice(0, 10);
}
