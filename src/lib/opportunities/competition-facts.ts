/**
 * How the CURRENT award was competed — read from the award's own USASpending record, never inferred
 * (Ask Mindy quality round, 2026-11-16).
 *
 * Why: a Coming back row only tells a customer "this contract ends soon". It does not say whether an
 * outside small business could realistically win the follow-on. The Florida janitorial answer ranked
 * seven AbilityOne nonprofit contracts first and labelled the largest "Full and open" — USASpending
 * records it as NOT COMPETED (only one source) with the holder flagged "AbilityOne Program
 * Participant". Genco's FL contract is an 8(a) SOLE SOURCE, "not available for competition".
 *
 * Rules (each fact traces to a field on the award record):
 *   - The class comes from FPDS `extent_competed` (+ the set-aside description for 8(a) sole source).
 *   - AbilityOne is stated only when the RECIPIENT carries the "AbilityOne Program Participant"
 *     business category on that award.
 *   - Missing record / failed call / unrecognised code → 'unknown'. Never "competed" by default
 *     (absent ≠ unrestricted), and never zero.
 *   - It describes how the CURRENT award was made. The follow-on can be bought differently, so the
 *     wording is "was not competed", never "cannot be won".
 */
import { withCache } from '@/lib/mcp/external-cache';
import { placeholderOfferCount } from '@/lib/usaspending/record-checks';
import { CONTRACT_CODES, IDV_CODES } from '@/lib/usaspending/award-type-codes';

export type CompetitionClass = 'competed' | 'not_competed' | 'unknown';

export interface CompetitionFacts {
  class: CompetitionClass;
  /** Short plain-English cell for a narrow table, e.g. "Not competed · AbilityOne". */
  label: string;
  /** One sentence, facts only, for prose. */
  detail: string;
  extent_competed: string | null;
  set_aside: string | null;
  offers_received: number | null;
  sole_source_reason: string | null;
  abilityone_holder: boolean | null;
  /** The award record's own set-aside value, verbatim, INCLUDING "NO SET ASIDE USED." (set_aside drops that one). */
  set_aside_reported: string | null;
  /** usaspending_parent_idv = an order whose own record did not establish it, read from its parent vehicle. */
  source: 'usaspending_award' | 'usaspending_parent_idv' | 'none';
  /**
   * Where offers_received came from. An order's own record often omits the offer count; the parent vehicle's count is
   * then used and labelled (it counts offers on the VEHICLE, not on this order). null = not reported.
   */
  offers_source?: 'usaspending_award' | 'usaspending_parent_idv' | null;
  /**
   * The record's offer count when it is an FPDS filler value (999, 9999…), which is not a count: offers_received is
   * then null (not reported). Absent when the count is real.
   */
  offers_placeholder?: number;
  /** Where set_aside_reported came from (an order borrowing its parent vehicle's set-aside is labelled). */
  set_aside_source?: 'usaspending_award' | 'usaspending_parent_idv' | null;
  /** The award's OWN record facts beyond competition (never the parent's). null when no record was read. */
  award_record?: AwardRecordFacts | null;
  /**
   * Orders only: the FPDS fair-opportunity value on THIS order, verbatim (e.g. "FAIR OPPORTUNITY GIVEN",
   * "FAR 16.505(B)(2)(I)(G) SINGLE SOURCE"). null = the record carries none (not an order, or not reported).
   */
  order_fair_opportunity?: string | null;
  /**
   * Orders only: true = the order was competed among the vehicle's holders (fair opportunity given / competitive
   * set-aside); false = issued under a fair-opportunity EXCEPTION; null = not reported. This is independent of
   * `class`: an order can carry extent "competed" (the VEHICLE was competed) and still be issued without fair
   * opportunity.
   */
  order_competed_among_holders?: boolean | null;
}

/** Pure. Order-level fair opportunity from the FPDS value. */
export function orderFairOpportunity(raw: string | null | undefined): { order_fair_opportunity: string | null; order_competed_among_holders: boolean | null } {
  const v = clean(raw);
  if (!v) return { order_fair_opportunity: null, order_competed_among_holders: null };
  return { order_fair_opportunity: v, order_competed_among_holders: /fair opportunity given|competitive set.?aside/i.test(v) };
}

/** Place and period facts from the same award record (USASpending /awards/{id}). Each null = not reported. */
export interface AwardRecordFacts {
  place_of_performance_city: string | null;
  place_of_performance_state: string | null;
  /** Current period end (base + exercised options). */
  period_current_end: string | null;
  /** Potential end if every option is exercised. */
  period_potential_end: string | null;
  /** The award's ceiling: base plus all options, as the award record reports it (base_and_all_options). */
  ceiling_base_and_all_options: number | null;
}

/** The award fields this reads, as USASpending returns them (latest_transaction_contract_data + recipient). */
export interface AwardCompetitionFields {
  extent_competed?: string | null;
  extent_competed_description?: string | null;
  type_set_aside_description?: string | null;
  other_than_full_and_open_description?: string | null;
  number_of_offers_received?: string | number | null;
  business_categories?: string[] | null;
  /** Orders: FPDS fair-opportunity field ("FAIR OPPORTUNITY GIVEN" or the exception taken). */
  fair_opportunity_limited_sources_description?: string | null;
  place_of_performance_city?: string | null;
  place_of_performance_state?: string | null;
  period_current_end?: string | null;
  period_potential_end?: string | null;
  /** USASpending award `base_and_all_options` (the ceiling). */
  base_and_all_options?: number | string | null;
}

const dateOnly = (v: unknown): string | null => {
  const m = /^(\d{4}-\d{2}-\d{2})/.exec(String(v ?? '').trim());
  return m ? m[1] : null;
};

const positiveAmount = (v: unknown): number | null => {
  if (v === null || v === undefined || v === '') return null;
  const n = typeof v === 'number' ? v : Number(v);
  return Number.isFinite(n) && n > 0 ? n : null;
};

/** Pure. The award's own place/period facts; null when the record carried none of them. */
export function awardRecordFacts(f: AwardCompetitionFields | null | undefined): AwardRecordFacts | null {
  if (!f) return null;
  const r: AwardRecordFacts = {
    place_of_performance_city: clean(f.place_of_performance_city),
    place_of_performance_state: clean(f.place_of_performance_state)?.toUpperCase() ?? null,
    period_current_end: dateOnly(f.period_current_end),
    period_potential_end: dateOnly(f.period_potential_end),
    ceiling_base_and_all_options: positiveAmount(f.base_and_all_options),
  };
  return Object.values(r).some((v) => v != null) ? r : null;
}

// FPDS extent_competed codes. CDO/NDO = competitive / non-competitive delivery order.
const COMPETED = new Set(['A', 'D', 'E', 'F', 'CDO']);
const NOT_COMPETED = new Set(['B', 'C', 'G', 'NDO']);

const UNKNOWN: CompetitionFacts = {
  class: 'unknown', label: 'Not established', detail: 'How the current award was competed could not be established.',
  extent_competed: null, set_aside: null, offers_received: null, sole_source_reason: null, abilityone_holder: null, set_aside_reported: null, source: 'none',
  offers_source: null, set_aside_source: null, award_record: null, order_fair_opportunity: null, order_competed_among_holders: null,
};

const clean = (s: unknown): string | null => {
  const t = String(s ?? '').trim();
  return t && !/^none$/i.test(t) ? t : null;
};
const sentence = (s: string) => s.charAt(0) + s.slice(1).toLowerCase();

/** Short set-aside label from the award record's own value (the same vocabulary as the stored set_aside_type). */
export function setAsideLabelFromRecord(raw: string | null | undefined): string | null {
  const s = (raw || '').trim();
  if (!s) return null;
  if (/no set.?aside used/i.test(s)) return 'Full & Open (no set-aside)';
  if (/8\s*\(?a\)?\s*sole source/i.test(s)) return '8(a) Sole Source';
  if (/8\s*\(?a\)?/i.test(s)) return '8(a)';
  if (/\bsdvosb\b|service[- ]disabled/i.test(s)) return 'SDVOSB';
  if (/hubzone/i.test(s)) return 'HUBZone';
  if (/\bedwosb\b|economically disadvantaged wom/i.test(s)) return 'EDWOSB';
  if (/\bwosb\b|wom[ae]n/i.test(s)) return 'WOSB';
  if (/partial small business|small business set.?aside\s*-\s*partial/i.test(s)) return 'SB-Partial';
  if (/small business set.?aside\s*-\s*total|total small business|reserved for small/i.test(s)) return 'SB-Total';
  if (/\bvosb\b|veteran/i.test(s)) return 'VOSB';
  return s;
}

/**
 * The compact competition summary carried on a list item (find_opportunities Coming back, chat evidence). The full
 * facts are too large for a 25-row result inside the chat's evidence budget, but dropping offers / set-aside / option
 * end left list rows saying "offers not checked" for awards that WERE looked up (Agent 4 D1, 2026-11-28).
 * Each null = not reported on the award record (or not read), never zero.
 */
export interface CompactCompetition {
  class: CompetitionClass;
  label: string;
  offers: number | null;
  /** usaspending_parent_idv = offers on the parent VEHICLE, not this order. */
  offers_source: CompetitionFacts['offers_source'];
  /** Short label from the award record, e.g. "SDVOSB", "SB-Total", "Full & Open (no set-aside)". */
  set_aside: string | null;
  set_aside_source: CompetitionFacts['set_aside_source'];
  /** Current period end per the award record (base + exercised options). */
  current_end: string | null;
  /** End if every option is exercised. Later than current_end = options remain. */
  potential_end: string | null;
}

export function compactCompetition(f: CompetitionFacts): CompactCompetition {
  return {
    class: f.class,
    label: f.label,
    offers: f.offers_received ?? null,
    offers_source: f.offers_source ?? null,
    set_aside: setAsideLabelFromRecord(f.set_aside_reported),
    set_aside_source: f.set_aside_reported ? (f.set_aside_source ?? 'usaspending_award') : null,
    current_end: f.award_record?.period_current_end ?? null,
    potential_end: f.award_record?.period_potential_end ?? null,
  };
}

/** Pure. Classifies one award's competition from its own record. */
export function classifyCompetition(f: AwardCompetitionFields | null | undefined): CompetitionFacts {
  if (!f) return UNKNOWN;
  const code = clean(f.extent_competed)?.toUpperCase() ?? null;
  const extent = clean(f.extent_competed_description);
  const setAsideRaw = clean(f.type_set_aside_description);
  const setAside = setAsideRaw && !/^no set aside used\.?$/i.test(setAsideRaw) ? setAsideRaw : null;
  const reason = clean(f.other_than_full_and_open_description);
  const offersN = Number(f.number_of_offers_received);
  const offersRaw = f.number_of_offers_received != null && f.number_of_offers_received !== '' && Number.isFinite(offersN) ? offersN : null;
  // 999 / 9999 are FPDS filler values, not offer counts (record-error test, 47QMCA24F0LY1): unknown, never a count.
  const placeholder = placeholderOfferCount(offersRaw);
  const offers = placeholder ? null : offersRaw;
  const cats = Array.isArray(f.business_categories) ? f.business_categories : null;
  const abilityone = cats ? cats.some((c) => /abilityone/i.test(String(c))) : null;
  const eightASole = !!setAside && /8\s*\(?a\)?\s*sole source/i.test(setAside);

  const base = {
    extent_competed: extent, set_aside: setAside, offers_received: offers, sole_source_reason: reason, abilityone_holder: abilityone,
    set_aside_reported: setAsideRaw, source: 'usaspending_award' as const,
    offers_source: offers != null ? 'usaspending_award' as const : null, award_record: awardRecordFacts(f),
    ...(placeholder && offersRaw != null ? { offers_placeholder: offersRaw } : {}),
    ...orderFairOpportunity(f.fair_opportunity_limited_sources_description),
    set_aside_source: setAsideRaw ? 'usaspending_award' as const : null,
  };
  // Orders often carry no extent_competed code; FPDS records the fair-opportunity decision instead.
  const fair = clean(f.fair_opportunity_limited_sources_description);
  if (!code && fair && !eightASole) {
    if (/fair opportunity given/i.test(fair)) {
      const offerTxt = offers != null ? ` ${offers} offer${offers === 1 ? ' was' : 's were'} received.` : '';
      return { class: 'competed', label: setAside ? `Competed (fair opportunity) · ${shortSetAside(setAside)}` : 'Competed (fair opportunity)', detail: `The current order was placed with fair opportunity among the vehicle's holders.${offerTxt}`, ...base };
    }
    return { class: 'not_competed', label: 'Not competed (fair-opportunity exception)', detail: `The current order was placed under a fair-opportunity exception: ${sentence(fair)}.`, ...base, sole_source_reason: reason ?? fair };
  }

  if (eightASole || (code && NOT_COMPETED.has(code))) {
    const label = eightASole ? '8(a) sole source' : abilityone ? 'Not competed · AbilityOne' : 'Not competed';
    const parts = [`The current award was not competed${extent ? ` (${sentence(extent)})` : ''}.`];
    if (eightASole) parts.push('It was an 8(a) sole-source award.');
    else if (reason) parts.push(`Stated reason: ${sentence(reason)}.`);
    if (abilityone) parts.push('The holder is an AbilityOne Program participant.');
    return { class: 'not_competed', label, detail: parts.join(' '), ...base };
  }
  if (code && COMPETED.has(code)) {
    const label = setAside ? `Competed · ${shortSetAside(setAside)}` : 'Competed';
    const offerTxt = offers != null ? ` ${offers} offer${offers === 1 ? ' was' : 's were'} received.` : '';
    return { class: 'competed', label, detail: `The current award was competed${setAside ? ` as a ${sentence(setAside)}` : ''}.${offerTxt}`, ...base };
  }
  return { ...UNKNOWN, ...base, source: 'usaspending_award' };
}

function shortSetAside(s: string): string {
  if (/total small business|small business set.?aside\s*-\s*total/i.test(s)) return 'SB set-aside';
  if (/8\s*\(?a\)?/i.test(s)) return '8(a)';
  if (/wom[ae]n/i.test(s)) return 'WOSB';
  if (/service[- ]disabled/i.test(s)) return 'SDVOSB';
  if (/hubzone/i.test(s)) return 'HUBZone';
  if (/partial small business/i.test(s)) return 'partial SB set-aside';
  return sentence(s);
}

/** Reads one award's competition fields from USASpending. null on any failure (→ unknown). */
export async function fetchAwardCompetition(contractId: string, timeoutMs = 4000): Promise<AwardCompetitionFields | null> {
  if (!contractId) return null;
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const res = await fetch(`https://api.usaspending.gov/api/v2/awards/${encodeURIComponent(contractId)}/`, {
      signal: ctrl.signal,
      headers: { 'Content-Type': 'application/json', 'User-Agent': `Mindy-GovConGiants (${process.env.MCP_CONTACT_EMAIL || 'hello@govcongiants.com'})` },
    });
    if (!res.ok) return null;
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const d: any = await res.json();
    const c = d?.latest_transaction_contract_data || {};
    return {
      extent_competed: c.extent_competed ?? null,
      extent_competed_description: c.extent_competed_description ?? null,
      type_set_aside_description: c.type_set_aside_description ?? null,
      other_than_full_and_open_description: c.other_than_full_and_open_description ?? null,
      number_of_offers_received: c.number_of_offers_received ?? null,
      // USASpending names it fair_opportunity_limited_description (measured 2026-11-28); the older names never existed.
      fair_opportunity_limited_sources_description: c.fair_opportunity_limited_description ?? c.fair_opportunity_limited_sources_description ?? null,
      business_categories: Array.isArray(d?.recipient?.business_categories) ? d.recipient.business_categories : null,
      place_of_performance_city: d?.place_of_performance?.city_name ?? null,
      place_of_performance_state: d?.place_of_performance?.state_code ?? null,
      period_current_end: d?.period_of_performance?.end_date ?? null,
      period_potential_end: d?.period_of_performance?.potential_end_date ?? null,
      base_and_all_options: d?.base_and_all_options ?? null,
    };
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

/** What the stored row says about the award — used only to confirm a raw-PIID resolution. */
export interface AwardHint { agency?: string | null; recipient?: string | null }

export type CompetitionLookup = (contractId: string, hint?: AwardHint) => Promise<AwardCompetitionFields | null>;

/** One spending_by_award hit for a raw-PIID search. */
export interface PiidSearchHit { award_id: string; generated_id: string; agency: string | null; recipient: string | null }

const normName = (s: string | null | undefined) =>
  String(s ?? '').toUpperCase().replace(/&/g, ' AND ').replace(/\b(INC|LLC|L L C|CORP|CORPORATION|CO|COMPANY|LTD|LP|LLP|PLLC|THE)\b/g, ' ')
    .replace(/[^A-Z0-9]+/g, ' ').trim();
const sameName = (a: string | null | undefined, b: string | null | undefined) => {
  const x = normName(a), y = normName(b);
  return !!x && !!y && (x === y || x.includes(y) || y.includes(x));
};

/**
 * Pure. A raw PIID resolves only when it is UNAMBIGUOUS and CONSISTENT with the stored row (Agent 4, 2026-11-28):
 * PIIDs are not globally unique (orders reuse short numbers like "0001" under different vehicles), and a wrong
 * resolution would present another agency's set-aside and offers as fact.
 *   - exactly one exact Award ID match (case-insensitive) across all hits; zero or several → null (never pick);
 *   - the row carries an awarding agency → the hit's awarding agency must match it; else, the row carries an incumbent
 *     → the hit's recipient must match it. A hit missing the compared field → null.
 */
export function pickUniqueAward(piid: string, hits: PiidSearchHit[], hint?: AwardHint): string | null {
  const want = piid.trim().toUpperCase();
  const exact = [...new Map(hits.filter((h) => h.award_id.trim().toUpperCase() === want && h.generated_id).map((h) => [h.generated_id, h])).values()];
  if (exact.length !== 1) return null;
  const h = exact[0];
  if (hint?.agency) return sameName(h.agency, hint.agency) ? h.generated_id : null;
  if (hint?.recipient) return sameName(h.recipient, hint.recipient) ? h.generated_id : null;
  return h.generated_id;
}

const PIID_SEARCH = 'https://api.usaspending.gov/api/v2/search/spending_by_award/';
const PIID_GROUPS = [[...CONTRACT_CODES], [...IDV_CODES]];
const PIID_SEARCH_LIMIT = 100;

/** Every exact-or-fuzzy hit for a PIID across contract and IDV award types. null = a search failed or a page was full (unknown). */
export async function searchPiidHits(piid: string, timeoutMs = 4000, fetcher: typeof fetch = fetch): Promise<PiidSearchHit[] | null> {
  const hits: PiidSearchHit[] = [];
  for (const award_type_codes of PIID_GROUPS) {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), timeoutMs);
    try {
      const res = await fetcher(PIID_SEARCH, {
        method: 'POST', signal: ctrl.signal,
        headers: { 'Content-Type': 'application/json', 'User-Agent': `Mindy-GovConGiants (${process.env.MCP_CONTACT_EMAIL || 'hello@govcongiants.com'})` },
        body: JSON.stringify({ filters: { award_type_codes, keywords: [piid] }, fields: ['Award ID', 'generated_internal_id', 'Awarding Agency', 'Recipient Name'], limit: PIID_SEARCH_LIMIT }),
      });
      if (!res.ok) return null;
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const j: any = await res.json();
      const rows = j?.results || [];
      // A full page means more hits may exist past it, so a second exact match could be hidden: uniqueness unprovable.
      if (rows.length >= PIID_SEARCH_LIMIT) return null;
      for (const r of rows) {
        hits.push({ award_id: String(r['Award ID'] ?? ''), generated_id: String(r.generated_internal_id ?? ''), agency: r['Awarding Agency'] ?? null, recipient: r['Recipient Name'] ?? null });
      }
    } catch {
      return null;
    } finally {
      clearTimeout(timer);
    }
  }
  return hits;
}

/** A generated id passes through; a raw PIID resolves only when unique and consistent (pickUniqueAward). null = unknown. */
export async function toGeneratedAwardId(
  contractId: string,
  hint?: AwardHint,
  search: (piid: string) => Promise<PiidSearchHit[] | null> = (p) => searchPiidHits(p),
): Promise<string | null> {
  const id = (contractId || '').trim();
  if (!id) return null;
  if (/^(CONT_AWD_|CONT_IDV_|ASST_)/i.test(id)) return id;
  const hits = await search(id).catch(() => null);
  return hits ? pickUniqueAward(id, hits, hint) : null;
}

const isGeneratedId = (id: string) => /^(CONT_AWD_|CONT_IDV_|ASST_)/i.test(id.trim());

/** The mcp_external_cache identity of one competition lookup (shared so a caller can read cache-first). */
export const COMPETITION_CACHE_API = 'usaspending_award_competition';
export function competitionCacheKey(contractId: string, hint?: AwardHint): Record<string, unknown> {
  // A raw-PIID resolution depends on the row's agency/incumbent, so those are part of its cache key.
  // v4 (2026-12-22): payloads carry base_and_all_options; a v3 entry lacks it and would serve a null ceiling for 7 days.
  return isGeneratedId(contractId)
    ? { contract_id: contractId, v: 4 }
    : { contract_id: contractId, v: 4, agency: normName(hint?.agency) || null, recipient: hint?.agency ? null : normName(hint?.recipient) || null };
}

/** Default lookup: USASpending, cached 7 days (an award's competition basis does not change). */
export const usaspendingCompetitionLookup: CompetitionLookup = async (contractId, hint) => {
  const key = competitionCacheKey(contractId, hint);
  const { value } = await withCache(COMPETITION_CACHE_API, key, 7 * 24 * 3600, async () => {
    // recompete_opportunities.contract_id is a RAW PIID on many rows (detail-enrich.ts), and /awards/{id} 404s on a raw
    // PIID — those rows read "unknown" and their set-aside "not on record" (Q15: 36C25726P0687 / P0630, SDVOSB on
    // USAspending). Resolve first — only when unique and consistent with the row (pickUniqueAward).
    const id = await toGeneratedAwardId(contractId, hint);
    if (!id) throw new Error('award id not resolved'); // unknown, never cached
    const v = await fetchAwardCompetition(id);
    if (!v) throw new Error('no award record'); // do not cache a miss as a fact
    return v;
  });
  return value;
};

/**
 * Competition facts for the returned rows only (≤ limit_per_horizon), in parallel under a wall-clock
 * budget. A row the budget or the API could not reach is 'unknown' — the answer still ships.
 */
export async function competitionFactsFor(
  contractIds: string[],
  lookup: CompetitionLookup = usaspendingCompetitionLookup,
  opts: { budgetMs?: number; concurrency?: number; hints?: Map<string, AwardHint> } = {},
): Promise<Map<string, CompetitionFacts>> {
  const out = new Map<string, CompetitionFacts>();
  const ids = [...new Set(contractIds.filter(Boolean))];
  const deadline = Date.now() + (opts.budgetMs ?? 5000);
  const concurrency = Math.max(1, opts.concurrency ?? 8);
  let next = 0;
  const worker = async () => {
    while (next < ids.length) {
      const id = ids[next++];
      const remaining = deadline - Date.now();
      if (remaining <= 0) { out.set(id, UNKNOWN); continue; }
      let timer: ReturnType<typeof setTimeout> | undefined;
      const fields = await Promise.race([
        lookup(id, opts.hints?.get(id)).catch(() => null),
        new Promise<null>((r) => { timer = setTimeout(() => r(null), remaining); }),
      ]);
      clearTimeout(timer);
      out.set(id, classifyCompetition(fields));
    }
  };
  await Promise.all(Array.from({ length: Math.min(concurrency, ids.length) }, worker));
  return out;
}

/**
 * Pure. An order's facts after reading its parent vehicle (IDV) record, or null when the parent adds nothing.
 *   - own class unknown + parent established -> competition from the vehicle (source usaspending_parent_idv), with
 *     the vehicle's offers / set-aside labelled as the vehicle's; place, period and order-level fair opportunity
 *     stay the ORDER's own;
 *   - own class established but no offer count + parent has one -> the vehicle's count (labelled), and the vehicle's
 *     set-aside too when the order reports none (Q27).
 */
export function mergeParentVehicleFacts(own: CompetitionFacts, parent: CompetitionFacts | undefined): CompetitionFacts | null {
  if (!parent || parent.source === 'none') return null;
  if (own.class === 'unknown' && parent.class !== 'unknown') {
    return {
      ...parent,
      source: 'usaspending_parent_idv',
      offers_source: parent.offers_received != null ? 'usaspending_parent_idv' : null,
      set_aside_source: parent.set_aside_reported ? 'usaspending_parent_idv' : null,
      // The order's own reported set-aside wins over the vehicle's: a WOSB order on a no-set-aside vehicle is still a
      // WOSB order, and eligibility pruning reads this value (Codex P2 on #3618).
      ...(own.set_aside_reported ? { set_aside_reported: own.set_aside_reported, set_aside: own.set_aside, set_aside_source: own.set_aside_source ?? 'usaspending_award' } : {}),
      award_record: own.award_record ?? null,
      order_fair_opportunity: own.order_fair_opportunity ?? null,
      order_competed_among_holders: own.order_competed_among_holders ?? null,
      detail: `${parent.detail} (read from the parent vehicle's record; the order's own record did not state it).`,
    };
  }
  if (own.offers_received == null && parent.offers_received != null) {
    const borrowSetAside = !own.set_aside_reported && !!parent.set_aside_reported;
    return {
      ...own,
      offers_received: parent.offers_received,
      offers_source: 'usaspending_parent_idv',
      ...(borrowSetAside ? { set_aside_reported: parent.set_aside_reported, set_aside: parent.set_aside, set_aside_source: 'usaspending_parent_idv' as const } : {}),
    };
  }
  return null;
}

/**
 * Orders whose own record leaves competition OR the offer count unestablished read their parent vehicle's record,
 * within the remaining budget (skipped under 500 ms). Mutates `facts` in place. Shared by get_expiring_contracts,
 * the Map recompete card and the chat paths so every surface applies the same rule.
 * @param orderParent order contract_id -> parent vehicle id (CONT_IDV_…)
 */
export async function applyParentVehicleFallback(
  facts: Map<string, CompetitionFacts>,
  orderParent: Map<string, string>,
  lookup: CompetitionLookup = usaspendingCompetitionLookup,
  remainingMs: number = 5000,
): Promise<void> {
  const needParent = [...facts].filter(([id, f]) => (f.class === 'unknown' || f.offers_received == null) && orderParent.has(id)).map(([id]) => id);
  if (!needParent.length || remainingMs <= 500) return;
  const parents = await competitionFactsFor([...new Set(needParent.map((id) => orderParent.get(id)!))], lookup, { budgetMs: remainingMs });
  for (const id of needParent) {
    const merged = mergeParentVehicleFacts(facts.get(id)!, parents.get(orderParent.get(id)!));
    if (merged) facts.set(id, merged);
  }
}

/** Counts for the horizon summary. */
export function competitionCounts(facts: Iterable<CompetitionFacts>): Record<CompetitionClass, number> {
  const c: Record<CompetitionClass, number> = { competed: 0, not_competed: 0, unknown: 0 };
  for (const f of facts) c[f.class] += 1;
  return c;
}

const STORED_NOT_COMPETED_RE = /\bnot competed\b|not available for competition|sole[- ]source/i;

/**
 * Pure. True when a row's competition record (or stored fields when no live lookup ran) establishes
 * that the current award was not competed (sole source, AbilityOne, not available for competition).
 * Unknown / absent / competed → false (unknown is never treated as not_competed).
 */
export function isKnownNotCompeted(row: {
  competition?: { class?: string | null } | null;
  competition_class?: string | null;
  competition_type?: string | null;
  set_aside_type?: string | null;
}): boolean {
  if (row.competition?.class === 'not_competed') return true;
  if (row.competition?.class === 'competed' || row.competition?.class === 'unknown') return false;
  if (row.competition_class === 'not_competed') return true;
  if (row.competition_class === 'competed' || row.competition_class === 'unknown') return false;
  if (typeof row.competition_type === 'string' && STORED_NOT_COMPETED_RE.test(row.competition_type)) return true;
  if (typeof row.set_aside_type === 'string' && /8\s*\(?a\)?\s*sole[- ]source/i.test(row.set_aside_type)) return true;
  return false;
}

/**
 * Stable order for Coming back / recompete rows: within each evidence class (the order classes
 * already arrive in is kept), competed and not-established rows first, then rows whose current
 * award was not competed. Nothing is dropped and no other reordering happens.
 */
export function orderCompetedFirst<T extends {
  evidence_class?: string;
  competition?: { class?: string | null } | null;
  competition_class?: string | null;
  competition_type?: string | null;
  set_aside_type?: string | null;
}>(items: T[]): T[] {
  const classRank = new Map<string, number>();
  items.forEach((it) => { const k = it.evidence_class ?? ''; if (!classRank.has(k)) classRank.set(k, classRank.size); });
  const restricted = (it: T) => (isKnownNotCompeted(it) ? 1 : 0);
  return items
    .map((it, i) => ({ it, i }))
    .sort((a, b) => classRank.get(a.it.evidence_class ?? '')! - classRank.get(b.it.evidence_class ?? '')!
      || restricted(a.it) - restricted(b.it) || a.i - b.i)
    .map((x) => x.it);
}

export interface CompetitionOrderCandidate {
  contract_id: string;
  evidence_class?: string;
  competition_class?: string | null;
  competition_type?: string | null;
  set_aside_type?: string | null;
  hint?: AwardHint;
}

/**
 * Order a pre-sorted (evidence-tier → breadth → end-date) Coming back window so that within each
 * evidence tier, competed and unknown/not-established rows precede not_competed rows BEFORE slicing
 * to [offset, offset + limit).
 *
 * Only tiers overlapping [offset, offset + limit) are queried via `lookup`, scanning in bounded
 * batches and stopping early once enough non-restricted rows are established to fill the tier's
 * contribution to the page (mathematically identical to checking every row in the tier, without
 * wasting API budget on later tiers or rows that cannot jump ahead of the page).
 * No rows are dropped and tier boundaries are never crossed.
 */
export async function rankWindowCompetedFirst<T extends CompetitionOrderCandidate>(
  window: T[],
  offset: number,
  limit: number,
  lookup: CompetitionLookup | null,
  opts: { budgetMs?: number; concurrency?: number } = {},
): Promise<{ ordered: T[]; facts: Map<string, CompetitionFacts> }> {
  const facts = new Map<string, CompetitionFacts>();
  if (!window.length || offset >= window.length || limit <= 0) {
    return { ordered: window, facts };
  }
  const pageEnd = Math.min(window.length, offset + limit);
  const concurrency = Math.max(1, opts.concurrency ?? 8);
  const deadline = Date.now() + (opts.budgetMs ?? 5000);
  const ordered = [...window];

  let tierStart = 0;
  while (tierStart < ordered.length) {
    const tierKey = ordered[tierStart].evidence_class ?? '';
    let tierEnd = tierStart + 1;
    while (tierEnd < ordered.length && (ordered[tierEnd].evidence_class ?? '') === tierKey) tierEnd++;

    if (tierEnd > offset && tierStart < pageEnd) {
      const tier = ordered.slice(tierStart, tierEnd);
      const need = Math.min(tierEnd, pageEnd) - tierStart;

      if (lookup) {
        let nonRestricted = 0;
        let cursor = 0;
        while (cursor < tier.length && nonRestricted < need) {
          const remaining = deadline - Date.now();
          if (remaining <= 0) break;
          // First batch fetches only `need` rows so already-competed top rows incur zero extra lookups;
          // subsequent batches scan in parallel (`concurrency`) to reach competed rows quickly.
          const batchSize = cursor === 0 ? need : Math.max(concurrency, need - nonRestricted);
          const batch = tier.slice(cursor, cursor + batchSize);
          cursor += batch.length;
          const toFetch: string[] = [];
          const hints = new Map<string, AwardHint>();
          for (const row of batch) {
            const id = row.contract_id;
            if (!id || facts.has(id)) continue;
            toFetch.push(id);
            if (row.hint) hints.set(id, row.hint);
          }
          if (toFetch.length) {
            const batchFacts = await competitionFactsFor(toFetch, lookup, { budgetMs: remaining, concurrency, hints });
            for (const [id, f] of batchFacts) facts.set(id, f);
          }
          for (const row of batch) {
            const f = row.contract_id ? facts.get(row.contract_id) : undefined;
            const restricted = f ? f.class === 'not_competed' : isKnownNotCompeted(row);
            if (!restricted) nonRestricted++;
          }
        }
      }

      const reorderedTier = orderCompetedFirst(
        tier.map((row) => {
          const f = row.contract_id ? facts.get(row.contract_id) : undefined;
          return {
            ...row,
            ...(f ? { competition: { class: f.class } } : {}),
            _orig: row,
          };
        }),
      ).map((x) => x._orig);
      for (let k = 0; k < reorderedTier.length; k++) ordered[tierStart + k] = reorderedTier[k];
    }

    tierStart = tierEnd;
  }

  return { ordered, facts };
}
