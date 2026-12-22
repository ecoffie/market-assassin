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
   * Set only for a buyer a surface asked for by its exact SAM organisation spelling (see
   * isSamDepartmentSpelling). A STRICT predicate matches the whole column value instead of the
   * identity words; other horizons keep using `identity`.
   */
  exact?: string;
}

/**
 * SAM's own department spelling: "TRANSPORTATION, DEPARTMENT OF", "INTERIOR, DEPARTMENT OF THE".
 *
 * Why it needs its own match mode. identityWords() drops "department" / "of" / "the", so this string
 * reduces to the single word "transportation" and matches ANY organisation whose name contains it:
 * DoD's "U.S. TRANSPORTATION COMMAND" (sub_tier) for "TRANSPORTATION, DEPARTMENT OF", DoD's "DEPARTMENT
 * OF DEFENSE EDUCATION ACTIVITY" for "EDUCATION, DEPARTMENT OF". A surface that carries the customer's
 * confirmed agencies in SAM's spelling (the Today's Lens link) must keep them to exactly that
 * department, the same boundary compileProfileAgencies enforces on the rows.
 */
const SAM_DEPARTMENT_SPELLING = /^[^,]+,\s*(?:department|dept)\s+of(?:\s+the)?$/i;

export function isSamDepartmentSpelling(name: string | null | undefined): boolean {
  return SAM_DEPARTMENT_SPELLING.test(String(name || '').trim());
}

const collapse = (s: string) => s.trim().replace(/\s+/g, ' ');

function identityWords(needle: string): string[] {
  return String(needle || '')
    .toLowerCase()
    .replace(/\([^)]*\)/g, ' ')
    .replace(/[^a-z0-9\s]/g, ' ')
    .split(/\s+/)
    .filter((w) => w && !NON_IDENTITY.has(w));
}

export function resolveBuyer(requested: string, opts?: { exact?: boolean }): ResolvedBuyer {
  const b = resolveBuyerIdentity(requested);
  const needles = b.needles.length ? b.needles : [requested];
  const seen = new Set<string>();
  const identity: string[][] = [];
  for (const n of needles) {
    const w = identityWords(n);
    const k = [...w].sort().join(' ');
    if (!w.length || seen.has(k)) continue;
    seen.add(k);
    identity.push(w);
  }
  return {
    requested, canonical: b.canonical, kind: b.kind, needles, identity: pruneSubsumedSingles(identity),
    ...(opts?.exact ? { exact: collapse(requested) } : {}),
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

const reEscape = (w: string) => w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/**
 * One PostgREST `.or()` body over the buyer columns. Null when there is nothing to match on.
 * `strict` applies only to buyers carrying `exact`: they match the WHOLE column value (case-insensitive,
 * surrounding space tolerated) instead of their identity words. Callers pass it for SAM columns only —
 * USASpending names the same department differently ("Department of Transportation").
 */
export function buyerPredicate(buyers: ResolvedBuyer[], cols: readonly string[], opts?: { strict?: boolean }): string | null {
  const parts: string[] = [];
  for (const b of buyers) {
    if (opts?.strict && b.exact) {
      for (const c of cols) parts.push(imatchClause(c, `^\\s*${reEscape(b.exact).replace(/ /g, '\\s+')}\\s*$`));
      continue;
    }
    for (const words of b.identity) {
      for (const c of cols) {
        const clauses = words.map((w) => imatchClause(c, `\\m${w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\M`));
        parts.push(clauses.length === 1 ? clauses[0] : `and(${clauses.join(',')})`);
      }
    }
  }
  return parts.length ? parts.join(',') : null;
}

/** JS mirror (tests + inspection): does an agency string belong to any of these buyers? */
export function buyerMatches(buyers: ResolvedBuyer[], texts: Array<string | null | undefined>, opts?: { strict?: boolean }): boolean {
  return buyers.some((b) => opts?.strict && b.exact
    ? texts.some((t) => collapse(String(t || '')).toLowerCase() === b.exact!.toLowerCase())
    : b.identity.some((words) =>
    texts.some((t) => words.every((w) => new RegExp(`\\b${w}\\b`, 'i').test(String(t || '')))),
  ));
}
