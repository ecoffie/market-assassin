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

/** "Killeen, TX" → { city: Killeen, state: TX }; a bare state → { state }. */
function fromLabel(label: unknown): WorkPlace[] {
  const t = s(label);
  if (!t) return [];
  const m = t.match(/^(.*?),\s*([^,]+)$/);
  return m ? place(m[1], m[2]) : place(null, t);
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
      const o = obj(p);
      return o ? place(o.city, o.state) : [];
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
      const fromL = fromLabel(r.location_label);
      return fromL.length ? fromL : place(null, st);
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

/**
 * True / false when the row's work place is known; `null` when it is not (tool unmapped, or the row reports none).
 * `states` are two-letter codes; `stateNames` maps a code to its full name, for sources that report full names.
 * `cities` match case-insensitively on the whole city name.
 */
export function workIsIn(
  tool: string,
  row: unknown,
  want: { states?: string[]; cities?: string[]; stateNames?: Record<string, string> },
): boolean | null {
  const places = placeOfWork(tool, row);
  if (!places || places.length === 0) return null;
  const states = new Set((want.states ?? []).map((x) => x.toUpperCase()));
  const names = new Set((want.states ?? []).map((x) => want.stateNames?.[x.toUpperCase()]?.toUpperCase()).filter(Boolean) as string[]);
  const cities = new Set((want.cities ?? []).map((x) => x.trim().toUpperCase()));
  return places.some((p) => {
    const st = p.state?.toUpperCase() ?? '';
    if (st && (STATE_CODE.test(st) ? states.has(st) : names.has(st))) return true;
    return !!p.city && cities.has(p.city.toUpperCase());
  });
}
