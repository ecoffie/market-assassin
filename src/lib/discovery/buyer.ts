/**
 * Buyer (agency) predicate — WHOLE-TERM identity matching, never substrings.
 *
 * Measured 2026-09-22: MCP `find_opportunities(agency:"USDA")` returned 4,901 Open notices against
 * 222 real USDA notices. resolveBuyerIdentity('USDA') emits the sibling alias `AG`, and the shared
 * agencyOrExpr matches every needle as `%needle%` ILIKE — so `AG` matched "Defense Logistics
 * AGency", DISA, DHA, FEMA. 140 of 457 alias keys carry a ≤3-letter sibling (VETERANS→VA matches
 * NAVAL / NEVADA; EDUCATION→ED). The alias table is fine; the MATCH was wrong.
 *
 * Rule: each needle is reduced to its identity words (dropping "department", "of", "the", …) and a
 * column matches the needle only if EVERY identity word appears as a whole word. Word order is free
 * because SAM writes "AGRICULTURE, DEPARTMENT OF" where USASpending writes "Department of
 * Agriculture". A needle with no identity words left is dropped (it could only match everything).
 */
import aliasData from '@/data/agency-aliases.json';
import { resolveBuyerIdentity } from '@/lib/opportunities/market-interpretation';
import { imatchClause } from './matcher';

const NON_IDENTITY = new Set(['department', 'dept', 'of', 'the', 'and', 'u', 's', 'us', 'for', 'office']);
/**
 * Words a DEPARTMENT column may carry besides the department's own identity words ("United States
 * Department of Agriculture", "TRANSPORTATION, DEPARTMENT OF"). Deliberately NOT NON_IDENTITY: "office"
 * and "for" are real agency words, so "Office of Homeland Security and Emergency Coordination" (USDA) is
 * not the Department of Homeland Security. "united"/"states" are safe here because a column still has to
 * hold a department's identity word, and anything else in it is refused ("United States Mint", "U.S. Secret
 * Service", "United States Postal Service" each keep a word that is not the department's).
 */
const DEPT_WRAPPER = new Set(['department', 'dept', 'of', 'the', 'and', 'u', 's', 'us', 'united', 'states']);

export interface ResolvedBuyer {
  requested: string;
  canonical: string | null;
  kind: string;
  /** Needles after resolution (MCP's alias normalization). */
  needles: string[];
  /** Identity word-sets actually matched (one set per needle, ANDed within, ORed across). */
  identity: string[][];
  /**
   * Keys (sorted words, space-joined) of identity sets that name a DEPARTMENT ("Department of
   * Transportation" → "transportation"). Such a set matches a column only when the column names that
   * department and nothing else; see DEPARTMENT BOUNDARY below.
   */
  anchored?: string[];
  /** The department names behind `anchored`, as phrases ("health and human services"); matched by exact spelling (departmentSpellings). */
  departmentNames?: string[];
}

/**
 * DEPARTMENT BOUNDARY (Release Bay, 2026-12-22). "Department of Transportation" reduces to the single
 * identity word "transportation", and a whole-word match on it admitted every agency whose name merely
 * contains the word: U.S. Transportation Command (DoD) for Transportation, the DoD Education Activity for
 * Education, FERC for Energy, the NLRB for Labor. A set that came from a department needle (the full
 * "Department of X" form or the bare cabinet name, DEPARTMENT_KEYS) therefore matches a column only when
 * the column's identity words are EXACTLY that set (word order free, the DEPT_WRAPPER words and
 * parentheticals ignored): "TRANSPORTATION, DEPARTMENT OF" yes, "US TRANSPORTATION
 * COMMAND" no. The department's own sub-agencies still match through the row's department column
 * (JUSTICE, DEPARTMENT OF / OFFICE OF JUSTICE PROGRAMS). Same anchored rule as the alert boundary
 * (src/lib/alerts/agency-match.ts).
 */
const DEPARTMENT_FORM = /\b(department|dept)\b/i;
/**
 * The military departments are NOT anchored. They sit below DoD, and their own commands are listed as
 * sibling sub-agencies that carry the service's word: "Army Corps of Engineers Civil Works", "Navy Field
 * Offices" (USAspending award agencies, measured 2026-12-22). Anchoring them dropped that real work.
 */
const MILITARY_DEPARTMENT = /\b(army|navy|air\s+force)\b/i;
const setKey = (w: string[]) => [...new Set(w)].sort().join(' ');

const tokenize = (text: string) => text.replace(/[^a-z0-9_\s]/g, ' ').split(/\s+/).filter(Boolean);

/**
 * Words OUTSIDE closed parentheticals. `_` is a word character, exactly as it is for Postgres `\m`/`\M` and JS
 * `\b`: "TRANSPORTATION_DEPARTMENT" is ONE word in both engines (the plain word clauses use the same
 * separator class). An unclosed "(" is a separator, never the start of a parenthetical.
 */
function textWords(text: string): string[] {
  return tokenize(String(text || '').toLowerCase().replace(/\([^)]*\)/g, ' '));
}

function identityWords(needle: string): string[] {
  return textWords(needle).filter((w) => !NON_IDENTITY.has(w));
}

/**
 * Identity sets of the cabinet departments, from the canonical names in agency-aliases.json. A needle is
 * a department whether it says "Department of Homeland Security" or just "HOMELAND SECURITY" (the Map's
 * agency presets send the bare form: 'HOMELAND SECURITY', 'VETERANS AFFAIRS', 'HEALTH AND HUMAN SERVICES').
 * Derived, not listed, so a department added to the alias table is anchored on every surface at once.
 */
const DEPARTMENT_KEYS = new Set(
  [...new Set(Object.values((aliasData as { aliases?: Record<string, string> }).aliases || {}))]
    .filter((v) => DEPARTMENT_FORM.test(v) && !MILITARY_DEPARTMENT.test(v))
    .map((v) => setKey(identityWords(v)))
    .filter(Boolean),
);
/**
 * A needle is a department only when its identity IS one of the executive departments above. Saying
 * "Department" is not enough: "Department of Defense Education Activity" (DoDEA) is a DoD component, and
 * anchoring it to department spellings dropped its own "DEPT OF DEFENSE EDUCATION ACTIVITY (DODEA)" rows
 * (Codex P2 on #3624). Other agencies keep whole-word matching.
 */
const isDepartmentNeedle = (n: string) => !MILITARY_DEPARTMENT.test(n) && DEPARTMENT_KEYS.has(setKey(identityWords(n)));
/** The executive departments the boundary anchors (tests pin this at the 15). */
export const ANCHORED_DEPARTMENT_KEYS: ReadonlySet<string> = DEPARTMENT_KEYS;

/**
 * "Department of the Interior" / "INTERIOR, DEPARTMENT OF THE" → "the interior"; "HOMELAND SECURITY" → "homeland
 * security". A leading "the " is kept when the department is written with it: production spells those two
 * departments with THE ("INTERIOR, DEPARTMENT OF THE", "Department of the Treasury").
 */
function departmentName(needle: string): string {
  const t = textWords(needle);
  let a = 0, b = t.length;
  while (a < b && DEPT_WRAPPER.has(t[a]) && t[a] !== 'and') a++;
  while (b > a && DEPT_WRAPPER.has(t[b - 1]) && t[b - 1] !== 'and') b--;
  const name = t.slice(a, b).filter((w, i, all) => w !== all[i - 1]).join(' ');
  const the = (a > 0 && t[a - 1] === 'the') || (b < t.length && t[t.length - 1] === 'the');
  return name ? `${the ? 'the ' : ''}${name}` : '';
}

/**
 * Executive department identity → its canonical name phrase, read from the alias table's canonical values
 * ("health human services" → "health and human services", "interior" → "the interior"). A recognized
 * department is ALWAYS spelled from this, never from the customer's wording: rebuilding it from the input
 * lost the article ("Department of Interior", Codex P2 on #3624) and the "and" ("Department of Health &
 * Human Services", Codex P2 #3), and each miss excluded the department's own records.
 */
const CANONICAL_DEPARTMENT_NAME = new Map(
  [...new Set(Object.values((aliasData as { aliases?: Record<string, string> }).aliases || {}))]
    .filter((v) => DEPARTMENT_FORM.test(v) && !MILITARY_DEPARTMENT.test(v))
    .map((v) => [setKey(identityWords(v)), departmentName(v)] as const)
    .filter(([k, n]) => k && n),
);

export function resolveBuyer(requested: string): ResolvedBuyer {
  const b = resolveBuyerIdentity(requested);
  const needles = b.needles.length ? b.needles : [requested];
  const seen = new Set<string>();
  const identity: string[][] = [];
  const anchored = new Set<string>();
  const names = new Set<string>();
  for (const n of needles) {
    const w = identityWords(n);
    const k = setKey(w);
    if (w.length && isDepartmentNeedle(n)) {
      anchored.add(k);
      const name = CANONICAL_DEPARTMENT_NAME.get(k);
      if (name) names.add(name);
    }
    if (!w.length || seen.has(k)) continue;
    seen.add(k);
    identity.push(w);
  }
  const kept = pruneSubsumedSingles(identity);
  const anchoredKeys = kept.map(setKey).filter((k) => anchored.has(k));
  // Omitted when empty, so a plan with no department buyer is byte-identical to before.
  return {
    requested, canonical: b.canonical, kind: b.kind, needles, identity: kept,
    ...(anchoredKeys.length ? { anchored: anchoredKeys, departmentNames: [...names] } : {}),
  };
}

/**
 * Drop a ONE-word identity set whose word is part of a LONGER identity set of the same buyer.
 *
 * Measured 2026-11-14 (Agent 3, C1): the alias table carries short-name needles such as "Housing"
 * (HUD) and "Health" (HHS). Each becomes a one-word identity set, which matches any agency that
 * merely contains the word: HUD → Federal HOUSING Finance Agency; HHS → Defense HEALTH Agency,
 * Animal and Plant HEALTH Inspection Service, Uniformed Services University of the HEALTH Sciences
 * (195 of 608 active "HHS" notices, none of them HHS). The buyer's own full name already carries the
 * word, so the single adds no real notice — it only admits other agencies.
 *
 * Narrowing only, and deliberately conservative: a single that is NOT a word of a longer set
 * (an acronym like "hud", or a distinct alias like "vet") is kept, and a buyer with only one set is
 * never left with nothing.
 */
function pruneSubsumedSingles(identity: string[][]): string[][] {
  const kept = identity.filter((w) => !(w.length === 1 && identity.some((o) => o.length > 1 && o.includes(w[0]))));
  return kept.length ? kept : identity;
}

const escapeRe = (w: string) => w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');


/**
 * The buyer sets as the predicate emits them. Plain sets are written exactly as before, one clause per set
 * and column, so a plan with no department buyer is byte-identical. Department sets are matched by EXACT
 * spelling (departmentSpellings), one `in.(…)` clause per column, with no regex.
 *
 * Why not a regex (measured 2026-12-22): Postgres caches 32 compiled regexes per backend, and every pattern
 * past that is recompiled on every row. An anchored department regex pushed a 30-agency filter past the
 * cache: on production data the same plan ran 2,106 ms against main's 506 ms (EXPLAIN ANALYZE, read only),
 * and the Map's agency filter hit the 8 s statement timeout at 51 agencies.
 */
function groupSets(buyers: ResolvedBuyer[]) {
  const plain: string[][] = [];
  const names = new Set<string>();
  for (const b of buyers) {
    for (const words of b.identity) if (!b.anchored?.includes(setKey(words))) plain.push(words);
    for (const n of b.departmentNames ?? []) names.add(n);
  }
  return { plain, departmentNames: [...names] };
}

const SMALL = new Set(['and', 'of', 'the']);
const title = (name: string) => name.split(' ').map((w) => (SMALL.has(w) ? w : w[0].toUpperCase() + w.slice(1))).join(' ');

/** Recompete columns carry USAspending's Title Case names; the SAM columns carry SAM's upper-case names. */
const isAwardingColumn = (col: string) => col.startsWith('awarding_');

/**
 * The spellings a department takes, measured on production 2026-12-22 (read-only GROUP BY;
 * src/lib/discovery/__fixtures__/live-department-spellings.json):
 *   sam_opportunities.department / sub_tier          "TRANSPORTATION, DEPARTMENT OF", "INTERIOR, DEPARTMENT OF THE",
 *                                                    "DEPT OF DEFENSE"
 *   recompete_opportunities.awarding_agency / _sub    "Department of Transportation", "Department of the Interior"
 * Each column gets only its own table's family, which keeps the predicate (it travels in the URL) short. A
 * spelling outside these forms is not matched; the live-spellings test fails if a department's own current
 * spelling falls outside them. With no column, both families (inspection and the column-free JS twin).
 */
export function departmentSpellings(name: string, col?: string): string[] {
  const the = name.startsWith('the ');
  const base = the ? name.slice(4) : name;
  const up = base.toUpperCase();
  const sam = [the ? `${up}, DEPARTMENT OF THE` : `${up}, DEPARTMENT OF`, `DEPT OF ${up}`];
  const rec = [`Department of ${the ? 'the ' : ''}${title(base)}`];
  if (col === undefined) return [...sam, ...rec];
  return isAwardingColumn(col) ? rec : sam;
}

const inList = (values: string[]) => `(${values.map((v) => `"${v.replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`).join(',')})`;

const wordClause = (c: string, w: string) => imatchClause(c, `\\m${escapeRe(w)}\\M`);

/** One PostgREST `.or()` body over the buyer columns. Null when there is nothing to match on. */
export function buyerPredicate(buyers: ResolvedBuyer[], cols: readonly string[]): string | null {
  const { plain, departmentNames } = groupSets(buyers);
  const parts: string[] = [];
  // Departments FIRST: Postgres evaluates the OR left to right and stops at the first match. The exact in.(…)
  // check is cheap and matches the biggest buyers (DoD alone is most SAM rows); placed last, every such row
  // first paid for every failing regex (measured 2026-12-22 on the preview: 51 agencies timed out at 8 s).
  if (departmentNames.length) {
    for (const c of cols) parts.push(`${c}.in.${inList([...new Set(departmentNames.flatMap((n) => departmentSpellings(n, c)))])}`);
  }
  // Plain sets: emitted exactly as before this change (buyer → set → column order).
  for (const words of plain) {
    for (const c of cols) {
      const clauses = words.map((w) => wordClause(c, w));
      parts.push(clauses.length === 1 ? clauses[0] : `and(${clauses.join(',')})`);
    }
  }
  return parts.length ? parts.join(',') : null;
}

/**
 * JS mirror (tests + inspection): does an agency string belong to any of these buyers? Same rule as SQL. Pass
 * `cols` (aligned with `texts`) for the exact per-column rule; without it, each text is tried against both
 * spelling families.
 */
export function buyerMatches(buyers: ResolvedBuyer[], texts: Array<string | null | undefined>, cols?: readonly string[]): boolean {
  const { plain, departmentNames } = groupSets(buyers);
  return texts.some((raw, i) => {
    const t = String(raw ?? '');
    if (plain.some((words) => words.every((w) => new RegExp(`\\b${escapeRe(w)}\\b`, 'i').test(t)))) return true;
    return departmentNames.some((n) => departmentSpellings(n, cols?.[i]).includes(t));
  });
}
