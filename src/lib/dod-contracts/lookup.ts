/**
 * Read-only lookups over dod_contract_awards (joined to dod_contract_announcements for the date and status), used by
 * get_award_detail (by contract number) and search_past_contracts (recent Defense awards by filter).
 *
 * Rules:
 *   - unknown is never zero: a missing table or a failed query is `unavailable`, never an empty list;
 *   - a multiple-award row lists every contractor and reports its amount as `shared_ceiling_usd` (one ceiling for all
 *     named firms), never as one firm's `announced_amount_usd`;
 *   - the data source is injected (`DodAwardsSource`), so the same logic runs on Supabase (production) and on SQL
 *     (PGlite tests, scripts).
 */
import type { SupabaseClient } from '@supabase/supabase-js';
import { getReadClient } from '@/lib/supabase/server-clients';
import { contractNumbers, statedCompletionDate } from './parse';

/** One award row as stored (Supabase returns numerics as numbers, PGlite as strings, dates as strings or Date). */
export interface DodAwardDbRow {
  id: string;
  announcement_id: string;
  announcement_date: string | Date | null;
  component: string | null;
  ordinal: number;
  raw_text: string;
  parse_status: 'parsed' | 'partial' | 'unparsed';
  contractors: unknown;
  multiple_award: boolean;
  amount_usd: number | string | null;
  action: 'modification' | 'order' | 'award' | null;
  contract_numbers: string[] | null;
  primary_contract_number: string | null;
  modification_number: string | null;
  work_locations: string | null;
  completion_date: string | Date | null;
  contracting_activity: string | null;
  competed: boolean | null;
  offers_received: number | null;
  obligated_at_award_usd: number | string | null;
}

export interface AnnouncedContractor {
  name: string;
  location: string | null;
  small_business: boolean | null;
}

/** One announced award, as tools return it. */
export interface AnnouncedAward {
  contract_number: string | null;
  contract_numbers: string[];
  contractors: AnnouncedContractor[];
  multiple_award: boolean;
  /** The award's stated value. Null for a multiple-award row (see shared_ceiling_usd) or when not stated. */
  announced_amount_usd: number | null;
  /** Multiple-award rows only: ONE ceiling shared by every listed contractor, never one firm's amount. */
  shared_ceiling_usd: number | null;
  announcement_date: string | null;
  /** The buying component (ARMY, NAVY, DEFENSE LOGISTICS AGENCY, ...). */
  component: string | null;
  /** The buying command named in the award. */
  contracting_activity: string | null;
  action: 'award' | 'modification' | 'order' | null;
  modification_number: string | null;
  description: string;
  work_locations: string | null;
  completion_date: string | null;
  competed: boolean | null;
  offers_received: number | null;
  obligated_at_award_usd: number | null;
  parse_status: 'parsed' | 'partial';
}

export type AnnouncedLookup =
  | { state: 'found'; awards: AnnouncedAward[]; location_unknown?: number; complete?: false }
  | { state: 'none_found'; location_unknown?: number; complete?: false }
  | { state: 'unavailable'; reason: string };

/** Which location a state filter matches, as in search_past_contracts: place of performance, contractor, or either. */
export type AnnouncedStateScope = 'pop' | 'recipient' | 'both';

export interface AnnouncedSearchFilters {
  /** Inclusive ISO dates. */
  date_from?: string | null;
  date_to?: string | null;
  /** ILIKE patterns over `component` (OR). Null or empty = every component. */
  component_patterns?: string[] | null;
  min_amount?: number | null;
  /** Substring of any contractor name. */
  contractor?: string | null;
  /** Substring of the award text. */
  keyword?: string | null;
  /** Full US state name, matched as a whole name ("Virginia" never matches "West Virginia") in the `state_scope` field. */
  state_name?: string | null;
  /** pop (default): work location only. recipient: contractor locations only. both: either. */
  state_scope?: AnnouncedStateScope | null;
  /** Contract-number prefix (letters/digits). */
  piid_prefix?: string | null;
  limit?: number;
}

/** What a source must answer. Both methods throw on any database error (the lookup turns that into `unavailable`). */
export interface DodAwardsSource {
  byContractNumbers(candidates: string[], limit: number): Promise<DodAwardDbRow[]>;
  search(filters: AnnouncedSearchFilters, fetchLimit: number): Promise<DodAwardDbRow[]>;
}

export const ANNOUNCED_SOURCE_TAG = 'dod_contract_announcements';
export const MAX_ANNOUNCED_LIMIT = 50;

const COLUMNS = [
  'id', 'announcement_id', 'announcement_date', 'component', 'ordinal', 'raw_text', 'parse_status', 'contractors',
  'multiple_award', 'amount_usd', 'action', 'contract_numbers', 'primary_contract_number', 'modification_number',
  'work_locations', 'completion_date', 'contracting_activity', 'competed', 'offers_received', 'obligated_at_award_usd',
] as const;

const compact = (s: string) => s.replace(/[^A-Za-z0-9]/g, '').toUpperCase();

/**
 * Every stored form a typed contract number can take: the canonical hyphenated DoD form ("SP4701-26-D-0035") and the
 * compact one ("SP470126D0035"). Case and spaces do not matter. Empty when nothing usable was given.
 */
export function contractNumberCandidates(input: string): string[] {
  const squashed = String(input ?? '').toUpperCase().replace(/\s+/g, '');
  if (!squashed) return [];
  const out = new Set<string>();
  for (const id of contractNumbers(squashed)) { out.add(id); out.add(compact(id)); }
  const c = compact(squashed);
  if (c.length >= 6) out.add(c);
  return [...out];
}

const iso = (v: string | Date | null | undefined): string | null => {
  if (v == null) return null;
  if (v instanceof Date) return Number.isNaN(v.getTime()) ? null : v.toISOString().slice(0, 10);
  const s = String(v).slice(0, 10);
  return /^\d{4}-\d{2}-\d{2}$/.test(s) ? s : null;
};
const num = (v: number | string | null | undefined): number | null => {
  if (v == null || v === '') return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
};

function contractorsOf(v: unknown): AnnouncedContractor[] {
  const arr = typeof v === 'string' ? (() => { try { return JSON.parse(v); } catch { return []; } })() : v;
  if (!Array.isArray(arr)) return [];
  return arr.flatMap((c) => {
    if (!c || typeof c !== 'object') return [];
    const o = c as Record<string, unknown>;
    const name = typeof o.name === 'string' ? o.name.trim() : '';
    if (!name) return [];
    return [{
      name,
      location: typeof o.location === 'string' && o.location.trim() ? o.location.trim() : null,
      small_business: typeof o.small_business === 'boolean' ? o.small_business : null,
    }];
  });
}

const MONTH_NAMES = [
  'January', 'February', 'March', 'April', 'May', 'June',
  'July', 'August', 'September', 'October', 'November', 'December',
] as const;

/** Core fields missing from a partial (or incomplete) announced award row. */
export function unstatedAwardFields(a: AnnouncedAward): string[] {
  const missing: string[] = [];
  if (a.contractors.length === 0) missing.push('contractor');
  if (a.announced_amount_usd == null && a.shared_ceiling_usd == null) missing.push('amount');
  if (!a.contract_number) missing.push('contract_number');
  if (!a.action) missing.push('action');
  return missing;
}

/** A stored row in the shape tools return. */
export function toAnnouncedAward(r: DodAwardDbRow): AnnouncedAward {
  const contractors = contractorsOf(r.contractors);
  const multiple = r.multiple_award === true || contractors.length > 1;
  const amount = num(r.amount_usd);
  const numbers = Array.isArray(r.contract_numbers) ? r.contract_numbers.filter(Boolean) : [];
  // A month-only statement ("completed in December 2034") is shown as the month, whether or not the parser stored a
  // date for it (parser v1.1 stores none, so the month comes from the text); a stated day is shown as the day.
  const compIso = iso(r.completion_date);
  const stated = statedCompletionDate(r.raw_text);
  const completionDate = stated?.precision === 'month'
    ? `${MONTH_NAMES[stated.month - 1]} ${stated.year}`
    : compIso ?? (stated?.precision === 'day' ? stated.date : null);
  const action = r.action ?? null;
  // An order's own number is the one the text names as the order; the other numbers it lists are the contract it is
  // placed under. Never show the parent as the order's number.
  const orderOwn = action === 'order'
    ? (() => { const own = orderOwnNumbers(r.raw_text, numbers); return own.length ? own : numbers.filter((n) => !isVehiclePiid(n)); })()
    : [];
  return {
    contract_number: orderOwn[0] ?? (r.primary_contract_number || numbers[0] || null),
    contract_numbers: numbers,
    contractors,
    multiple_award: multiple,
    announced_amount_usd: multiple ? null : amount,
    shared_ceiling_usd: multiple ? amount : null,
    announcement_date: iso(r.announcement_date),
    component: r.component ?? null,
    contracting_activity: r.contracting_activity ?? null,
    action,
    modification_number: r.modification_number ?? null,
    description: r.raw_text,
    work_locations: r.work_locations ?? null,
    completion_date: completionDate,
    competed: typeof r.competed === 'boolean' ? r.competed : null,
    offers_received: typeof r.offers_received === 'number' ? r.offers_received : num(r.offers_received as unknown as string),
    obligated_at_award_usd: num(r.obligated_at_award_usd),
    parse_status: r.parse_status === 'partial' ? 'partial' : 'parsed',
  };
}

const reasonOf = (err: unknown): string => {
  const m = String((err as { message?: unknown })?.message ?? err ?? 'unknown error');
  if (/42P01|PGRST205|does not exist|schema cache/i.test(m)) return 'table_unavailable';
  return `query_failed: ${m.slice(0, 160)}`;
};

const boundLimit = (n: number | undefined, dflt: number) => Math.max(1, Math.min(MAX_ANNOUNCED_LIMIT, Math.floor(n ?? dflt) || dflt));

/** Awards whose contract numbers include `piid` (any element, case/space-insensitive), newest first. */
export async function lookupAnnouncedByContractNumber(source: DodAwardsSource | null, piid: string, limit = 10): Promise<AnnouncedLookup> {
  if (!source) return { state: 'unavailable', reason: 'not_configured' };
  const candidates = contractNumberCandidates(piid);
  if (!candidates.length) return { state: 'none_found' };
  try {
    const rows = await source.byContractNumbers(candidates, boundLimit(limit, 10));
    const awards = rows.filter((r) => r.parse_status !== 'unparsed').map(toAnnouncedAward);
    return awards.length ? { state: 'found', awards } : { state: 'none_found' };
  } catch (err) {
    return { state: 'unavailable', reason: reasonOf(err) };
  }
}

/**
 * The numbers an order paragraph names as the order itself. Read from the text: a number right after "order"
 * ("delivery order (N00024-26-F-6263) under previously awarded contract (N00024-25-D-6211)" -> N00024-26-F-6263);
 * otherwise every listed number the text does not name as the contract the order is placed under ("task order against
 * previously awarded contract N00024-25-D-6211 (N00024-26-F-6263)" -> N00024-26-F-6263). Empty when the text does not
 * say which listed number is the order.
 */
export function orderOwnNumbers(text: string, numbers: string[]): string[] {
  const flat = String(text ?? '').replace(/\s+/g, ' ');
  const after = (lead: string, n: string) =>
    new RegExp(`\\b${lead}(?:\\s+(?:number|no\\.?))?\\s*\\(?\\s*${escapeRe(n).replace(/-/g, '-?')}(?![A-Za-z0-9])`, 'i').test(flat);
  const named = numbers.filter((n) => after('order', n));
  if (named.length) return named;
  const notParent = numbers.filter((n) => !after('contract', n));
  if (notParent.length === numbers.length) return numbers.length === 1 ? numbers : [];
  return notParent;
}

/**
 * A vehicle PIID (DFARS 204.1603: 9th character D = IDIQ, A = BOA, G = basic ordering agreement): orders are placed
 * under it, so an order is never "the award" for it.
 */
export function isVehiclePiid(piid: string): boolean {
  return /^[A-Z0-9]{6}\d{2}[DGA][A-Z0-9]{4,}$/.test(compact(piid));
}

/**
 * Whether `a` is the action for one of the wanted numbers (compact form), decided from the row, never from a listed
 * number alone: an order only for the number the text names as the order, never for the contract it is placed
 * under and never for a vehicle PIID; a row with no recognised action that lists several numbers, never (which one
 * is its own is not known).
 */
function isOwnAction(a: AnnouncedAward, want: Set<string>): boolean {
  if (a.action === 'order') {
    return orderOwnNumbers(a.description, a.contract_numbers).some((n) => want.has(compact(n)) && !isVehiclePiid(n));
  }
  if (a.action === null && a.contract_numbers.length > 1) return false;
  return !!a.contract_number && want.has(compact(a.contract_number));
}

/**
 * The award for `piid` among its matches: an award whose own number is `piid` (preferring non-modifications, newest
 * first), or a multiple-award IDIQ award listing `piid` among its awarded contract numbers. Never promotes an order or
 * modification that only references `piid` as a parent contract.
 */
export function bestAnnouncedMatch(awards: AnnouncedAward[], piid: string): AnnouncedAward | null {
  const want = new Set(contractNumberCandidates(piid).map(compact));
  const own = awards.filter((a) => isOwnAction(a, want));
  const multiOwn = awards.filter((a) => a.multiple_award && a.action === 'award' && a.contract_numbers.some((n) => want.has(compact(n))));
  // The award itself first (single or multiple-award), however new a later order or modification is; then the
  // order's own number; then any other own row (a modification is last, and award-detail never shows one as the award).
  return own.find((a) => a.action === 'award') ?? multiOwn[0]
    ?? own.find((a) => a.action === 'order') ?? own.find((a) => a.action !== 'modification') ?? own[0] ?? null;
}

const lower = (s: string | null | undefined) => String(s ?? '').toLowerCase();

const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** A whole state name in free text: "Virginia" does not match "West Virginia", "Washington" does not match "Washington, D.C.". */
export function mentionsState(text: string | null | undefined, stateName: string): boolean {
  const name = stateName.trim();
  if (!text || !name) return false;
  if (/^district\s+of\s+columbia$/i.test(name)) {
    return /(?<![a-z])(?:district\s+of\s+columbia|d\.\s?c\.|washington(?:\s*,\s*|\s+)(?:d\.?\s?c\.?|navy\s+yard))(?![a-z])/i.test(text);
  }
  const west = /^virginia$/i.test(name) ? '(?<!west\\s+)' : '';
  const notDc = /^washington$/i.test(name) ? '(?!\\s*,?\\s*(?:d\\.?\\s?c\\.?|district\\s+of\\s+columbia|navy\\s+yard)(?![a-z]))' : '';
  return new RegExp(`${west}(?<![a-z])${escapeRe(name).replace(/\s+/g, '\\s+')}(?![a-z])${notDc}`, 'i').test(text);
}

type ExactResult = 'pass' | 'fail' | 'location_unknown';

/** Filters a SQL/PostgREST prefilter cannot express exactly; applied the same way on every source. */
function passesExact(a: AnnouncedAward, f: AnnouncedSearchFilters): ExactResult {
  if (f.contractor && !a.contractors.some((c) => lower(c.name).includes(lower(f.contractor)))) return 'fail';
  if (f.piid_prefix) {
    const p = compact(f.piid_prefix);
    if (!a.contract_numbers.some((n) => compact(n).startsWith(p))) return 'fail';
  }
  if (f.state_name) {
    const scope = f.state_scope ?? 'pop';
    const firmLocations = a.contractors.map((c) => c.location).filter((l): l is string => !!l);
    const checkWork = scope !== 'recipient';
    const checkFirm = scope !== 'pop';
    if (checkWork && mentionsState(a.work_locations, f.state_name)) return 'pass';
    if (checkFirm && firmLocations.some((l) => mentionsState(l, f.state_name!))) return 'pass';
    // The field the scope asks about is not stated: unknown, never counted as "not in this state".
    const firmKnown = a.contractors.length > 0 && firmLocations.length === a.contractors.length;
    const known = (!checkWork || !!a.work_locations?.trim()) && (!checkFirm || firmKnown);
    return known ? 'fail' : 'location_unknown';
  }
  return 'pass';
}

/** Recognised award rows matching the filters, newest first, at most `limit` (default 25, max 50). */
export async function searchAnnouncedAwards(source: DodAwardsSource | null, filters: AnnouncedSearchFilters): Promise<AnnouncedLookup> {
  if (!source) return { state: 'unavailable', reason: 'not_configured' };
  const limit = boundLimit(filters.limit, 25);
  const postFilter = !!(filters.contractor || filters.state_name || filters.piid_prefix);
  const fetchLimit = postFilter ? Math.min(limit * 8, 400) : limit;
  try {
    const rows = await source.search({ ...filters, limit }, fetchLimit);
    let locationUnknown = 0;
    const passed = rows.filter((r) => r.parse_status !== 'unparsed').map(toAnnouncedAward).filter((a) => {
      const r = passesExact(a, filters);
      if (r === 'location_unknown') locationUnknown += 1;
      return r === 'pass';
    });
    const awards = passed.slice(0, limit);
    // Incomplete when the fetch hit its cap (more rows, and more location-unknown rows, may exist: location_unknown is
    // then a lower bound) or when more rows passed than the limit returns.
    const incomplete = (postFilter && rows.length >= fetchLimit) || passed.length > limit;
    const extra = {
      ...(locationUnknown ? { location_unknown: locationUnknown } : {}),
      ...(incomplete ? { complete: false as const } : {}),
    };
    return awards.length ? { state: 'found', awards, ...extra } : { state: 'none_found', ...extra };
  } catch (err) {
    return { state: 'unavailable', reason: reasonOf(err) };
  }
}

/** LIKE-safe substring: wildcards and PostgREST separators removed. */
export const likeSafe = (s: string) => s.replace(/[%_\\*,()"]/g, ' ').replace(/\s+/g, ' ').trim();

/** Supabase (PostgREST) source: production. Read-only. */
export function supabaseDodAwardsSource(client: SupabaseClient): DodAwardsSource {
  const select = `${COLUMNS.join(',')},dod_contract_announcements!inner(announcement_date,status)`;
  const base = () => client.from('dod_contract_awards').select(select).eq('dod_contract_announcements.status', 'accepted');
  const finish = async (q: ReturnType<typeof base>, limit: number): Promise<DodAwardDbRow[]> => {
    const { data, error } = await q
      .order('announcement_date', { ascending: false, nullsFirst: false })
      .order('announcement_id', { ascending: true })
      .order('ordinal', { ascending: true })
      .limit(limit);
    if (error) throw new Error(`${error.code ?? ''} ${error.message}`.trim());
    return ((data ?? []) as unknown as Array<DodAwardDbRow & { dod_contract_announcements?: { announcement_date?: string | null } | null }>)
      .map(({ dod_contract_announcements: ann, ...r }) => ({ ...r, announcement_date: r.announcement_date ?? ann?.announcement_date ?? null }));
  };
  return {
    byContractNumbers: (candidates, limit) => finish(base().neq('parse_status', 'unparsed').overlaps('contract_numbers', candidates), limit),
    search(f, fetchLimit) {
      let q = base().neq('parse_status', 'unparsed');
      if (f.date_from) q = q.gte('announcement_date', f.date_from);
      if (f.date_to) q = q.lte('announcement_date', f.date_to);
      if (typeof f.min_amount === 'number') q = q.gte('amount_usd', f.min_amount);
      // Patterns are this module's own constants ('%AIR FORCE%'): PostgREST spells the wildcard '*'.
      if (f.component_patterns?.length) q = q.or(f.component_patterns.map((p) => `component.ilike."${p.replace(/%/g, '*').replace(/"/g, '')}"`).join(','));
      // Contractor names appear in the award text; the exact contractor match runs after the fetch.
      for (const t of [f.keyword, f.contractor]) if (t && likeSafe(t)) q = q.ilike('raw_text', `%${likeSafe(t)}%`);
      return finish(q, fetchLimit);
    },
  };
}

/** SQL source over any `query(sql, params)` client (PGlite in tests, node-postgres in scripts). Read-only. */
export function sqlDodAwardsSource(db: { query<T>(sql: string, params?: unknown[]): Promise<{ rows: T[] }> }): DodAwardsSource {
  const cols = COLUMNS.filter((c) => c !== 'announcement_date').map((c) => `w.${c}`).join(', ');
  const head = `SELECT ${cols}, COALESCE(w.announcement_date, a.announcement_date) AS announcement_date
    FROM public.dod_contract_awards w JOIN public.dod_contract_announcements a ON a.id = w.announcement_id
    WHERE a.status = 'accepted'`;
  const order = 'ORDER BY COALESCE(w.announcement_date, a.announcement_date) DESC NULLS LAST, w.announcement_id, w.ordinal';
  return {
    async byContractNumbers(candidates, limit) {
      return (await db.query<DodAwardDbRow>(`${head} AND w.parse_status <> 'unparsed' AND w.contract_numbers && $1::text[] ${order} LIMIT $2`, [candidates, limit])).rows;
    },
    async search(f, fetchLimit) {
      const sql = `${head} AND w.parse_status <> 'unparsed'
        AND ($1::date IS NULL OR COALESCE(w.announcement_date, a.announcement_date) >= $1::date)
        AND ($2::date IS NULL OR COALESCE(w.announcement_date, a.announcement_date) <= $2::date)
        AND ($3::numeric IS NULL OR w.amount_usd >= $3::numeric)
        AND ($4::text[] IS NULL OR w.component ILIKE ANY($4::text[]))
        AND ($5::text IS NULL OR EXISTS (SELECT 1 FROM jsonb_array_elements(w.contractors) c WHERE c->>'name' ILIKE $5))
        AND ($6::text IS NULL OR w.raw_text ILIKE $6)
        ${order} LIMIT $7`;
      const like = (s?: string | null) => (s && likeSafe(s) ? `%${likeSafe(s)}%` : null);
      return (await db.query<DodAwardDbRow>(sql, [
        f.date_from || null, f.date_to || null, typeof f.min_amount === 'number' ? f.min_amount : null,
        f.component_patterns?.length ? f.component_patterns : null, like(f.contractor), like(f.keyword), fetchLimit,
      ])).rows;
    },
  };
}

/** The production source, or null when the database is not configured (the lookup then reports `unavailable`). */
export function defaultDodAwardsSource(): DodAwardsSource | null {
  if (!process.env.NEXT_PUBLIC_SUPABASE_URL || !process.env.SUPABASE_SERVICE_ROLE_KEY) return null;
  return supabaseDodAwardsSource(getReadClient());
}

const GENERIC_DOD = /^(?:the\s+)?(?:u\.?s\.?\s+)?(?:department\s+of\s+(?:defense|war)|dep(?:artmen)?t\.?\s+of\s+(?:defense|war)|dod|dow|defense|war\s+department|pentagon|military|armed\s+forces|office\s+of\s+the\s+secretary\s+of\s+defense|osd)$/i;

const COMPONENT_RULES: Array<[RegExp, string[]]> = [
  [/\b(?:dla|defense logistics)\b/i, ['%LOGIS%']],
  [/\b(?:navy|naval|marine corps|usmc|navsea|navair|navsup|navfac|navwar|spawar|military sealift)\b/i, ['%NAVY%', '%MARINE CORPS%']],
  [/\b(?:army|usace|corps of engineers)\b/i, ['%ARMY%']],
  [/\b(?:space force|space development)\b/i, ['%SPACE%']],
  [/\b(?:air force|usaf|afrl|afcec)\b/i, ['%AIR FORCE%']],
  [/\b(?:missile defense|MDA)\b/, ['%MISSILE DEFENSE%']],
  [/\bdarpa\b|advanced research projects/i, ['%ADVANCED RESEARCH%']],
  [/\bdha\b|defense health/i, ['%DEFENSE HEALTH%']],
  [/\bsocom\b|special operations/i, ['%SPECIAL OPERATIONS%']],
  [/\btranscom\b|transportation command/i, ['%TRANSPORTATION COMMAND%', '%TRANSCOM%']],
  [/\bwhs\b|washington headquarters/i, ['%WASHINGTON HEADQUARTER%']],
  [/\bdisa\b|defense information systems/i, ['%INFORMATION SYSTEMS%']],
  [/\bdfas\b|finance and accounting/i, ['%FINANCE AND ACCOUNTING%']],
  [/\bdtra\b|threat reduction/i, ['%THREAT REDUCTION%']],
  [/\bdcsa\b|counterintelligence/i, ['%COUNTERINTELLIGENCE%']],
  [/\bdia\b|defense intelligence/i, ['%DEFENSE INTELLIGENCE%']],
  [/\bdeca\b|commissary/i, ['%COMMISSARY%']],
  [/\bdodea\b|education activity/i, ['%EDUCATION ACTIVITY%']],
  [/\bdcma\b|contract management agency/i, ['%CONTRACT MANAGEMENT%']],
];

/**
 * Which award components an agency phrase covers: `all` for the whole Department (or no agency), a list of ILIKE
 * patterns for a component, or `unmapped` for a Defense name this lookup cannot place (the caller then does not check,
 * rather than showing the whole Department as that agency's awards).
 */
export function componentPatternsForAgency(agency: string | null | undefined): { kind: 'all' } | { kind: 'patterns'; patterns: string[] } | { kind: 'unmapped' } {
  const a = String(agency ?? '').trim();
  if (!a || GENERIC_DOD.test(a)) return { kind: 'all' };
  for (const [re, patterns] of COMPONENT_RULES) if (re.test(a)) return { kind: 'patterns', patterns };
  return { kind: 'unmapped' };
}
