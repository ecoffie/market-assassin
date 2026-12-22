/**
 * Where a tool result row's WORK is done: the shared answer to "is this row in the customer's place?".
 *
 * Why this exists (docs/agents/known-traps.md, T2 wrong population): code that matched rows to a place kept reading the
 * company's own address. Codex on #3544: a Florida-based company doing the work in Alabama was treated as a Florida lead
 * (search_past_contracts rows carry `recipientState` beside `popState`), and the work places of get_buying_offices rows
 * (`top_places[]`) were missed because the check read scalar `city` / `state` fields those rows do not have.
 *
 * Rules:
 *   - only place-of-performance fields count, never a recipient, vendor, incumbent, company or office address;
 *   - each tool's fields are listed by name from its producer (place-of-work.unit.test.ts proves each name still
 *     appears in that producer), so a renamed field fails a test instead of silently matching nothing;
 *   - `null` = this tool's rows carry no work place (or the tool is not mapped): unknown, never "not in the place".
 *     `[]` = the row's work place is not reported;
 *   - find_opportunities Open now `location_label` falls back to the office address when the notice has no place of
 *     performance, so it is not read there (`place_of_performance_state` is); Coming back / Coming soon labels are
 *     built from place of performance and are read.
 *
 * Pure: no I/O.
 */

import { US_STATE_NAMES, normalizeStateCode } from '@/lib/utils/us-states';

export interface WorkPlace {
  city: string | null;
  /** As reported: usually a two-letter code, sometimes a full state name (forecasts). */
  state: string | null;
  country?: string | null;
}

type Row = Record<string, unknown>;

const s = (v: unknown): string | null => (typeof v === 'string' && v.trim() !== '' ? v.trim() : null);
const obj = (v: unknown): Row | null => (v && typeof v === 'object' && !Array.isArray(v) ? (v as Row) : null);
const place = (city: unknown, state: unknown, country?: unknown): WorkPlace[] => {
  const p: WorkPlace = { city: s(city), state: s(state) };
  if (country !== undefined) p.country = s(country);
  return p.city || p.state || p.country ? [p] : [];
};

/**
 * locLabel(city, state) gives "City, ST", or the one part it has. "Killeen, TX" → city + state. A bare label is the
 * state when it equals the row's place_of_performance_state, otherwise the city (Neon on #3547: a city-only label
 * "TAMPA" is not a state).
 */
function fromLabel(label: unknown, rowState: string | null): WorkPlace[] {
  const t = s(label);
  if (!t) return place(null, rowState);
  // The label IS the row's state ("Florida, Georgia" from a multi-state pop_state): never split it into a city.
  if (rowState && t.toUpperCase() === rowState.toUpperCase()) return place(null, rowState);
  // "Tampa, Florida, Georgia" over a multi-state row state: the city, then that row state (adversarial pre-review).
  if (rowState && t.toUpperCase().endsWith(`, ${rowState.toUpperCase()}`)) return place(t.slice(0, t.length - rowState.length - 2), rowState);
  const m = t.match(/^(.*?),\s*([^,]+)$/);
  if (m) return place(m[1], m[2]);
  return place(t, rowState);
}

/** Per tool: the work-place fields of one top-level row, by the names its producer emits. */
const READERS: Record<string, (row: Row) => WorkPlace[]> = {
  // src/lib/usaspending/awards-search.ts mapAwardRow (recipientState is the company HQ).
  search_past_contracts: (r) => place(r.popCity, r.popState),
  // src/mcp/tools/idv-contracts.ts and src/lib/idv-search.ts (recipientState is the company HQ).
  search_idv_contracts: (r) => place(r.popCity, r.popState),
  // src/lib/recompete/query.ts columns (incumbent_* is the company).
  get_expiring_contracts: (r) => place(r.place_of_performance_city, r.place_of_performance_state),
  // src/lib/chat/tier1-tools.ts searchSam: location.office_state is the buying office, not the work.
  search_sam_opportunities: (r) => {
    const l = obj(r.location);
    return l ? place(l.pop_city, l.pop_state) : [];
  },
  // src/lib/forecasts/query.ts (pop_state only; often a full state name).
  get_agency_forecasts: (r) => place(null, r.pop_state),
  // src/mcp/tools/buying-offices.ts: an office's work places are top_places[] (location basis = place of performance).
  get_buying_offices: (r) =>
    (Array.isArray(r.top_places) ? (r.top_places as unknown[]) : []).flatMap((p) => {
      // An entry with no readable city or state is kept as an unknown place, so a known non-match beside it never
      // becomes a confirmed "elsewhere" (the places query groups nullable city/state; Codex on #3547).
      const o = obj(p);
      const known = o ? place(o.city, o.state) : [];
      return known.length ? known : [{ city: null, state: null }];
    }),
  // src/lib/usaspending/award-detail.ts AwardDetail (recipientCity / recipientState are the company).
  get_award_detail: (r) => {
    const a = obj(r.award) ?? r;
    return place(a.popCity, a.popState, a.popCountry);
  },
  // src/lib/opportunities/find-opportunities.ts horizon items.
  find_opportunities: (r) => {
    const st = s(r.place_of_performance_state);
    // Coming back and coming soon build location_label from place-of-performance city and state (recompete and
    // forecast rows); only Open now falls back to the office address.
    if (r.horizon === 'coming_back' || r.horizon === 'coming_soon') {
      return fromLabel(r.location_label, st);
    }
    return place(null, st);
  },
};

/** The tools whose rows have a work place this helper reads. */
export const PLACE_OF_WORK_TOOLS = Object.keys(READERS);

/**
 * Every place where this row's work is done, or `null` when the tool's rows carry no work place (unknown: do not
 * treat the row as outside the place, and never fall back to an address field).
 */
export function placeOfWork(tool: string, row: unknown): WorkPlace[] | null {
  const read = READERS[tool];
  const r = obj(row);
  if (!read || !r) return null;
  return read(r);
}

const STATE_CODE = /^[A-Z]{2}$/;
// US territories carry a state code too (PR, GU, VI, AS, MP); a row naming one as its country is not abroad (Neon on #3547).
const US = /^(?:US|USA|U\.S\.A?\.?|UNITED STATES(?: OF AMERICA)?|PUERTO RICO|GUAM|U\.?S\.? VIRGIN ISLANDS|VIRGIN ISLANDS(?: OF THE U\.?S\.?)?|AMERICAN SAMOA|NORTHERN MARIANA ISLANDS)$/i;

/**
 * True / false when the row's work place can be compared with what is asked; `null` (unknown) otherwise:
 *   - the tool is unmapped, or the row reports no work place;
 *   - the row reports only a coarser or different part than asked (asked a city, row has only a state; asked a state,
 *     row has only a city; a US award with no state or city). Neon on #3547: unknown is never "elsewhere".
 * A row whose work is in a known non-US country is `false` for a US state or city.
 * `states` are two-letter codes; full state names in the row ("Florida") match through `stateNames`, which defaults
 * to the US state names. `cities` match case-insensitively on the whole city name. With both, a city counts only
 * inside the asked states: a row in another state is `false` (JACKSONVILLE, NC for { states: [FL], cities: [Jacksonville] }).
 */
export function workIsIn(
  tool: string,
  row: unknown,
  want: { states?: string[]; cities?: string[]; stateNames?: Record<string, string> },
): boolean | null {
  const places = placeOfWork(tool, row);
  if (!places || places.length === 0) return null;
  const names = want.stateNames ?? US_STATE_NAMES;
  const states = new Set((want.states ?? []).map((x) => x.toUpperCase()));
  const cities = new Set((want.cities ?? []).map((x) => x.trim().toUpperCase()));
  let comparable = false;
  let unknown = false;
  for (const p of places) {
    const st = p.state?.toUpperCase() ?? '';
    // A row state we cannot read ("Nationwide", "Various", "TBD", "Fla.") is unknown, never "elsewhere"; full names
    // read through `stateNames` (or the US names) and the shared normalizer (break-it pass on #3547).
    const byName = [...states].find((c) => names[c]?.toUpperCase() === st);
    const code = !st ? null : STATE_CODE.test(st) ? (US_STATE_NAMES[st] || names[st] ? st : null) : byName ?? normalizeStateCode(p.state ?? '');
    // Work abroad is never "in" a US state or city filter, even with a city of the same name (LONDON, UNITED KINGDOM;
    // Neon on #3547): it is a confirmed non-match.
    const foreign = !!p.country && !US.test(p.country.trim());
    if (foreign) { if (states.size || cities.size) comparable = true; continue; }
    if (code && states.has(code)) return true;
    // With states asked, a readable state outside them rules the place out, whatever its city: JACKSONVILLE, NC is not
    // the Jacksonville a Florida search means, and AL with no city is not Tampa, FL (Neon on #3547).
    const otherState = !!code && states.size > 0;
    if (!otherState && p.city && cities.has(p.city.toUpperCase())) return true;
    // A place is a confirmed non-match only when every asked part of it is readable (or it is abroad). One place we
    // cannot read ({ city: null } when a city is asked) may be the one asked for: unknown, not "elsewhere" (Codex on #3547).
    const readable = otherState || ((!states.size || !!code) && (!cities.size || !!p.city));
    if (readable && (states.size || cities.size)) comparable = true;
    else unknown = true;
  }
  if (unknown) return null;
  return comparable ? false : null;
}
