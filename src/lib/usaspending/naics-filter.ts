/**
 * Expand NAICS codes for USASpending's `filters.naics_codes` parameter.
 *
 * USASpending's `spending_by_award`, `spending_by_award_count`, `spending_over_time`, and
 * `spending_by_category` endpoints reject 3-digit and 5-digit NAICS codes with HTTP 400:
 *   {"detail":"naics code filtering only supported for codes with lengths of 2, 4, and 6"}
 *
 * Measured 2026-12-25 (60-day `mcp_call_log` + live USASpending probe): 3-digit subsectors
 * (`236`, `238`, `337`, `339`, `484`, `492`, `562`, `624`) and 5-digit industries (`62422`)
 * caused deterministic HTTP 400s disguised as `degraded` ("source unavailable") on
 * `search_past_contracts` and `get_naics_spending_by_year`.
 *
 * Rules:
 *   - Tokens must be strictly 2–6 ASCII digits (`/^\d{2,6}$/`). Embedded letters or punctuation
 *     (PSC codes like `"R425"`, sector ranges like `"31-33"`, labels like `"FY2025"`) are
 *     rejected into `unresolved` and never stripped into unrelated NAICS codes.
 *   - 2-, 4-, and 6-digit codes pass through unchanged (exact 6-digit match; preserves
 *     historical 2017 codes USASpending still indexes).
 *   - 3-digit codes expand to their official 4-digit children from `src/data/naics-codes.json`
 *     (the authoritative USASpending taxonomy), covering the exact subsector without widening
 *     to the 2-digit sector.
 *   - 5-digit codes expand to their official 6-digit children from `src/data/naics-codes.json`.
 *   - A 3-digit or 5-digit prefix with NO official children in the catalog is returned in
 *     `unresolved` — never sent raw to USASpending (no HTTP 400) and never silently dropped
 *     into an unfiltered nationwide query.
 */
import { NAICS_CATALOG, isKnownNaics } from '@/lib/naics-catalog';

export interface UsaSpendingNaicsExpansion {
  /** Deduplicated 2-, 4-, and 6-digit codes accepted by USASpending `filters.naics_codes`. */
  codes: string[];
  /** Unresolvable 3-/5-digit prefixes or non-NAICS tokens. */
  unresolved: string[];
  /** Audit trail of every 3- or 5-digit prefix expanded to its official children. */
  expandedFrom: Array<{ requested: string; expandedTo: string[] }>;
}

const CHILDREN_BY_PREFIX = new Map<string, string[]>();
for (const entry of NAICS_CATALOG) {
  if (entry.code.length === 4 || entry.code.length === 6) {
    const prefix = entry.code.slice(0, entry.code.length - 1);
    const list = CHILDREN_BY_PREFIX.get(prefix);
    if (list) list.push(entry.code);
    else CHILDREN_BY_PREFIX.set(prefix, [entry.code]);
  }
}
for (const list of CHILDREN_BY_PREFIX.values()) list.sort();

/** Parse a comma/whitespace/semicolon-separated string or string[] into trimmed non-empty tokens. */
export function parseRawNaicsTokens(input: string | readonly string[] | null | undefined): string[] {
  if (input == null) return [];
  const raw = Array.isArray(input) ? input : [input];
  return raw
    .flatMap((item) => (item == null ? [] : String(item).split(/[,\s;]+/)))
    .map((s) => s.trim())
    .filter(Boolean);
}

/** Expand NAICS codes into USASpending-valid lengths (2, 4, or 6 digits). */
export function expandUsaSpendingNaics(
  input: string | readonly string[] | null | undefined,
): UsaSpendingNaicsExpansion {
  const seen = new Set<string>();
  const codes: string[] = [];
  const unresolved: string[] = [];
  const unresolvedSeen = new Set<string>();
  const expandedFrom: Array<{ requested: string; expandedTo: string[] }> = [];
  const expandedSeen = new Set<string>();

  const pushCode = (c: string) => {
    if (!seen.has(c)) {
      seen.add(c);
      codes.push(c);
    }
  };
  const pushUnresolved = (raw: string) => {
    if (!unresolvedSeen.has(raw)) {
      unresolvedSeen.add(raw);
      unresolved.push(raw);
    }
  };

  for (const token of parseRawNaicsTokens(input)) {
    if (!/^\d{2,6}$/.test(token)) {
      pushUnresolved(token);
      continue;
    }
    if (token.length === 2 || token.length === 4 || token.length === 6) {
      pushCode(token);
    } else {
      const children = CHILDREN_BY_PREFIX.get(token);
      if (children && children.length > 0) {
        if (!expandedSeen.has(token)) {
          expandedSeen.add(token);
          expandedFrom.push({ requested: token, expandedTo: [...children] });
        }
        for (const child of children) pushCode(child);
      } else {
        pushUnresolved(token);
      }
    }
  }

  return { codes, unresolved, expandedFrom };
}

/**
 * Return any 2-, 4-, or 6-digit NAICS codes that are NOT in the authoritative NAICS catalog.
 *
 * Do NOT refuse these up front: the catalog may miss a real older (e.g. 2017) code that still
 * matches historical USASpending awards. Check this AFTER a search returns zero results so an
 * unrecognized code (e.g. "9999", "999999", "541510") never reads as a settled zero or bills.
 */
export function unrecognizedCatalogNaics(codes: readonly string[]): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  for (const c of codes) {
    const trimmed = String(c || '').trim();
    if (!trimmed || seen.has(trimmed)) continue;
    if (!isKnownNaics(trimmed)) {
      seen.add(trimmed);
      out.push(trimmed);
    }
  }
  return out;
}
