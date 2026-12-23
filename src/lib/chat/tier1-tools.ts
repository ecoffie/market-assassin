/**
 * Mindy Chat v2 — Tier-1 (SHARED PLATFORM) chat tools.
 *
 * Tier 1 = public federal data (PRD-mindy-chat-data-core.md §5a): SAM
 * opportunities + NAICS market vocabulary. Unlike Tier 0, there is NO per-user
 * scoping — this is the same public data every user can already browse in the
 * panels. So these tools take normal query args from the model and are safe to
 * call for anyone.
 *
 * Two tools:
 *   - search_sam_opportunities — live SAM opps via the existing `search_tsv`
 *     FTS (GIN-indexed, migration 20260703). Active + not-yet-closed only.
 *   - get_market_vocabulary — the buyer-words/phrases that win in a NAICS
 *     (naics_vocabulary, 25,252 terms mined from award text). Reuses the
 *     already-shipped src/lib/market/vocabulary lib.
 *
 * (Federal-contact lookup is served in chat by the canonical MCP-registry tool
 * `search_federal_contacts` via runMcpTool — the chat consumes the full MCP
 * tool catalog, so no separate chat-only contacts tool is needed here.)
 *
 * Same no-fabrication contract as Tier 0: an empty result returns an explicit
 * `count: 0 / items: []` so the model has nothing to embellish (Rule #1).
 */

import { getVocabularyForCodes } from '@/lib/market/vocabulary';
import { noticeTextNote, readNoticeText, type NoticeTextStatus } from '@/lib/sam/notice-text-status';
import { newerVersionTexts, type LatestText } from '@/lib/sam/latest-notice-text';
import { canonicalListingKey } from '@/lib/opportunities/canonical-listing';
import { deadlineDay } from '@/lib/sam/notice-identity';
import { normalizeStateCode } from '@/lib/utils/us-states';
import { placeOfPerformanceWinsExpr, performedOutsideRegion } from '@/lib/discovery/apply';

// Structural subset of the Supabase query builder these tools use. Kept minimal
// so tests can pass a stub without importing the real client.
export interface Tier1Db {
  from(table: string): SamQuery;
}
interface SamQuery {
  select(cols: string): SamQuery;
  eq(col: string, val: unknown): SamQuery;
  /** Set-aside filtering matches a CODE against several variants (8(a) = 8A + 8AN). */
  in(col: string, vals: readonly unknown[]): SamQuery;
  gte(col: string, val: unknown): SamQuery;
  ilike(col: string, val: string): SamQuery;
  or(filters: string): SamQuery;
  textSearch(col: string, query: string, opts?: { type?: string }): SamQuery;
  order(col: string, opts: { ascending: boolean; nullsFirst?: boolean }): SamQuery;
  limit(n: number): Promise<{ data: unknown[] | null; error: { message?: string } | null }>;
}

export const TIER1_TOOL_DEFS = [
  {
    type: 'function' as const,
    function: {
      name: 'search_sam_opportunities',
      description:
        'ADVANCED / Open-only: search LIVE SAM.gov solicitations by keyword (optional NAICS / set-aside / state). ' +
        'For the default customer FIND across Open now + Coming back (recompetes) + Coming soon (forecasts), ' +
        'prefer find_opportunities. Use this tool when the user explicitly wants SAM/open notices only. ' +
        'Returns only active, not-yet-closed notices.',
      parameters: {
        type: 'object',
        properties: {
          keyword: {
            type: 'string',
            description: 'Free-text search over opportunity title + description, e.g. "cybersecurity", "janitorial services", "aircraft parts".',
          },
          naics: {
            type: 'string',
            description: 'Optional NAICS to narrow the search: one code or a comma-separated list (OR), e.g. "541512" or "561720,561730"; fewer than 6 digits is a prefix. A value that is not a code returns an error, never an empty result.',
          },
          set_aside: {
            type: 'string',
            description:
              'Optional set-aside filter. Accepts the plain-English program name — "8(a)", "SDVOSB", "WOSB", "EDWOSB", "HUBZone", "Small Business", "Veteran", "Buy Indian", "ISBEE", "IEE", "Local Area" — or a raw SAM code ("8A", "8AN", "SDVOSBC", "SBA"…). A program name matches BOTH its competed and sole-source variants (e.g. "8(a)" → 8A + 8AN). An unrecognized value returns an error listing the valid options, never an empty result.',
          },
          state: {
            type: 'string',
            description: 'Optional state to filter by location — uses the place of performance when the notice states one; only when it is missing does the buying office\'s state count (SAM omits place of performance on many notices). Work performed in another state is never returned. Accepts a 2-letter code ("FL"), a full name ("Florida") or a comma-separated list ("VA,MD,DC", OR). An unrecognized state returns an error instead of searching every state.',
          },
          limit: {
            type: 'number',
            description: 'Optional page size (1–50, default 10). Compact summaries; use offset for the next page.',
          },
          offset: {
            type: 'number',
            description: 'Optional number of compact results to skip (default 0). Pair with has_more.',
          },
        },
        required: ['keyword'],
        additionalProperties: false,
      },
    },
  },
  {
    type: 'function' as const,
    function: {
      name: 'get_market_vocabulary',
      description:
        "Return the distinctive buyer words and phrases that appear in winning contracts for one or more NAICS codes — the language the government actually uses in this market. Call this when the user asks what keywords/terms to search, how buyers describe their market, or how to phrase a capability statement for a NAICS.",
      parameters: {
        type: 'object',
        properties: {
          naics: {
            type: 'array',
            items: { type: 'string' },
            description: 'One or more 6-digit NAICS codes, e.g. ["541512","541519"].',
          },
        },
        required: ['naics'],
        additionalProperties: false,
      },
    },
  },
];

export const TIER1_TOOL_NAMES = new Set(TIER1_TOOL_DEFS.map((t) => t.function.name));

interface SamRow {
  notice_id?: string;
  title?: string;
  department?: string;
  naics_code?: string;
  set_aside_description?: string;
  notice_type?: string;
  response_deadline?: string | null;
  ui_link?: string | null;
  solicitation_number?: string | null;
  pop_state?: string | null;
  pop_city?: string | null;
  pop_country?: string | null;
  office_address?: { state?: string | null } | null;
  points_of_contact?: unknown;
  description?: string | null;
  posted_date?: string | null;
}

type SamVersioned = SamRow & { _version_count?: number; _deadline_conflict?: boolean };

function postedMs(value: string | null | undefined): number {
  if (!value) return Number.NEGATIVE_INFINITY;
  const t = Date.parse(value);
  return Number.isFinite(t) ? t : Number.NEGATIVE_INFINITY;
}

/**
 * One row per solicitation (canonicalListingKey), the LATEST posted version winning, in first-seen order. Step 36
 * (2026-12-21): this search returned 9 uncollapsed CNECTS rows with conflicting deadlines and 4 dredging-MATOC rows,
 * so a model read an older amendment's deadline, or never saw the version that withdrew the notice. The version
 * count and whether the versions' deadline days disagree are kept for the item.
 */
export function collapseSamVersions(rows: SamRow[]): SamVersioned[] {
  const byKey = new Map<string, { row: SamRow; ids: Set<string>; days: Set<string> }>();
  for (const r of rows) {
    const k = canonicalListingKey(r as unknown as Record<string, unknown>) || `${r.title ?? ''}|${r.response_deadline ?? ''}`;
    const id = String(r.notice_id ?? '').trim();
    const day = deadlineDay(r.response_deadline);
    const g = byKey.get(k);
    if (!g) {
      byKey.set(k, { row: r, ids: new Set(id ? [id] : []), days: new Set(day ? [day] : []) });
      continue;
    }
    if (id) g.ids.add(id);
    if (day) g.days.add(day);
    // Compare, never subtract: two undated rows are -Infinity - -Infinity = NaN, which would skip the notice_id tie-break.
    const a = postedMs(r.posted_date);
    const b = postedMs(g.row.posted_date);
    if (a > b || (a === b && String(r.notice_id ?? '').localeCompare(String(g.row.notice_id ?? '')) > 0)) g.row = r;
  }
  return [...byKey.values()].map((g) => (g.ids.size > 1
    ? { ...g.row, _version_count: g.ids.size, _deadline_conflict: g.days.size > 1 }
    : g.row));
}

export interface SamWithdrawn { notice_id: string | null; solicitation: string | null; quote: string; replaced_by: string | null }

/**
 * The notice's own latest words win over its dates (regression case notice-body-overrides-status). A notice whose text
 * says it is no longer valid, canceled or replaced is removed, together with its OLDER versions of the same
 * solicitation number (this search does not collapse versions, and an older version still reads valid). The removed
 * notices are returned so the caller can name them; restricted notices stay, carrying their text.
 */
export function applySamNoticeText<R extends SamRow>(
  rows: R[],
  /**
   * A newer version's text per shown notice_id: it replaces that row's own reading (a newer version may reopen it).
   * `notice_id` is the version the text came from, so a quote is never attributed to a notice that does not contain it.
   */
  overrides: ReadonlyMap<string, { text: NoticeTextStatus; notice_id?: string | null }> = new Map(),
): { rows: Array<R & { _text: NoticeTextStatus }>; withdrawn: SamWithdrawn[] } {
  const withText = rows.map((r) => {
    const o = overrides.get(String(r.notice_id ?? ''));
    return { ...r, _text: o?.text ?? readNoticeText(r.description, r.solicitation_number), _text_from: o?.notice_id ?? r.notice_id ?? null };
  });
  const sol = (v: string | null | undefined) => String(v ?? '').toUpperCase().replace(/[^A-Z0-9]/g, '');
  const ms = (v: string | null | undefined) => { const t = Date.parse(String(v ?? '')); return Number.isFinite(t) ? t : null; };
  const withdrawnRows = withText.filter((r) => r._text.withdrawn);
  // The notice the quote comes from: the newer version that withdrew it, as in find_opportunities (Neon review on #3607).
  const withdrawn: SamWithdrawn[] = withdrawnRows.map((r) => ({
    notice_id: r._text_from,
    solicitation: r.solicitation_number ?? null,
    quote: r._text.findings.find((f) => f.reason !== 'not_a_solicitation')!.quote,
    replaced_by: r._text.findings.find((f) => f.replaced_by)?.replaced_by ?? null,
  }));
  const kept = withText.filter((r) => {
    if (r._text.withdrawn) return false;
    const key = sol(r.solicitation_number);
    if (!key) return true;
    // An older (or undated) version of a solicitation whose later version withdrew it.
    return !withdrawnRows.some((w) => {
      if (sol(w.solicitation_number) !== key) return false;
      const wMs = ms(w.posted_date);
      const rMs = ms(r.posted_date);
      return wMs == null || rMs == null || rMs <= wMs;
    });
  });
  return { rows: kept, withdrawn };
}

const SAM_LIMIT_DEFAULT = 10;
/** Raw rows read at most to fill one page of listings (amendments collapse, withdrawn ones leave). */
const SAM_RAW_WINDOW_MAX = 1000;
const SAM_LIMIT_MAX = 50;

/** Clamp a caller-supplied limit to [1, SAM_LIMIT_MAX], defaulting when absent/invalid. */
function resolveSamLimit(raw: unknown): number {
  const n = typeof raw === 'number' ? raw : Number(raw);
  if (!Number.isFinite(n)) return SAM_LIMIT_DEFAULT;
  return Math.min(SAM_LIMIT_MAX, Math.max(1, Math.floor(n)));
}

function resolveSamOffset(raw: unknown): number {
  const n = typeof raw === 'number' ? raw : Number(raw);
  if (!Number.isFinite(n) || n < 0) return 0;
  return Math.floor(n);
}

/**
 * Build the Tier-1 toolset. `db` is the service-role Supabase client (public
 * data — no user binding). `execute(name, args)` runs the named tool with the
 * model-supplied args (validated per-field; unknown fields ignored).
 */
/**
 * Set-aside filtering. Resolve a caller's term to `set_aside_code` values.
 *
 * WHY THIS EXISTS. The old filter was:
 *
 *     q.ilike('set_aside_description', `%${setAside}%`)
 *
 * and the tool's own description told the model to send "8(a)". SAM writes the
 * COMPETED 8(a) notices as "8a Competed" — no parentheses — and only the
 * sole-source ones as "8(a) Sole Source". So `%8(a)%` silently matched 66 rows
 * and missed all 130 competed ones, and a plain "8(a)" search for a state with
 * only competed notices returned ZERO with no error. Observed live 2026-07-17:
 * Claude asked for 8(a) work near MD, got nothing, and burned three tool calls
 * doubting the API before discovering the token had to be "8A".
 *
 * There is NO single substring that finds all of 8(a) — which is why this maps to
 * the CODE column instead. Codes below are the live distinct values of
 * sam_opportunities.set_aside_code, not a guess. Note `BICiv`'s mixed case: `.in()`
 * is exact.
 *
 * A program name resolves to BOTH variants (competed + sole source) because a user
 * asking for "8(a) opportunities" means both. Raw codes pass through for precision.
 */
const SET_ASIDE_CODES = [
  'SBA', 'SBP', 'NONE', 'SDVOSBC', 'SDVOSBS', 'WOSB', 'WOSBSS', 'EDWOSB',
  '8A', '8AN', 'HZC', 'HZS', 'VSA', 'VSS', 'ISBEE', 'IEE', 'BICiv', 'LAS',
] as const;

/** Plain-English program name → the codes it covers. Keys are normalized (see normSetAside). */
const SET_ASIDE_ALIASES: Record<string, readonly string[]> = {
  '8a': ['8A', '8AN'], // "8(a)", "8a", "8A" — competed AND sole source
  '8acompeted': ['8A'],
  '8asolesource': ['8AN'],
  sdvosb: ['SDVOSBC', 'SDVOSBS'],
  servicedisabledveteranowned: ['SDVOSBC', 'SDVOSBS'],
  wosb: ['WOSB', 'WOSBSS'],
  womenowned: ['WOSB', 'WOSBSS'],
  womenownedsmallbusiness: ['WOSB', 'WOSBSS'],
  edwosb: ['EDWOSB'],
  hubzone: ['HZC', 'HZS'],
  hz: ['HZC', 'HZS'],
  smallbusiness: ['SBA', 'SBP'],
  sb: ['SBA', 'SBP'],
  totalsmallbusiness: ['SBA'],
  partialsmallbusiness: ['SBP'],
  veteran: ['VSA', 'VSS'],
  vosb: ['VSA', 'VSS'],
  buyindian: ['BICiv'],
  isbee: ['ISBEE'],
  indiansmallbusiness: ['ISBEE'],
  iee: ['IEE'],
  localarea: ['LAS'],
  none: ['NONE'],
  nosetaside: ['NONE'],
};

/** "8(a)" / "8A" / "HUB-Zone" → "8a" / "8a" / "hubzone". */
function normSetAside(s: string): string {
  return s.toLowerCase().replace(/[^a-z0-9]/g, '');
}

/** Codes for a caller's term, or null if we don't recognize it (→ actionable error, never a silent zero). */
export function resolveSetAsideCodes(input: string): readonly string[] | null {
  const key = normSetAside(input);
  if (SET_ASIDE_ALIASES[key]) return SET_ASIDE_ALIASES[key];
  const exact = SET_ASIDE_CODES.find((c) => normSetAside(c) === key);
  return exact ? [exact] : null;
}

/** The options we advertise when a caller's term doesn't resolve. */
const SET_ASIDE_HELP =
  '8(a), SDVOSB, WOSB, EDWOSB, HUBZone, Small Business, Veteran, Buy Indian, ISBEE, IEE, Local Area, None — or a raw SAM code (8A, 8AN, SDVOSBC, SBA, HZC…)';

const SEARCH_TOKEN_STOP = new Set(['and', 'the', 'for', 'of', 'with', 'from', 'services', 'service']);

/** Tokens worth a second pass when the full phrase matches nothing. */
export function searchTokens(keyword: string): string[] {
  return keyword
    .split(/\s+/)
    .map((t) => t.trim())
    .filter((t) => t.length >= 3 && !SEARCH_TOKEN_STOP.has(t.toLowerCase()));
}

/**
 * Phrase miss → keep the NARROWEST non-empty token, not the union.
 * Measured 2026-09-16: "PFAS remediation" is 0 (AND). Body "PFAS" is 4 open
 * notices; "remediation" is the wide set. Union would bury the PFAS rows.
 */
export function pickNarrowerTokenHits<T>(hits: Array<{ token: string; rows: T[] }>): { token: string; rows: T[] } | null {
  const nonempty = hits.filter((h) => h.rows.length > 0);
  if (!nonempty.length) return null;
  return nonempty.reduce((best, h) => (h.rows.length < best.rows.length ? h : best));
}

export function makeTier1Tools(db: Tier1Db) {
  async function searchSam(args: { keyword?: unknown; naics?: unknown; set_aside?: unknown; state?: unknown; limit?: unknown; offset?: unknown }): Promise<Record<string, unknown>> {
    const keyword = typeof args?.keyword === 'string' ? args.keyword.trim() : '';
    if (!keyword) return { ok: false, error: 'keyword_required', count: 0, items: [], has_more: false, offset: 0, limit: SAM_LIMIT_DEFAULT };
    // NAICS: one code or a list ("561720,561730" / array). Each 2-6 digits (prefix when < 6).
    // A token that is not a code is an error, never a silent zero (the review found a comma list
    // exact-matched into 0 rows, and Ask Mindy read that as "none").
    const naicsTokens = (Array.isArray(args?.naics) ? args.naics : typeof args?.naics === 'string' ? [args.naics] : [])
      .flatMap((v) => String(v ?? '').split(/[,;\s]+/)).map((t) => t.trim()).filter(Boolean);
    const badNaics = naicsTokens.filter((t) => !/^\d{2,6}$/.test(t));
    if (badNaics.length) {
      return { ok: false, error: 'invalid_naics', message: `"${badNaics.join(', ')}" is not a NAICS code (2 to 6 digits).`, count: 0, items: [] };
    }
    const naicsCodes = Array.from(new Set(naicsTokens));
    const setAside = typeof args?.set_aside === 'string' ? args.set_aside.trim() : '';
    const limit = resolveSamLimit(args?.limit);
    const offset = resolveSamOffset(args?.offset);
    const fetchN = offset + limit + 1;
    // Location: place of performance when stated; the buying office's state only when it is not (SAM omits
    // pop_state on ~64% of rows, so the office fallback keeps coverage without admitting out-of-state work).
    // One state or a list ("VA, MD and DC" / array). An unrecognized state is an error: dropping
    // it would silently search every state and present that as the asked-for location.
    const stateTokens = (Array.isArray(args?.state) ? args.state : typeof args?.state === 'string' ? [args.state] : [])
      .flatMap((v) => String(v ?? '').split(/\s*[,;\/&]\s*|\s+(?:or|and)\s+/i)).map((t) => t.trim()).filter(Boolean);
    const stateCodes = Array.from(new Set(stateTokens.map((t) => normalizeStateCode(t)).filter((c): c is string => !!c)));
    const badStates = stateTokens.filter((t) => !normalizeStateCode(t));
    if (badStates.length) {
      return { ok: false, error: 'unknown_state', message: `"${badStates.join(', ')}" is not a US state or territory we recognize.`, count: 0, items: [] };
    }

    // Active + not-yet-closed. FTS via the GIN-indexed generated tsvector
    // (websearch = supports quoted phrases / OR).
    const todayIso = new Date().toISOString();
    const SELECT_COLS =
      'notice_id, title, department, naics_code, set_aside_description, notice_type, response_deadline, ui_link, solicitation_number, pop_state, pop_city, pop_country, office_address, points_of_contact, description, posted_date';

    // Resolve set-aside BEFORE the fetch so an unrecognized term errors, never
    // returns zero rows (see SET_ASIDE_CODES). "no 8(a) work in Maryland" and "you
    // spelled the filter wrong" must not look identical to the caller.
    let setAsideCodes: readonly string[] | null = null;
    if (setAside) {
      setAsideCodes = resolveSetAsideCodes(setAside);
      if (!setAsideCodes) {
        return {
          ok: false,
          error: 'unknown_set_aside',
          message: `"${setAside}" is not a set-aside we recognize. Valid options: ${SET_ASIDE_HELP}.`,
          count: 0,
          items: [],
        };
      }
    }

    // Shared filter builder so the two relevance passes below apply identical
    // scoping (NAICS / set-aside / state). Only the text match + ordering differ.
    const withFilters = (base: SamQuery): SamQuery => {
      let x = base.eq('active', true).gte('response_deadline', todayIso);
      if (naicsCodes.length === 1) {
        const c = naicsCodes[0];
        x = c.length < 6 ? x.or(`naics_code.like.${c}%`) : x.eq('naics_code', c);
      } else if (naicsCodes.length > 1) {
        x = x.or(naicsCodes.map((c) => (c.length < 6 ? `naics_code.like.${c}%` : `naics_code.eq.${c}`)).join(','));
      }
      if (setAsideCodes) x = x.in('set_aside_code', setAsideCodes);
      if (stateCodes.length) {
        // Same rule as find_opportunities / Ask Mindy (#2076): place of performance wins; the buying office's
        // state counts only when the notice has no place of performance. Two .or() groups AND together:
        // (pop ∈ S OR office ∈ S) AND (pop IS NULL OR pop ∈ S)  ≡  pop ∈ S OR (pop IS NULL AND office ∈ S).
        x = x.or(stateCodes.flatMap((st) => [`pop_state.eq.${st}`, `office_address->>state.eq.${st}`]).join(','));
        x = x.or(placeOfPerformanceWinsExpr(stateCodes)!);
      }
      return x;
    };

    // MINDY-009 (Eric/QA 2026-07-30) — RELEVANCE, not just recency. The tsvector
    // weights title + description EQUALLY, so a phrase buried in a notice's
    // boilerplate ("the Government will conduct market research…" on an ambulance
    // Sources Sought) matched as strongly as a real Market-Research-services notice.
    // Ordering by soonest deadline then floated that boilerplate to the top.
    // Fix: run a TITLE-scoped pass first (the phrase is what the notice is ABOUT),
    // then fill the remainder with body/tsvector matches — de-duped, title hits on
    // top. Migration-free (a durable weighted-tsvector + ts_rank_cd ordering would
    // be strictly better but needs a column rewrite + RPC; this merge captures the
    // bulk of the gain today). ILIKE the trimmed keyword as a phrase; a multi-word
    // keyword still matches the literal phrase in the title (the "market research"
    // case). Body pass still surfaces genuine description-only matches, below title.
    // Fetch `n` raw rows (title pass first, then body; token retry when the phrase found nothing).
    const fetchRaw = async (n: number): Promise<{ rows: SamRow[]; matchedToken: string | null; failed: boolean }> => {
      const seen = new Set<string>();
      const rowKey = (r: SamRow) => r.notice_id || r.solicitation_number || `${r.title ?? ''}|${r.response_deadline ?? ''}`;
      const mergeRows = (parts: SamRow[]): SamRow[] => {
        const out: SamRow[] = [];
        for (const r of parts) {
          const k = rowKey(r);
          if (seen.has(k)) continue;
          // Belt and braces for the database rule above: never return work performed outside the asked states.
          if (performedOutsideRegion(r.pop_state, stateCodes, r.pop_country)) continue;
          seen.add(k);
          out.push(r);
          if (out.length >= n) break;
        }
        return out;
      };
      const titlePass = withFilters(
        db.from('sam_opportunities').select(SELECT_COLS).ilike('title', `%${keyword}%`),
      )
        .order('response_deadline', { ascending: true, nullsFirst: false })
        .limit(n);
      const bodyPass = withFilters(
        db.from('sam_opportunities').select(SELECT_COLS).textSearch('search_tsv', keyword, { type: 'websearch' }),
      )
        .order('response_deadline', { ascending: true, nullsFirst: false })
        .limit(n);
      const [titleRes, bodyRes] = await Promise.all([titlePass, bodyPass]);
      if (titleRes.error && bodyRes.error) return { rows: [], matchedToken: null, failed: true };
      // Title matches first (most relevant), then body-only matches, de-duped.
      const merged = mergeRows([...((titleRes.data || []) as SamRow[]), ...((bodyRes.data || []) as SamRow[])]);
      if (merged.length > 0) return { rows: merged, matchedToken: null, failed: false };
      // Phrase AND returned nothing. A multi-word query like "PFAS remediation"
      // then misses body-only acronym hits. Retry each token; keep the narrower set.
      const tokens = searchTokens(keyword);
      if (tokens.length < 2) return { rows: merged, matchedToken: null, failed: false };
      const hits: Array<{ token: string; rows: SamRow[] }> = [];
      for (const token of tokens) {
        seen.clear();
        const tokenTitle = withFilters(
          db.from('sam_opportunities').select(SELECT_COLS).ilike('title', `%${token}%`),
        ).order('response_deadline', { ascending: true, nullsFirst: false }).limit(n);
        const tokenBody = withFilters(
          db.from('sam_opportunities').select(SELECT_COLS).textSearch('search_tsv', token, { type: 'websearch' }),
        ).order('response_deadline', { ascending: true, nullsFirst: false }).limit(n);
        const [tt, tb] = await Promise.all([tokenTitle, tokenBody]);
        hits.push({
          token,
          rows: mergeRows([...((tt.data || []) as SamRow[]), ...((tb.data || []) as SamRow[])]),
        });
      }
      const best = pickNarrowerTokenHits(hits);
      return best ? { rows: best.rows, matchedToken: best.token, failed: false } : { rows: merged, matchedToken: null, failed: false };
    };

    // Page over LISTINGS, not raw rows (Codex on #3607): amendments of one solicitation collapse into one listing and
    // withdrawn ones leave, so `offset + limit + 1` raw rows can hold fewer listings than the page needs. Widen the raw
    // window until the listings cover offset + limit + 1 (the lookahead), the database runs out, or the cap is hit.
    let rawN = fetchN;
    let fetched = await fetchRaw(rawN);
    if (fetched.failed) {
      return { ok: false, error: 'sam_unavailable', count: 0, items: [] };
    }
    // Every listing's NEWEST version decides before any offset is assigned (Codex rounds 3-4 on #3607): a later version
    // that missed this search can withdraw, restrict or reopen it, and reading it only for the sliced page shifted
    // listings between offsets. One unfiltered read per window, batched (latest-notice-text.ts).
    let reopenChecked = true;
    const assess = async (raw: SamRow[]) => {
      const collapsed = collapseSamVersions(raw);
      const latest = collapsed.length ? await newerVersionTexts(db, collapsed) : { checked: true, byNotice: new Map<string, LatestText>() };
      reopenChecked = latest.checked;
      const overrides = new Map<string, { text: NoticeTextStatus; notice_id?: string | null }>(
        [...latest.byNotice].map(([id, n]) => [id, { text: n.text, notice_id: n.notice_id }]),
      );
      // A failed or cut-off newer-version read leaves each row without one unconfirmed, never decided by its older text
      // (Codex round 8 on #3607). Its own withdrawal still removes it.
      if (!latest.checked) {
        for (const r of collapsed) {
          const id = String(r.notice_id ?? '');
          if (!id || overrides.has(id) || readNoticeText(r.description, r.solicitation_number).withdrawn) continue;
          overrides.set(id, { text: readNoticeText(null, r.solicitation_number) });
        }
      }
      return applySamNoticeText(collapsed, overrides);
    };
    let listings = await assess(fetched.rows);
    let widenFailed = false;
    while (
      listings.rows.length <= offset + limit
      && fetched.rows.length >= rawN
      && rawN < SAM_RAW_WINDOW_MAX
    ) {
      const nextN = Math.min(SAM_RAW_WINDOW_MAX, rawN * 4);
      const wider = await fetchRaw(nextN);
      // A failed widening read is not the end of the matches (Neon review on #3607): keep the window actually read,
      // so more listings may exist, and say the read was cut short.
      if (wider.failed) {
        widenFailed = true;
        break;
      }
      rawN = nextN;
      fetched = wider;
      listings = await assess(fetched.rows);
    }
    const rows = fetched.rows;
    const matchedToken = fetched.matchedToken;
    // The database may hold more rows than were read: more listings may exist past the ones in hand.
    const rawExhausted = rows.length < rawN;
    const withdrawn = listings.withdrawn;
    const shown = listings.rows;
    // Offsets are positions among standing listings, all already assessed on their newest version.
    const pageRows = shown.slice(offset, offset + limit);
    const page = pageRows;
    const withdrawnOut = withdrawn.length
      ? {
          withdrawn_excluded: withdrawn,
          withdrawn_note: `${withdrawn.length} matching notice${withdrawn.length === 1 ? '' : 's'} left out: the latest version's own text says ${withdrawn.length === 1 ? 'it no longer stands' : 'they no longer stand'} (no longer valid, canceled or replaced). Never present ${withdrawn.length === 1 ? 'it' : 'them'} as open.`,
        }
      : {};
    const uncheckedOut = reopenChecked ? {} : { latest_version_unchecked: true, latest_version_note: 'Newer versions of these notices could not be checked: whether any was withdrawn after the version shown is unknown.' };
    // More listings exist past this page when the listings in hand go beyond it, or the database was not read to the
    // end. A newer-version withdrawal on this page never hides that (a page may be shorter, never silently the last).
    // At the raw cap the listings in hand are all that can be read (Codex round 5): offsets past them would re-slice the
    // same capped prefix forever, so paging stops there and says more matches may exist, never "that's all".
    const rawCapped = !rawExhausted && rawN >= SAM_RAW_WINDOW_MAX;
    const hasMore = shown.length > offset + limit || (!rawExhausted && !rawCapped);
    const cappedOut = rawCapped && shown.length <= offset + limit
      ? { window_capped: true, window_note: `Only the first ${SAM_RAW_WINDOW_MAX} matching notices could be read and every listing in them has been shown; more matches may exist past them. Narrow the search (NAICS, state, set-aside or a more specific keyword) to see them.` }
      : widenFailed && shown.length <= offset + limit
        ? { window_partial: true, window_note: 'Reading more matching notices failed: the listings shown are the ones read so far, and more matches may exist. Retry to see them.' }
        : {};
    if (rows.length === 0) {
      // Name EVERY filter that was applied. The old note omitted set_aside, so a
      // zero caused by the set-aside filter read as "nothing exists" — which is
      // how the 8(a) bug stayed invisible.
      return {
        ok: true,
        count: 0,
        items: [],
        has_more: false,
        offset,
        limit,
        note: `No open SAM opportunities matched "${keyword}"${naicsCodes.length ? ` in NAICS ${naicsCodes.join(', ')}` : ''}${
          setAsideCodes ? ` with set-aside ${setAside} (${setAsideCodes.join('/')})` : ''
        }${stateCodes.length ? ` in ${stateCodes.join(', ')} (place of performance, or the buying office when none is stated)` : ''} right now.`,
      };
    }
    if (pageRows.length === 0 && offset > 0) {
      // The listings ran out before this offset (the earlier ones were real, or were withdrawn by their own text).
      return {
        ok: true,
        count: 0,
        items: [],
        has_more: hasMore,
        offset,
        limit,
        note: `No more open notices matched "${keyword}" past offset ${offset}${withdrawn.length ? ' (some matches were left out because their own text says they no longer stand: see withdrawn_excluded)' : ''}.`,
        ...withdrawnOut,
        ...uncheckedOut,
        ...cappedOut,
      };
    }
    if (page.length === 0) {
      // Notices matched, but every one on this page is withdrawn by its own text: not "nothing matched".
      return {
        ok: true,
        count: 0,
        items: [],
        has_more: hasMore,
        offset,
        limit,
        note: `Notices matched "${keyword}", but every one on this page says it no longer stands (see withdrawn_excluded).${hasMore ? ' More matches exist: ask for the next page.' : ''}`,
        ...withdrawnOut,
        ...uncheckedOut,
        ...cappedOut,
      };
    }
    return {
      ok: true,
      count: page.length,
      has_more: hasMore,
      offset,
      limit,
      ...uncheckedOut,
      ...cappedOut,
      ...(matchedToken
        ? {
            matched_token: matchedToken,
            note: `No open notice matched the phrase "${keyword}". These match the narrower term "${matchedToken}" — say that, do not claim the full phrase.`,
          }
        : {}),
      ...withdrawnOut,
      items: page.map((r) => ({
        notice_id: r.notice_id ?? null,
        title: r.title ?? null,
        agency: r.department ?? null,
        naics: r.naics_code ?? null,
        set_aside: r.set_aside_description ?? null,
        type: r.notice_type ?? null,
        deadline: r.response_deadline ?? null,
        solicitation: r.solicitation_number ?? null,
        link: r.ui_link ?? null,
        location: {
          pop_state: r.pop_state ?? null,
          pop_city: r.pop_city ?? null,
          office_state: r.office_address?.state ?? null,
        },
        ...(r.posted_date ? { posted_date: r.posted_date } : {}),
        // Several versions of this solicitation matched; this is the latest. Their deadline days disagree when true.
        ...(r._version_count ? { version_count: r._version_count, deadline_conflict: r._deadline_conflict === true } : {}),
        // FMP who-to-talk rows — search_sam used to omit POCs so contacts never grounded.
        ...(r.points_of_contact != null ? { points_of_contact: r.points_of_contact } : {}),
        // Its own words limit it to existing vehicle holders or one source: real demand, not biddable by the customer.
        ...(r._text.restricted
          ? { not_biddable: true, notice_text: { restricted: true, findings: r._text.findings, note: noticeTextNote(r._text) } }
          : {}),
        // Unreadable text: open by dates is unconfirmed, so never biddable (statusWithNoticeText; Codex round 4 on #3607).
        ...(r._text.state === 'unavailable' ? { notice_text_unavailable: true, not_biddable: true, status: 'unknown' as const } : {}),
      })),
    };
  }

  async function marketVocabulary(args: { naics?: unknown }): Promise<Record<string, unknown>> {
    const raw = Array.isArray(args?.naics) ? args.naics : [];
    const codes = raw.map((c) => String(c ?? '').trim()).filter(Boolean).slice(0, 5);
    if (codes.length === 0) return { ok: false, error: 'naics_required', count: 0, terms: [] };
    const terms = await getVocabularyForCodes(codes, { limit: 30 });
    if (terms.length === 0) {
      return { ok: true, count: 0, terms: [], note: `No market vocabulary is indexed for NAICS ${codes.join(', ')}.` };
    }
    return {
      ok: true,
      naics: codes,
      count: terms.length,
      terms: terms.map((t) => ({ term: t.term, kind: t.kind, awards: t.df })),
    };
  }

  return {
    async execute(name: string, args: Record<string, unknown>): Promise<Record<string, unknown>> {
      switch (name) {
        case 'search_sam_opportunities':
          return searchSam(args || {});
        case 'get_market_vocabulary':
          return marketVocabulary(args || {});
        default:
          return { ok: false, error: `unknown_tool:${name}` };
      }
    },
  };
}
