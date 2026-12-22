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
 * Postgres regex: the WHOLE column is made of these words, the non-identity words, separators and
 * parentheticals, nothing else. ANDed with one `\\m<word>\\M` per identity word, it says "the column's
 * identity words are exactly this set" (the SQL twin of anchoredMatch).
 */
export function anchoredShapeRegex(words: string[]): string {
  const vocab = [...new Set([...words, ...NON_IDENTITY])].map(escapeRe).join('|');
  return `^([^a-zA-Z0-9(]|\\([^)]*\\)?|\\m(${vocab})\\M)*$`;
}

/** JS twin: does this text's identity-word set equal `words` exactly? */
function anchoredMatch(words: string[], text: string): boolean {
  const got = identityWords(text);
  return got.length > 0 && setKey([...new Set(got)]) === setKey(words);
}

/** One PostgREST `.or()` body over the buyer columns. Null when there is nothing to match on. */
export function buyerPredicate(buyers: ResolvedBuyer[], cols: readonly string[]): string | null {
  const parts: string[] = [];
  for (const b of buyers) {
    for (const words of b.identity) {
      const anchor = !!b.anchored?.includes(setKey(words));
      for (const c of cols) {
        const clauses = words.map((w) => imatchClause(c, `\\m${escapeRe(w)}\\M`));
        if (anchor) clauses.push(imatchClause(c, anchoredShapeRegex(words)));
        parts.push(clauses.length === 1 ? clauses[0] : `and(${clauses.join(',')})`);
      }
    }
  }
  return parts.length ? parts.join(',') : null;
}

/** JS mirror (tests + inspection): does an agency string belong to any of these buyers? */
export function buyerMatches(buyers: ResolvedBuyer[], texts: Array<string | null | undefined>): boolean {
  return buyers.some((b) => b.identity.some((words) => {
    const anchor = !!b.anchored?.includes(setKey(words));
    return texts.some((t) => anchor
      ? anchoredMatch(words, String(t || ''))
      : words.every((w) => new RegExp(`\\b${w}\\b`, 'i').test(String(t || ''))));
  }));
}
