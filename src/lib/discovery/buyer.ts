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
  /** The department names behind `anchored`, as phrases ("health and human services"); see departmentRegex. */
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
 * `\b`: "TRANSPORTATION_DEPARTMENT" is ONE word in both engines (departmentRegex uses the same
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
const isDepartmentNeedle = (n: string) =>
  !MILITARY_DEPARTMENT.test(n) && (DEPARTMENT_FORM.test(n) || DEPARTMENT_KEYS.has(setKey(identityWords(n))));

/** "Department of the Interior" / "INTERIOR, DEPARTMENT OF THE" / "HOMELAND SECURITY" → the name phrase. */
function departmentName(needle: string): string {
  const t = textWords(needle);
  let a = 0, b = t.length;
  while (a < b && DEPT_WRAPPER.has(t[a]) && t[a] !== 'and') a++;
  while (b > a && DEPT_WRAPPER.has(t[b - 1]) && t[b - 1] !== 'and') b--;
  return t.slice(a, b).filter((w, i, all) => w !== all[i - 1]).join(' ');
}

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
      const name = departmentName(n);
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
 * and column, so a plan with no department buyer is byte-identical. All department sets share ONE anchored
 * name clause per column (departmentRegex). Measured 2026-12-22 on the Map's agency filter: a whole-value
 * "shape" regex (a word alternation under a star) cost 15 s at 45 agencies against 4.6 s on main and hit the
 * 8 s statement timeout at 51, and a shape clause per department moved the URL-length failure from 74
 * agencies to 58. The name clause is one anchored alternation with no repeated group, and the SAME regex
 * string runs in Postgres and in the JS twin, so the two cannot drift.
 */
function groupSets(buyers: ResolvedBuyer[]) {
  const plain: string[][] = [];
  const anchoredSets = new Map<string, string[]>();
  const names = new Set<string>();
  for (const b of buyers) {
    for (const words of b.identity) {
      if (b.anchored?.includes(setKey(words))) anchoredSets.set(setKey(words), [...new Set(words)]);
      else plain.push(words);
    }
    for (const n of b.departmentNames ?? []) names.add(n);
  }
  return { plain, anchoredSets: [...anchoredSets.values()], departmentNames: [...names] };
}

const SEP = '[^a-zA-Z0-9_]+'; // `_` is a word character, as for Postgres \\m/\\M and JS \\b
/**
 * Regex (Postgres ARE and JS alike): the WHOLE value names one of these departments, optionally wrapped:
 * "(United States | U.S.) Department of (the)" before, ", Department of (the)" after, and a parenthetical
 * (an acronym such as "(DOT)") at the end.
 */
export function departmentRegex(names: string[]): string {
  const alt = [...new Set(names)].map((n) => n.split(' ').map(escapeRe).join(SEP)).join('|');
  const dept = `dep(artmen)?t${SEP}of`;
  const country = `(united${SEP}states|u[^a-zA-Z0-9_]*s)${SEP}`;
  return `^[^a-zA-Z0-9_(]*(${country})?(${dept}${SEP}(the${SEP})?)?(${alt})(${SEP}${dept}(${SEP}the)?)?[^a-zA-Z0-9_(]*(\\([^)]*\\)[^a-zA-Z0-9_]*)?$`;
}

const wordClause = (c: string, w: string) => imatchClause(c, `\\m${escapeRe(w)}\\M`);

/** One PostgREST `.or()` body over the buyer columns. Null when there is nothing to match on. */
export function buyerPredicate(buyers: ResolvedBuyer[], cols: readonly string[]): string | null {
  const { plain, anchoredSets, departmentNames } = groupSets(buyers);
  const parts: string[] = [];
  // Plain sets: emitted exactly as before this change (buyer → set → column order).
  for (const words of plain) {
    for (const c of cols) {
      const clauses = words.map((w) => wordClause(c, w));
      parts.push(clauses.length === 1 ? clauses[0] : `and(${clauses.join(',')})`);
    }
  }
  if (departmentNames.length) {
    // The department's word clauses (the same ones main emits) give the planner a trigram-indexable path;
    // the anchored name regex then only filters those candidates. Alone, a many-name anchored regex is not
    // indexable, and inside the OR it forced a scan that evaluated every clause on every row: measured
    // 2026-12-22 on the preview, 7–10 s at 30 agencies (3.2 s on main) and the 8 s timeout at 51.
    const re = departmentRegex(departmentNames);
    for (const c of cols) {
      const words = anchoredSets.map((ws) => (ws.length === 1 ? wordClause(c, ws[0]) : `and(${ws.map((w) => wordClause(c, w)).join(',')})`));
      const hold = words.length === 1 ? words[0] : `or(${words.join(',')})`;
      parts.push(`and(${hold},${imatchClause(c, re)})`);
    }
  }
  return parts.length ? parts.join(',') : null;
}

/** JS mirror (tests + inspection): does an agency string belong to any of these buyers? Same regex as SQL. */
export function buyerMatches(buyers: ResolvedBuyer[], texts: Array<string | null | undefined>): boolean {
  const { plain, departmentNames } = groupSets(buyers);
  const dept = departmentNames.length ? new RegExp(departmentRegex(departmentNames), 'i') : null;
  return texts.some((raw) => {
    const t = String(raw || '');
    if (plain.some((words) => words.every((w) => new RegExp(`\\b${escapeRe(w)}\\b`, 'i').test(t)))) return true;
    return !!dept && dept.test(t);
  });
}
