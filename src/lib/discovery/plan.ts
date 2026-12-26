/**
 * Canonical Mindy Discovery — the query plan.
 *
 * LOCKED PIPELINE (Eric, 2026-09-22):
 *   raw input
 *   → 1 structured intent extraction   (intent.ts — agency · state · set-aside · NAICS · PSC · -exclusions)
 *   → 2 concept classification         (matcher.ts — distinctive | generic, semantic, never by length)
 *   → 3 eligibility                    (matcher.ts — who may be ADMITTED)
 *   → 4 horizon / source policy        (policy.ts — windows, fiscal years; may NARROW, never reinterpret)
 *   → 5 ranking                        (rank.ts — reorders admitted records; never admits)
 *
 * MCP find_opportunities is the governing oracle: interpretation reuses its resolvers
 * (resolveQueryIntent, interpretMarket, retrieval NAICS/PSC, term-of-art NAICS, resolveBuyerIdentity).
 * Horizon implementations consume this plan; none of them re-reads `raw`.
 *
 * A plan is DATA (serializable; golden fixtures lock it). apply.ts turns it into queries.
 * Phase A: NO production consumer calls this yet.
 */
import { resolveQueryIntent, setAsideOrExpr, recompeteSetAsideOrExpr, detectSetAside, SET_ASIDE_CODES, SET_ASIDE_SYNONYMS, RECOMPETE_SET_ASIDE_VALUES, pscToNaicsCodes, type SetAsideKey } from '@/lib/search/query-intent';
import { SET_GROUPS, setAsideFilterCodes } from '@/lib/opportunities/map-data';
import { forecastSetAsideOrExpr, forecastNotReservedOrExpr } from '@/lib/opportunities/forecast-set-aside-filter';
import { classifySetAside, type SetAsideKind } from '@/lib/beginner/labels';
import { termOfArtNaicsCodes } from '@/lib/market/sector-expansions';
import { normalizeStateCode } from '@/lib/utils/us-states';
import { naicsMatchConds } from '@/lib/opportunities/map-filters';
import { interpretMarket, retrievalNaics, retrievalPsc, type MarketInterpretation } from '@/lib/opportunities/market-interpretation';
import { openRetrievalNaics, openRetrievalPsc, pscMatchConds } from '@/lib/opportunities/open-relevance';
import { resolveForecastAgencies } from '@/lib/forecasts/agency-identity';
import { extractStructuredIntent, type StructuredIntent } from './intent';
import { buildTextMatcher, textPredicate, exclusionPredicate, isCodeLike, type Concept, type TextMatcher } from './matcher';
import { resolveBuyer, buyerPredicate, type ResolvedBuyer } from './buyer';
import type { SurfacePolicy } from './policy';

/**
 * Bump whenever the SAME input can admit different records. v3 (2026-11-14, Agent 3): capability lists tier words by
 * corpus frequency (matcher.ts capabilityListTiers) and one-word buyer aliases inside a buyer's own name are pruned
 * (buyer.ts, PR #2045). v4 (2026-11-14, Agent 3): pronouns never admit or pair (matcher.ts PRONOUNS).
 * v5 (2026-11-23, Agent 4 decision — RBA benchmark): compound concepts "highway and bridge" / "heavy civil" are
 * recognized (matcher.ts CONCEPTS, with `implies`), "heavy" / "civil" alone are qualifiers (never admit a list), and a
 * road/bridge phrase resolves to NAICS 237310 + PSC Y1LB/Z1LB/Z2LB instead of all of Construction (market-interpretation.ts).
 * v6 (2026-12-06, #3039): the generic pavement forms of "highway and bridge" (pavement repair, paving, resurfacing…)
 * admit only in a record with no airfield word (matcher.ts CONCEPTS `guarded`), matching Coming back, which leaves
 * airfield work (Y1BD) out; multi-word concept forms share prefixes in the generated regex so Open/Forecast filters
 * stay well below PostgREST/undici URL limits.
 * v7 (2026-12-22, Release Bay, PR #3624): a cabinet-department buyer matches only a column that names that
 * department (buyer.ts DEPARTMENT BOUNDARY), whether the needle says "Department of X" or the bare name the Map's
 * agency presets send ("HOMELAND SECURITY", "VETERANS AFFAIRS", "HEALTH AND HUMAN SERVICES"). The same input now
 * admits fewer rows: U.S. Transportation Command is no longer Transportation, the Office of Homeland Security and
 * Emergency Coordination (USDA) is no longer Homeland Security. "Office of <X>" is never a department wrapper.
 * v8 (2026-12-23, #3613 preview check): a plain-English set-aside ARGUMENT ("Small Business", "HUBZone") resolves to its
 * set-aside key (explicitSetAsideKey). Before, Open sent it to applyMapFilters as a raw SAM code
 * (`set_aside_code.in.(Small Business)`, 0 rows) and Coming back matched SAM text on `set_aside_type`, which holds no
 * USASpending value ("SB-Total"): every FIND with set_aside "Small Business" showed 0 open and 0 coming back. Coming back
 * now matches the normalized recompete values (recompeteSetAsideOrExpr). The Map's group keys and SAM codes keep their
 * Open path; on Coming back and Coming soon they name a category ("SB" -> sb, forecastSetAsideOrExpr), never the
 * letters "%SB%", which admitted SDVOSB and WOSB. "women contracts" / "veteran contracts" name wosb / vosb, and a
 * set_aside value that names no set-aside ("women's health services") filters nothing (Eric 2026-12-23).
 * Outputs, golden plans and replays use this stamp to tell plan semantics apart.
 */
export const DISCOVERY_PLAN_VERSION = 8;
export const PIPELINE = ['structured_intent', 'concept_classification', 'eligibility', 'horizon_policy', 'ranking'] as const;

export const OPEN_TEXT_COLS = ['title', 'description', 'sow_text', 'department', 'solicitation_number'] as const;
export const OPEN_BUYER_COLS = ['department', 'sub_tier'] as const;
/**
 * Recompete text recall. BUY-SIDE columns first: `description` (96% filled) and `psc_description`
 * (99.7%) say what was bought. Measured 2026-09-22 on the 141,468 future rows: `naics_description`
 * is 0% filled, so before this change literal Coming-back recall ran ONLY on the holder's name and
 * the agency's name — "machining" recalled every TYONEK MACHINING AND FABRICATION order (NAICS 334515,
 * a diagnostic test station) and labelled them direct matches. `incumbent_name` stays for recall so
 * the holder lead is not lost, but a holder-name hit is labelled HOLDER_SIGNAL, never DIRECT_MATCH
 * (src/lib/opportunities/match-evidence.ts).
 */
export const RECOMPETE_TEXT_COLS = ['description', 'psc_description', 'naics_description', 'incumbent_name', 'awarding_agency', 'awarding_sub_agency'] as const;
export const RECOMPETE_BUYER_COLS = ['awarding_agency', 'awarding_sub_agency'] as const;
/** Columns for the capability's DIRECT terms (MCP related-market path). `description` is ~0% populated. */
export const RECOMPETE_TERM_COLS = ['incumbent_name', 'naics_description', 'description'] as const;
export const FORECAST_TEXT_COLS = ['title', 'naics_description', 'department', 'description'] as const;

export interface DiscoveryInput {
  query: string;
  /**
   * Explicit buyer(s). MCP sends one string; the Maps agency multi-select sends a list of DISTINCT
   * buyers. Each element resolves independently through resolveBuyer and the buyers are ORed —
   * the same OR the plan already applies between the explicit agency and agencies named in the
   * query text. A single string takes exactly the pre-array code path (golden plans unchanged).
   */
  agency?: string | string[] | null;
  state?: string | null;
  setAside?: string | null;
  /** Advanced overrides (MCP advanced.naics / advanced.psc). */
  naics?: string | null;
  psc?: string | null;
  /**
   * The SURFACE already supplies a positive scope the plan cannot see (a saved search's NAICS or
   * strategy filters, a profile scope). Lets an exclusion-only query ("-computers") be valid there.
   */
  hasSurfaceScope?: boolean;
  /**
   * Company-anchored recall (MCP `uei`): the company's REGISTERED codes, exact. They are UNIONED
   * into the text/taxonomy recall of each horizon — they widen who can be a candidate, never narrow,
   * and never establish a DIRECT match (labels: company_registered_psc / company_registered_naics).
   * Only applied when the query carries a text concept; a structured-only plan already admits the
   * whole scope.
   */
  company?: { naics: string[]; psc: string[] } | null;
}

export type Op =
  | { op: 'or'; expr: string }
  | { op: 'eq'; col: string; val: string }
  | { op: 'is'; col: string; val: null }
  | { op: 'gte'; col: string; val: string }
  | { op: 'lte'; col: string; val: string }
  | { op: 'ilike'; col: string; val: string };

export type PlanStatus = 'ok' | 'needs_positive_scope' | 'needs_refinement';

export interface DiscoveryPlan {
  version: number;
  pipeline: readonly string[];
  raw: string;
  status: PlanStatus;
  /** Human-facing refinement ask when status ≠ ok. Never an empty result presented as market truth. */
  refinement: string | null;
  /** 1 · structured intent */
  intent: StructuredIntent & { residualKind: string };
  /** 2–3 · concepts + eligibility */
  matcher: TextMatcher;
  expansion: {
    capability_kind: MarketInterpretation['capability']['kind'];
    direct: { naics: string[]; psc: string[]; terms: string[] };
    related: { naics: string[]; psc: string[] } | null;
    term_of_art_naics: string[];
  };
  /** Present only when a company anchor widened recall (MCP `uei`). Absent keeps golden plans stable. */
  company?: { naics: string[]; psc: string[] };
  buyers: ResolvedBuyer[];
  states: string[];
  setAsides: string[];
  /** Present only when a set_aside value named no set-aside: its words, used to rank and never to filter. */
  setAsideWords?: Concept[];
  /** Present only when a set_aside value named no set-aside Mindy recognises: the value, so the result can say that
   *  nothing was filtered by it instead of looking filtered. */
  setAsideNotApplied?: string;
  naics: string[];
  psc: string[];
  /** 4 · policy */
  policy: SurfacePolicy;
  horizons: {
    open: { via: string; mapFilters: Record<string, string>; ops: Op[] };
    recompete: { via: string; ops: Op[]; naics: string[] };
    forecast: {
      via: string; forecastFilters: { q: null; naics: string | null; agency: string | null; state: string | null }; ops: Op[];
      /** See ForecastCoverage. 'ok' also covers "no buyer asked for". */
      coverage: ForecastCoverage;
      /** Present only when coverage ≠ 'ok': every requested buyer the forecast horizon cannot measure. */
      coverageGaps?: ForecastCoverageGap[];
    };
  };
  notes: string[];
}

export interface PlanContext {
  today: string;
  fiscalYear: number;
  /**
   * Open-now text columns. Default OPEN_TEXT_COLS. Set ONLY by FIND's timeout retry (find-opportunities.ts
   * queryOpenNow): a long query over sow_text exceeds the statement timeout, so the retry searches fewer columns
   * and says so. Never set on the normal path, so plans (and golden plans) are unchanged.
   */
  openTextCols?: readonly string[];
}

/**
 * Forecast publisher coverage for the requested buyers (Eric, 2026-09-23 — "unavailable ≠ zero").
 *   ok            — every requested buyer resolves to a forecast publisher we hold (or no buyer was asked).
 *                   A 0 here IS a measured zero.
 *   partial       — some buyers are covered, some are not. Counts measure ONLY the covered buyers; the
 *                   missing ones are named in `coverageGaps` and never contribute a zero.
 *   unestablished — no requested buyer is covered. The horizon is UNAVAILABLE: no records, no count.
 */
export type ForecastCoverage = 'ok' | 'partial' | 'unestablished';

/**
 * Why one requested buyer cannot be measured in agency_forecasts. The two reasons stay distinct:
 *   unresolved_publisher        — the name resolves to NO forecast publisher identity at all
 *                                 (NOAA, COMMERCE, HUD, SBA: measured 2026-09-23, 0 rows under any code).
 *   publisher_without_forecasts — a KNOWN identity we hold no forecasts for (FAA, FBI, DLA …); it
 *                                 carries the parent that does publish, for honest copy.
 */
export interface ForecastCoverageGap {
  requested: string;
  reason: 'unresolved_publisher' | 'publisher_without_forecasts';
  label?: string;
  parentWithData?: string;
  note?: string;
}

export function contextFor(now = new Date()): PlanContext {
  const fy = now.getUTCMonth() >= 9 ? now.getUTCFullYear() + 1 : now.getUTCFullYear();
  return { today: now.toISOString().slice(0, 10), fiscalYear: fy };
}

function addMonths(isoDate: string, months: number): string {
  const d = new Date(`${isoDate}T00:00:00Z`);
  d.setUTCMonth(d.getUTCMonth() + months);
  return d.toISOString().slice(0, 10);
}
/**
 * Fail-closed: `<primary key> IS NULL` never matches and is valid for every key TYPE. (A text
 * sentinel like `id.eq.__NONE__` is a 400 on the uuid `agency_forecasts.id` — measured — which a
 * caller would see as an error or, worse, as "unknown", not as an honest empty.)
 */
const NEVER = (pk: string): Op => ({ op: 'is', col: pk, val: null });
const uniq = <T,>(xs: T[]) => [...new Set(xs)];
const split = (s: string | null | undefined) => String(s || '').split(',').map((c) => c.trim()).filter(Boolean);
const esc = (s: string) => s.replace(/[%,()]/g, ' ').trim();

/** The Map's set-aside vocabulary: SET_GROUPS keys, their SAM codes and the frozen legacy 'SDVOSB' key. Built on first
 * use, not at import, so a module that imports the plan never reads map-data while loading. */
let mapSetAsideTokens: Set<string> | null = null;
// Group keys and SAM codes. A written form such as "8(A)" is not a SAM code: it is read in plain English ("8(A)" -> 8a),
// so it reaches every list as 8(a) instead of a code no notice carries.
const MAP_SET_ASIDE_TOKENS = () => (mapSetAsideTokens ??= new Set<string>(['SDVOSB', ...SET_GROUPS.flatMap((g) => [g.key, ...g.codes])].filter((t) => /^[A-Z0-9_]+$/.test(t))));
/** "Other Than Small Business", "Full and Open", "unrestricted": says the buy is NOT reserved, so it is never a key. */
const NOT_RESERVED_RE = /\bother\s+than\s+small\b|\bfull\s*(?:and|&)\s*open\b|\bunrestricted\b|\bno\s+set[\s-]?aside\b/i;

/** The set-aside keys a Map-vocabulary value names (group keys and SAM codes, e.g. "SB" -> sb), for the horizons that have
 *  no SAM codes. A value that names none returns []. */
function mapVocabSetAsideKeys(raw: string): SetAsideKey[] {
  const keys: SetAsideKey[] = [];
  for (const t of raw.split(',').map((x) => x.trim()).filter(Boolean)) {
    // The same expansion Open's applyMapFilters uses, so the legacy "SDVOSB" key names its rows on every list.
    const codes = setAsideFilterCodes(t) ?? [t];
    for (const [k, cs] of Object.entries(SET_ASIDE_CODES)) if (cs.some((c) => codes.includes(c))) keys.push(k as SetAsideKey);
  }
  return uniq(keys) as SetAsideKey[];
}

/**
 * The set-aside key a plain-English set-aside ARGUMENT names ("Small Business" -> sb, "HUBZone" -> hubzone), or null.
 * null keeps the value's pre-v8 path: the Map's own vocabulary (a SET_GROUPS key or SAM code, or a comma list of them)
 * is applyMapFilters' to expand. A value that names no set-aside at all is not a filter (setAsideArgIsFilter).
 */
export function explicitSetAsideKey(raw: string): SetAsideKey | null {
  // branch-tests-ok: each branch is a case in src/lib/discovery/explicit-set-aside.pglite.unit.test.ts
  const t = String(raw || '').trim();
  if (!t) return null;
  const tokens = t.split(',').map((x) => x.trim()).filter(Boolean);
  if (tokens.length && tokens.every((x) => MAP_SET_ASIDE_TOKENS().has(x))) return null;
  if (NOT_RESERVED_RE.test(t)) return null;
  return detectSetAside(t);
}

const uniqConcepts = (cs: Concept[]): Concept[] => cs.filter((c, i) => cs.findIndex((d) => d.label === c.label) === i);

/** A set_aside value as a stored spelling is compared: case, spaces and punctuation do not count, so "SB Total",
 *  "sb_total" and "SB-Total" are the Coming back value "SB-Total". */
const normName = (s: string) => s.toLowerCase().replace(/[^a-z0-9]/g, '');

/** What a set_aside ARGUMENT asks for: a category, the buy NOT being reserved, the Map's own vocabulary (expanded by
 *  applyMapFilters), or nothing Mindy recognises. */
type SetAsideArg =
  | { kind: 'key'; key: SetAsideKey }
  | { kind: 'not_reserved' }
  | { kind: 'map'; value: string }
  | { kind: 'none' };

/** A Map key outside the Map is its category (Eric 2026-12-23: the bare "VOSB" is veteran owned, VOSB + SDVOSB, and
 *  the legacy "SDVOSB" key is service-disabled only). The Map's own boxes keep their meaning on the Map. VSB and
 *  OTHER name no plan category and stay Map values. */
const GROUP_KEY_CATEGORY: Record<string, SetAsideKey | 'not_reserved'> = {
  SB: 'sb', '8A': '8a', WOSB: 'wosb', HZ: 'hubzone', SDVOSB_ONLY: 'sdvosb', SDVOSB: 'sdvosb', VOSB: 'vosb', NONE: 'not_reserved',
};

/** Recompete "no set-aside" value (scripts/enrich-recompete-setaside.ts normalizes "NO SET ASIDE USED." to it). */
export const RECOMPETE_NOT_RESERVED_VALUES = ['Full & Open'];

/** Every set-aside spelling Mindy stores on Coming back, by its normalized form (RECOMPETE_SET_ASIDE_VALUES). Built on
 *  first use. The model copies these from results ("SB-Total", "Indian-SB"): before, they named "none" and filtered
 *  nothing (signed-in run at 8a473bdb4). */
let storedNames: Map<string, SetAsideKey | 'not_reserved'> | null = null;
const STORED_NAMES = () => (storedNames ??= new Map<string, SetAsideKey | 'not_reserved'>([
  ...Object.entries(RECOMPETE_SET_ASIDE_VALUES).flatMap(([k, vs]) => vs.map((v) => [normName(v), k as SetAsideKey] as const)),
  ...RECOMPETE_NOT_RESERVED_VALUES.map((v) => [normName(v), 'not_reserved' as const] as const),
]));

/** Words a set-aside LABEL is made of: the words of every set-aside phrase, Coming back value and Map key, code and label
 *  Mindy holds, plus the acquisition words publishers add ("Set-Aside - Veteran", "Veteran Sole Source"). A value with
 *  any other word ("Veterans Affairs contracts", "women's health services", "Buy American") is not a label. */
const LABEL_QUALIFIERS = ['total', 'partial', 'sole', 'source', 'competitive', 'competed', 'program', 'far', 'with', 'and', 'preference', 'reserves', 'set', 'aside', 'only', 'for', 'the', 'of'];
let labelWords: Set<string> | null = null;
const words = (s: string) => s.toLowerCase().match(/[a-z0-9]+/g) ?? [];
const LABEL_WORDS = () => (labelWords ??= new Set<string>([
  ...SET_ASIDE_SYNONYMS.flatMap((x) => x.phrases.flatMap(words)),
  ...Object.values(RECOMPETE_SET_ASIDE_VALUES).flat().flatMap(words), ...RECOMPETE_NOT_RESERVED_VALUES.flatMap(words),
  ...SET_GROUPS.flatMap((g) => [g.key, g.label, ...g.codes].flatMap(words)),
  ...LABEL_QUALIFIERS,
]));

/** The category of a value made only of set-aside words, read by the labeller behind every set-aside label Mindy shows
 *  (classifySetAside). */
const KIND_CATEGORY: Partial<Record<SetAsideKind, SetAsideKey | 'not_reserved'>> = {
  open: 'not_reserved', sb: 'sb', '8a': '8a', wosb: 'wosb', edwosb: 'edwosb', sdvosb: 'sdvosb', vosb: 'vosb', hubzone: 'hubzone',
};
function labelCategory(t: string): SetAsideKey | 'not_reserved' | null {
  const ws = words(t);
  if (!ws.length || !ws.every((w) => /^\d+$/.test(w) || LABEL_WORDS().has(w))) return null;
  return KIND_CATEGORY[classifySetAside(t)] ?? null;
}

const asArg = (c: SetAsideKey | 'not_reserved'): SetAsideArg => (c === 'not_reserved' ? { kind: 'not_reserved' } : { kind: 'key', key: c });

/**
 * Read a set_aside ARGUMENT. On the Map, its own vocabulary stays a Map value (unchanged). Everywhere else, in order:
 * a Map key names its category; a SAM code (any case) stays an exact Map value; a stored spelling ("SB-Total",
 * "Full & Open") names its category; "Other Than Small Business" / "unrestricted" say the buy is not reserved; plain
 * words ("Small Business", "women contracts") name a key; a label made only of set-aside words ("Set-Aside - Veteran")
 * is read by the canonical labeller. Anything else names no set-aside ({kind:'none'}): it filters nothing and the plan
 * says so (setAsideNotApplied), so a result never looks filtered when it is not.
 */
function readSetAsideArg(raw: string, surface: SurfacePolicy['surface']): SetAsideArg {
  // branch-tests-ok: each branch is a case in src/lib/discovery/stored-set-aside-names.pglite.unit.test.ts
  const t = raw.trim();
  if (!t) return { kind: 'none' };
  const tokens = t.split(',').map((x) => x.trim()).filter(Boolean);
  if (surface === 'maps') {
    if (tokens.every((x) => MAP_SET_ASIDE_TOKENS().has(x))) return { kind: 'map', value: t };
    if (NOT_RESERVED_RE.test(t)) return { kind: 'map', value: t };
    const key = detectSetAside(t);
    return key ? { kind: 'key', key } : { kind: 'none' };
  }
  const up = t.toUpperCase();
  if (GROUP_KEY_CATEGORY[up]) return asArg(GROUP_KEY_CATEGORY[up]);
  const upTokens = tokens.map((x) => x.toUpperCase());
  if (upTokens.every((x) => MAP_SET_ASIDE_TOKENS().has(x))) return { kind: 'map', value: upTokens.join(',') };
  const stored = STORED_NAMES().get(normName(t));
  if (stored) return asArg(stored);
  if (NOT_RESERVED_RE.test(t)) return { kind: 'not_reserved' };
  const key = detectSetAside(t);
  if (key) return { kind: 'key', key };
  const label = labelCategory(t);
  return label ? asArg(label) : { kind: 'none' };
}

/** Not reserved ("Full & Open", "Other Than Small Business", "No set aside used"), on each list. Never a row that says
 *  nothing: absent is not unrestricted (map-data.ts mapSetAside). */
// The Forecast labeller's not-reserved patterns; "no set aside" is anchored at the start ("ecoNOmically ... Set-Aside").
const NOT_RESERVED_DESC = ['no%set%aside%', '%unrestricted%', '%full%and%open%', '%full%open%', '%open%competition%', '%other%than%small%'];
function openNotReservedExpr(): string {
  const codes = (SET_GROUPS.find((g) => g.key === 'NONE')?.codes ?? []).filter((c) => /^[A-Z0-9]+$/.test(c));
  return [
    ...(codes.length ? [`set_aside_code.in.(${codes.map((c) => `"${c}"`).join(',')})`] : []),
    `and(set_aside_code.is.null,or(${NOT_RESERVED_DESC.map((p) => `set_aside_description.ilike.${p}`).join(',')}))`,
  ].join(',');
}
function recompeteNotReservedExpr(): string {
  const inList = RECOMPETE_NOT_RESERVED_VALUES.map((v) => `"${v}"`).join(',');
  return `set_aside_enriched.in.(${inList}),and(set_aside_enriched.is.null,set_aside_type.in.(${inList}))`;
}

/**
 * Plain words name a family, the same on every list (Eric 2026-12-23): women owned = WOSB + EDWOSB, veteran owned =
 * VOSB + SDVOSB. A SAM code or Map value ("EDWOSB", "VSA", "SDVOSBC") stays exact: it never reaches this table.
 */
const PLAIN_FAMILY: Partial<Record<SetAsideKey, SetAsideKey[]>> = { wosb: ['wosb', 'edwosb'], vosb: ['vosb', 'sdvosb'] };
const plainFamily = (k: SetAsideKey): SetAsideKey[] => PLAIN_FAMILY[k] ?? [k];

/** Open: the SAM code decides; the description counts only on a notice with no code ("Veteran-Owned" is inside
 *  "Service-Disabled Veteran-Owned", "Small Business Set-Aside" inside every socio-economic description). */
/** The Map's own SAM-code spellings outside SET_ASIDE_CODES ("SB", "8(A)", "SDVOSB"), by the category the labeller
 *  gives them, so a category on Open holds every code the Map files under it. Codes the labeller cannot place stay out. */
let mapExtraCodes: Partial<Record<SetAsideKey, string[]>> | null = null;
const MAP_EXTRA_CODES = () => (mapExtraCodes ??= (() => {
  const known = new Set(Object.values(SET_ASIDE_CODES).flat());
  const out: Partial<Record<SetAsideKey, string[]>> = {};
  for (const c of SET_GROUPS.flatMap((g) => g.codes)) {
    if (!/[A-Z0-9]/.test(c) || known.has(c)) continue;
    const k = KIND_CATEGORY[classifySetAside(c)];
    if (k && k !== 'not_reserved') (out[k] ??= []).push(c);
  }
  return out;
})());

function openSetAsideCategoryExpr(k: SetAsideKey): string {
  const codes = uniq([...(SET_ASIDE_CODES[k] || []), ...(MAP_EXTRA_CODES()[k] || [])]);
  const text = setAsideOrExpr(k, { textCols: ['set_aside_description'] });
  const parts = [
    ...(codes.length ? [`set_aside_code.in.(${codes.map((c) => `"${c}"`).join(',')})`] : []),
    ...(text ? [`and(set_aside_code.is.null,or(${text}))`] : []),
  ];
  return parts.join(',');
}

/** Coming soon: the same category the Map's Forecast filter uses (codes AND spelled-out names, in the labeller's
 *  order), so "SB" finds "SB", "Small Business" and "Small Business Set Aside - Total" and never "Other Than Small
 *  Business" or a women- or veteran-owned row. A key that filter has no group for keeps its text needles. */
const FORECAST_GROUP_KEY: Partial<Record<SetAsideKey, string>> = { sb: 'SB', wosb: 'WOSB', vosb: 'VOSB', sdvosb: 'SDVOSB_ONLY', '8a': '8A', hubzone: 'HZ' };
function forecastSetAsideCategoryExpr(k: SetAsideKey): string {
  const g = FORECAST_GROUP_KEY[k];
  const expr = (g && forecastSetAsideOrExpr(g)) || setAsideOrExpr(k, { textCols: ['set_aside_type'] });
  // The Forecast WOSB box also holds EDWOSB spellings. A SAM code such as "WOSBSS" names WOSB alone; the women-owned
  // family (plainFamily) adds the EDWOSB rows back through its own key.
  if (k === 'wosb' && g) return `and(${expr},not.or(${setAsideOrExpr('edwosb', { textCols: ['set_aside_type'] })}))`;
  return expr;
}

export function buildDiscoveryPlan(input: DiscoveryInput, policy: SurfacePolicy, ctx: PlanContext = contextFor()): DiscoveryPlan {
  const raw = String(input.query || '').trim();
  const notes: string[] = [];

  // ── 1 · STRUCTURED INTENT ───────────────────────────────────────────────────────────────
  // A bare code/set-aside token ("541320", "R408", "8a") is owned by resolveQueryIntent, as today.
  // A fully "quoted" query is an explicit literal request — nothing inside it is reinterpreted.
  const bare = isCodeLike(raw) ? resolveQueryIntent(raw) : null;
  const quoted = /^["“].+["”]$/.test(raw);
  const empty: StructuredIntent = { agencies: [], states: [], setAsides: [], naics: [], psc: [], exclusions: [], horizonHint: null, stripped: [], residual: '' };
  const si: StructuredIntent = bare && bare.kind !== 'keyword' ? empty
    : quoted ? { ...empty, residual: raw }
    : extractStructuredIntent(raw);
  if (bare?.kind === 'naics') si.naics.push(...(bare.naics || []));
  if (bare?.kind === 'psc' && bare.psc) si.psc.push(bare.psc);
  if (bare?.kind === 'setAside' && bare.setAside) si.setAsides.push(bare.setAside);
  // A residual that is itself only a set-aside/code (rare after extraction) resolves the same way.
  const residualIntent = quoted ? { kind: 'keyword' as const } : si.residual ? resolveQueryIntent(si.residual) : { kind: 'empty' as const };
  if (residualIntent.kind === 'setAside' && residualIntent.setAside) si.setAsides.push(residualIntent.setAside);
  if (residualIntent.kind === 'naics') si.naics.push(...(residualIntent.naics || []));
  if (residualIntent.kind === 'psc' && residualIntent.psc) si.psc.push(residualIntent.psc);
  const keywordText = residualIntent.kind === 'keyword' ? si.residual : '';

  const explicitAgencies = Array.isArray(input.agency)
    ? input.agency.map((a) => String(a ?? '').trim()).filter(Boolean)
    : input.agency ? [String(input.agency).trim()] : [];
  const buyers = uniq([...explicitAgencies, ...si.agencies.map((a) => a.resolveAs)]).map(resolveBuyer);
  const states = uniq([
    ...(input.state ? split(input.state).map((s) => normalizeStateCode(s) || s.toUpperCase()) : []),
    ...si.states,
  ]);
  // Set-asides the QUERY TEXT named ("8a janitorial") and the one an explicit set-aside argument names in plain English
  // (MCP `set_aside: "Small Business"`). Every list reads both as the same category (plainFamily + the per-list category exprs).
  const textSetAsides = uniq(si.setAsides) as SetAsideKey[];
  const rawSetAside = String(input.setAside ?? '').trim();
  // The set_aside argument: a category (explicitSetAside), the buy not being reserved, or the Map's own vocabulary
  // (setAsideArg, expanded by applyMapFilters on Open). A value Mindy does not recognise filters nothing, and the plan
  // says so: its words rank results (as required words, "Buy American" would empty Open) and setAsideNotApplied
  // carries it, so a result never reads as filtered when it is not (signed-in run at 8a473bdb4: "SB-Total").
  const arg = readSetAsideArg(rawSetAside, policy.surface);
  const explicitSetAside: SetAsideKey | null = arg.kind === 'key' ? arg.key : null;
  const notReserved = arg.kind === 'not_reserved';
  const setAsideArg = arg.kind === 'map' ? arg.value : '';
  const setAsideNotApplied = rawSetAside && arg.kind === 'none' ? rawSetAside : '';
  const setAsideWords = setAsideNotApplied
    ? uniqConcepts(buildTextMatcher(rawSetAside).alternatives.flatMap((a) => [...a.eligible, ...a.rankOnly]))
    : [];
  if (setAsideNotApplied) notes.push(`set_aside "${rawSetAside}" was not used as a set-aside (it names none): its words rank results, they filter nothing`);
  const setAsides = uniq([...textSetAsides, ...(explicitSetAside ? [explicitSetAside] : [])]) as SetAsideKey[];
  // Explicit NAICS/PSC (surface filter or MCP advanced.*) and codes the QUERY names are two separate
  // constraints — they AND, exactly as today's applyMapFilters(search) AND naics filter do.
  const inputNaics = uniq(split(input.naics));
  const queryNaics = uniq(si.naics);
  const naics = uniq([...inputNaics, ...queryNaics]);
  const psc = uniq([...split(input.psc), ...si.psc]);

  // ── 2–3 · CONCEPTS + ELIGIBILITY (MCP taxonomy + the one lexical matcher) ─────────────────
  const market = interpretMarket(keywordText, null);
  const cap = market.capability;
  const matcher = buildTextMatcher(keywordText, si.exclusions.map((e) => e.term));
  const toaNaics = keywordText ? termOfArtNaicsCodes(keywordText) || [] : [];
  const lexicalPositive = matcher.mode !== 'none';
  // Company codes are exact (a registered NAICS/PSC is a specific code, never a family prefix).
  const company = input.company && (input.company.naics.length || input.company.psc.length)
    ? { naics: uniq(input.company.naics.map((c) => c.trim()).filter((c) => /^\d{6}$/.test(c))), psc: uniq(input.company.psc.map((c) => c.trim().toUpperCase()).filter(Boolean)) }
    : null;
  const companyConds = company && lexicalPositive
    ? [...company.naics.map((c) => `naics_code.eq.${c}`), ...company.psc.map((c) => `psc_code.eq.${c}`)]
    : [];
  if (company && !lexicalPositive) notes.push('company: registered codes not applied (no text concept — the structured scope already admits every row)');

  // Positive anchor: something must say WHAT market, not only what to leave out.
  const anchored = lexicalPositive || naics.length > 0 || psc.length > 0 || setAsides.length > 0 || buyers.length > 0
    || states.length > 0 || !!setAsideArg || notReserved || !!input.hasSurfaceScope;
  let status: PlanStatus = 'ok';
  let refinement: string | null = null;
  if (raw && !anchored) {
    if (matcher.excluded.length) {
      status = 'needs_positive_scope';
      refinement = `"${raw}" only says what to leave out. Add what you do sell (a capability, NAICS, agency or state) — excluding one word from the whole federal market is not a search.`;
    } else {
      status = 'needs_refinement';
      refinement = `Nothing in "${raw}" names a capability, agency, location or code. Try the work you do (e.g. "janitorial") or a buyer (e.g. "USDA").`;
    }
  }
  const blocked = status !== 'ok';
  if (matcher.alternatives.some((a) => a.shape === 'capability_list')) notes.push('capability_list: any distinctive concept admits; generic concepts rank only');
  if (si.stripped.length) notes.push(`stripped: ${si.stripped.join(', ')}`);
  if (si.horizonHint) notes.push(`horizon_hint: ${si.horizonHint} (surfaces decide; plans stay multi-horizon)`);

  const buyerOpen = buyerPredicate(buyers, OPEN_BUYER_COLS);
  const buyerRecompete = buyerPredicate(buyers, RECOMPETE_BUYER_COLS);

  // ── OPEN ─────────────────────────────────────────────────────────────────────────────────
  const mapFilters: Record<string, string> = { status: 'active' };
  if (states.length) mapFilters.state = states.join(',');
  if (inputNaics.length) mapFilters.naics = inputNaics.join(',');
  if (psc.length) mapFilters.psc = psc.join(',');
  // The Map's own vocabulary (group keys / SAM codes) stays a map filter; a plain-English set-aside is a key (below).
  if (setAsideArg && !explicitSetAside) mapFilters.setAside = setAsideArg;
  if (policy.open.closingDays) mapFilters.closingDays = String(policy.open.closingDays);
  if (policy.open.postedDays) mapFilters.postedDays = String(policy.open.postedDays);
  if (policy.open.hideCommodity) mapFilters.hideCommodity = '1';
  const oOps: Op[] = [];
  let oVia = 'structured_only';
  if (queryNaics.length) oOps.push({ op: 'or', expr: naicsMatchConds(queryNaics).join(',') });
  if (lexicalPositive) {
    const tn = openRetrievalNaics(cap);
    const tp = openRetrievalPsc(cap);
    const parts = [textPredicate(matcher, ctx.openTextCols ?? OPEN_TEXT_COLS), ...naicsMatchConds(tn), ...pscMatchConds(tp), ...companyConds].filter(Boolean) as string[];
    oOps.push({ op: 'or', expr: parts.join(',') || 'notice_id.is.null' });
    oVia = tn.length || tp.length ? 'text_or_taxonomy' : 'text';
    if (companyConds.length) oVia += '_or_company_codes';
  }
  const oEx = exclusionPredicate(matcher, ctx.openTextCols ?? OPEN_TEXT_COLS);
  if (oEx) oOps.push({ op: 'or', expr: oEx });
  if (buyerOpen) oOps.push({ op: 'or', expr: buyerOpen });
  for (const k of setAsides) oOps.push({ op: 'or', expr: plainFamily(k).map(openSetAsideCategoryExpr).filter(Boolean).join(',') || 'notice_id.is.null' });
  if (notReserved) oOps.push({ op: 'or', expr: openNotReservedExpr() });
  if (blocked) oOps.splice(0, oOps.length, NEVER('notice_id'));

  // ── RECOMPETE (MCP queryComingBack) ─────────────────────────────────────────────────────
  const rOps: Op[] = [
    { op: 'is', col: 'quality_flag', val: null },
    { op: 'gte', col: 'period_of_performance_current_end', val: ctx.today },
  ];
  if (policy.recompete.windowMonths != null) rOps.push({ op: 'lte', col: 'period_of_performance_current_end', val: addMonths(ctx.today, policy.recompete.windowMonths) });
  let rVia = 'structured_only';
  let rNaics = [...naics];
  if (inputNaics.length) rOps.push({ op: 'or', expr: naicsMatchConds(inputNaics).join(',') });
  if (queryNaics.length) rOps.push({ op: 'or', expr: naicsMatchConds(queryNaics).join(',') });
  const pscNaics: string[] = [];
  for (const p of psc) { const xw = pscToNaicsCodes(p); if (xw.length) pscNaics.push(...xw); else notes.push(`recompete: psc ${p} has no NAICS crosswalk (psc_code ~empty on recompete)`); }
  if (pscNaics.length) { rOps.push({ op: 'or', expr: naicsMatchConds(uniq(pscNaics)).join(',') }); rNaics.push(...pscNaics); }
  rNaics = uniq(rNaics);
  if (lexicalPositive) {
    const capOr: string[] = [];
    let capNaics: string[] = [];
    if (retrievalNaics(cap).length) {
      rVia = 'industry_preset';
      capNaics = retrievalNaics(cap);
      if (!psc.length) for (const p of retrievalPsc(cap)) capOr.push(`psc_code.eq.${p}`);
      // Cyber only: its related IT family needs the direct terms as a text path. An industry preset's
      // related family is retrieved by code alone, as it was before the direct/related split.
      if (cap.related_market && cap.kind === 'cyber_with_related_it') {
        for (const t of cap.direct.terms) {
          const e = textPredicate(buildTextMatcher(`"${t}"`), RECOMPETE_TERM_COLS);
          if (e) capOr.push(e);
        }
      }
    } else if (toaNaics.length) {
      rVia = 'term_of_art';
      capNaics = toaNaics;
    } else {
      rVia = 'text';
      capOr.push(textPredicate(matcher, RECOMPETE_TEXT_COLS) || '');
    }
    const expr = [...naicsMatchConds(capNaics), ...capOr.filter(Boolean), ...companyConds].join(',');
    rOps.push({ op: 'or', expr: expr || 'contract_id.is.null' });
    if (companyConds.length) rVia += '_or_company_codes';
    rNaics = uniq([...rNaics, ...capNaics]);
  }
  const rEx = exclusionPredicate(matcher, RECOMPETE_TEXT_COLS);
  if (rEx) rOps.push({ op: 'or', expr: rEx });
  if (buyerRecompete) rOps.push({ op: 'or', expr: buyerRecompete });
  for (const k of setAsides) rOps.push({ op: 'or', expr: plainFamily(k).map((f) => recompeteSetAsideOrExpr(f)).filter(Boolean).join(',') || 'contract_id.is.null' });
  // A Map value ("SB", "VSA") is an exact category, not letters to find ("%SB%" admitted SDVOSB and WOSB rows). It ANDs
  // with a set-aside the question names ("8a IT" + "SB"): an explicit argument is never dropped.
  const mapKeys = setAsideArg && !explicitSetAside ? mapVocabSetAsideKeys(setAsideArg) : [];
  if (mapKeys.length) rOps.push({ op: 'or', expr: mapKeys.map((k) => recompeteSetAsideOrExpr(k)).filter(Boolean).join(',') || 'contract_id.is.null' });
  else if (setAsideArg && !explicitSetAside) rOps.push({ op: 'ilike', col: 'set_aside_type', val: `%${esc(setAsideArg)}%` });
  if (notReserved) rOps.push({ op: 'or', expr: recompeteNotReservedExpr() });
  if (states.length) rOps.push({ op: 'or', expr: states.map((s) => `place_of_performance_state.eq.${s}`).join(',') });
  if (blocked) rOps.splice(0, rOps.length, NEVER('contract_id'));

  // ── FORECAST (MCP queryComingSoon; text from the one matcher) ────────────────────────────
  const fOps: Op[] = [];
  let fVia = 'structured_only';
  let fNaics = inputNaics.length ? inputNaics.join(',') : null;
  if (queryNaics.length) fOps.push({ op: 'or', expr: naicsMatchConds(queryNaics).join(',') });
  if (!fNaics && psc.length) { const xw = uniq(psc.flatMap((p) => pscToNaicsCodes(p))); if (xw.length) fNaics = xw.join(','); }
  if (lexicalPositive) {
    fVia = 'text';
    // agency_forecasts carries naics_code but no psc_code — only registered NAICS widen Coming soon.
    const fCompany = company ? company.naics.map((c) => `naics_code.eq.${c}`) : [];
    fOps.push({ op: 'or', expr: [textPredicate(matcher, FORECAST_TEXT_COLS), ...fCompany].filter(Boolean).join(',') || 'id.is.null' });
    if (fCompany.length) fVia = 'text_or_company_naics';
  }
  const fEx = exclusionPredicate(matcher, FORECAST_TEXT_COLS);
  if (fEx) fOps.push({ op: 'or', expr: fEx });
  // The same category as Open and Coming back, for the question's words and a plain-English argument alike.
  for (const k of setAsides) fOps.push({ op: 'or', expr: plainFamily(k).map(forecastSetAsideCategoryExpr).filter(Boolean).join(',') || 'id.is.null' });
  if (setAsideArg && !explicitSetAside) {
    const fMapExpr = forecastSetAsideOrExpr(setAsideArg)
      || mapKeys.map(forecastSetAsideCategoryExpr).filter(Boolean).join(',');
    if (fMapExpr) fOps.push({ op: 'or', expr: fMapExpr });
    else fOps.push({ op: 'ilike', col: 'set_aside_type', val: `%${esc(setAsideArg)}%` });
  }
  if (notReserved) fOps.push({ op: 'or', expr: forecastNotReservedOrExpr() });
  if (!policy.forecast.includePastFiscalYears) {
    const future: string[] = [];
    for (let y = ctx.fiscalYear; y <= ctx.fiscalYear + 15; y++) future.push(`fiscal_year.ilike.%${y}%`);
    fOps.push({ op: 'or', expr: `fiscal_year.is.null,${future.join(',')}` });
  }
  // Publisher coverage is decided PER BUYER. A buyer is covered when it resolves to at least one
  // publisher code or child anchor we hold. An unresolved fragment inside a covered buyer ("STATE,
  // DEPARTMENT" → STATE) is not a missing publisher. The OR across covered buyers is unchanged; an
  // uncovered buyer is removed from the filter rather than left to the text fallback, because
  // `department` only ever holds the names of publishers we already hold (measured 2026-09-23) — the
  // fallback could return 0 (a fabricated zero) or another publisher's rows, never this buyer's.
  const covered: string[] = [];
  const coverageGaps: ForecastCoverageGap[] = [];
  for (const b of buyers) {
    const fr = resolveForecastAgencies(b.requested);
    if (fr.empty || fr.codes.length || fr.children.length) { covered.push(b.requested); continue; }
    const id = fr.identities[0];
    coverageGaps.push(id
      ? { requested: b.requested, reason: 'publisher_without_forecasts', label: id.label, ...(id.parentWithData ? { parentWithData: id.parentWithData } : {}), ...(id.note ? { note: id.note } : {}) }
      : { requested: b.requested, reason: 'unresolved_publisher' });
  }
  const coverage: ForecastCoverage = !coverageGaps.length ? 'ok' : covered.length ? 'partial' : 'unestablished';
  const forecastAgency = covered.length ? covered.join('|') : null;
  // No covered buyer: the horizon is unavailable — fail closed, never the unfiltered corpus.
  if (blocked || coverage === 'unestablished') fOps.splice(0, fOps.length, NEVER('id'));

  return {
    version: DISCOVERY_PLAN_VERSION,
    pipeline: PIPELINE,
    raw,
    status,
    refinement,
    intent: { ...si, residualKind: residualIntent.kind },
    matcher,
    expansion: {
      capability_kind: cap.kind,
      direct: { naics: [...cap.direct.naics], psc: [...cap.direct.psc], terms: [...cap.direct.terms] },
      related: cap.related_market ? { naics: [...cap.related_market.naics], psc: [...cap.related_market.psc] } : null,
      term_of_art_naics: toaNaics,
    },
    ...(company && lexicalPositive ? { company } : {}),
    buyers,
    states,
    setAsides,
    ...(setAsideWords.length ? { setAsideWords } : {}),
    ...(setAsideNotApplied ? { setAsideNotApplied } : {}),
    naics,
    psc,
    policy,
    horizons: {
      open: { via: blocked ? status : oVia, mapFilters, ops: oOps },
      recompete: { via: blocked ? status : rVia, ops: rOps, naics: rNaics },
      forecast: {
        via: blocked ? status : coverage === 'unestablished' ? 'coverage_unestablished' : fVia,
        forecastFilters: { q: null, naics: fNaics, agency: forecastAgency, state: states.length ? states.join(',') : null },
        ops: fOps, coverage, ...(coverageGaps.length ? { coverageGaps } : {}),
      },
    },
    notes,
  };
}
