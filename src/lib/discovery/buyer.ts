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
import { resolveBuyerIdentity } from '@/lib/opportunities/market-interpretation';
import { imatchClause } from './matcher';

const NON_IDENTITY = new Set(['department', 'dept', 'of', 'the', 'and', 'u', 's', 'us', 'for', 'office']);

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
}

/**
 * DEPARTMENT BOUNDARY (Release Bay, 2026-12-22). "Department of Transportation" reduces to the single
 * identity word "transportation", and a whole-word match on it admitted every agency whose name merely
 * contains the word: U.S. Transportation Command (DoD) for Transportation, the DoD Education Activity for
 * Education, FERC for Energy, the NLRB for Labor. A set that came from a department-form needle therefore
 * matches a column only when the column's identity words are EXACTLY that set (word order free, the
 * non-identity words and parentheticals ignored): "TRANSPORTATION, DEPARTMENT OF" yes, "US TRANSPORTATION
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
const isDepartmentNeedle = (n: string) => DEPARTMENT_FORM.test(n) && !MILITARY_DEPARTMENT.test(n);
const setKey = (w: string[]) => [...w].sort().join(' ');

function identityWords(needle: string): string[] {
  return String(needle || '')
    .toLowerCase()
    .replace(/\([^)]*\)/g, ' ')
    .replace(/[^a-z0-9\s]/g, ' ')
    .split(/\s+/)
    .filter((w) => w && !NON_IDENTITY.has(w));
}

export function resolveBuyer(requested: string): ResolvedBuyer {
  const b = resolveBuyerIdentity(requested);
  const needles = b.needles.length ? b.needles : [requested];
  const seen = new Set<string>();
  const identity: string[][] = [];
  const anchored = new Set<string>();
  for (const n of needles) {
    const w = identityWords(n);
    const k = setKey(w);
    if (w.length && isDepartmentNeedle(n)) anchored.add(k);
    if (!w.length || seen.has(k)) continue;
    seen.add(k);
    identity.push(w);
  }
  const kept = pruneSubsumedSingles(identity);
  const anchoredKeys = kept.map(setKey).filter((k) => anchored.has(k));
  // Omitted when empty, so a plan with no department buyer is byte-identical to before.
  return { requested, canonical: b.canonical, kind: b.kind, needles, identity: kept, ...(anchoredKeys.length ? { anchored: anchoredKeys } : {}) };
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
 * and column, so a plan with no department buyer is byte-identical. The department (anchored) sets add as
 * little as possible to the URL the predicate travels in (measured 2026-12-22: the Map's agency filter
 * already answers a 500 "Bad Request" from 74 agencies on main, and a shape clause per department set moved
 * that to 58). Per column, all of them share ONE shape clause: the column is made only of the departments'
 * words and the non-identity words, and holds every word of one department. A column made of words from two
 * of the customer's departments ("ENERGY TRANSPORTATION") would also match; no real agency name does.
 */
function groupSets(buyers: ResolvedBuyer[]) {
  const plain: string[][] = [], anchored1 = new Set<string>();
  const anchoredMulti = new Map<string, string[]>();
  for (const b of buyers) {
    for (const words of b.identity) {
      if (!b.anchored?.includes(setKey(words))) plain.push(words);
      else if (words.length === 1) anchored1.add(words[0]);
      else anchoredMulti.set(setKey(words), words);
    }
  }
  const multi = [...anchoredMulti.values()];
  return { plain, anchored1: [...anchored1], anchoredMulti: multi, anchoredVocab: [...new Set([...anchored1, ...multi.flat()])] };
}

/** Postgres regex: the WHOLE column is made of these words, the non-identity words, separators and parentheticals. */
export function anchoredShapeRegex(words: string[]): string {
  const vocab = [...new Set([...words, ...NON_IDENTITY])].map(escapeRe).join('|');
  return `^([^a-zA-Z0-9(]|\\([^)]*\\)?|\\m(${vocab})\\M)*$`;
}

const wordClause = (c: string, w: string) => imatchClause(c, `\\m${escapeRe(w)}\\M`);

/** One PostgREST `.or()` body over the buyer columns. Null when there is nothing to match on. */
export function buyerPredicate(buyers: ResolvedBuyer[], cols: readonly string[]): string | null {
  const { plain, anchored1, anchoredMulti, anchoredVocab } = groupSets(buyers);
  const parts: string[] = [];
  // Plain sets: emitted exactly as before this change (buyer → set → column order).
  for (const words of plain) {
    for (const c of cols) {
      const clauses = words.map((w) => wordClause(c, w));
      parts.push(clauses.length === 1 ? clauses[0] : `and(${clauses.join(',')})`);
    }
  }
  if (anchoredVocab.length) {
    for (const c of cols) {
      const holds: string[] = [];
      if (anchored1.length) holds.push(imatchClause(c, `\\m(${anchored1.map(escapeRe).join('|')})\\M`));
      for (const words of anchoredMulti) holds.push(`and(${words.map((w) => wordClause(c, w)).join(',')})`);
      const hold = holds.length === 1 ? holds[0] : `or(${holds.join(',')})`;
      parts.push(`and(${imatchClause(c, anchoredShapeRegex(anchoredVocab))},${hold})`);
    }
  }
  return parts.length ? parts.join(',') : null;
}

/** JS mirror (tests + inspection): does an agency string belong to any of these buyers? Same grouping as SQL. */
export function buyerMatches(buyers: ResolvedBuyer[], texts: Array<string | null | undefined>): boolean {
  const { plain, anchored1, anchoredMulti, anchoredVocab } = groupSets(buyers);
  return texts.some((raw) => {
    const t = String(raw || '');
    if (plain.some((words) => words.every((w) => new RegExp(`\\b${escapeRe(w)}\\b`, 'i').test(t)))) return true;
    if (!anchoredVocab.length) return false;
    const got = identityWords(t);
    if (!got.length || !got.every((w) => anchoredVocab.includes(w))) return false;
    return got.some((w) => anchored1.includes(w)) || anchoredMulti.some((words) => words.every((w) => got.includes(w)));
  });
}
