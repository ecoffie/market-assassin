/**
 * Incumbent identity for a TMR row (2026-12-05, Codex round 2).
 *
 * getPrimesByAgency() matches by SUBSTRING in either direction against each prime's agency strings, so
 * a FERC row ("Federal Energy Regulatory Commission") matches primes listed under "ENERGY", and any
 * "Department of …" key matches the 259 primes whose agency string is the bare fragment "DEPARTMENT OF".
 * Labelling those as the row's sub-agency incumbents is wrong. This module records, per prime, which
 * agency string ACTUALLY matched and labels it honestly:
 *
 *   - matched string normalizes to the row's sub-agency  → matched_level 'sub_agency', matched_name = sub-agency
 *   - matched string normalizes to the row's parent       → 'department', matched_name = parent agency
 *   - any other (broader/narrower) string                 → 'department', matched_name = the matched string
 *   - a string with no identifying words ("DEPARTMENT OF") → the prime is dropped (identifies nothing)
 *
 * Same lookup order as before: the sub-agency key first, the parent department only if that found none.
 * Top 3 by total contract value. Never office-level.
 */
import { getAllPrimeContractors } from '@/lib/utils/prime-contractors';
import { normalizeAgencyKey } from '@/lib/gov-contacts/agency-key';
import type { IncumbentMatchLevel } from './spend-incumbents';

export interface MatchedPrime {
  name: string;
  contractCount?: number;
  totalValue?: number;
  matched_level: IncumbentMatchLevel;
  matched_name: string;
}

interface PrimeLike { name: string; agencies?: string[]; contractCount?: number | null; totalContractValue?: number | null }

const TOP_N = 3;

/** The prime's agency string that matched `key` (getPrimesByAgency's rule), preferring an exact identity match. */
function matchedAgencyString(prime: PrimeLike, key: string): string | null {
  const lk = key.toLowerCase();
  const nk = normalizeAgencyKey(key);
  let fallback: string | null = null;
  for (const a of prime.agencies || []) {
    const la = a.toLowerCase();
    if (!(la.includes(lk) || lk.includes(la))) continue;
    if (nk && normalizeAgencyKey(a) === nk) return a;
    fallback ??= a;
  }
  return fallback;
}

function primesForKey(key: string, row: { subAgency?: string; parentAgency?: string }, primes: PrimeLike[]): MatchedPrime[] {
  if (!key) return [];
  const subKey = normalizeAgencyKey(row.subAgency || '');
  const parentKey = normalizeAgencyKey(row.parentAgency || '');
  const out: Array<MatchedPrime & { _v: number }> = [];
  for (const p of primes) {
    const matched = matchedAgencyString(p, key);
    if (!matched) continue;
    const mk = normalizeAgencyKey(matched);
    if (!mk) continue; // "DEPARTMENT OF" etc.: identifies no agency
    let level: IncumbentMatchLevel;
    let name: string;
    if (subKey && mk === subKey && row.subAgency !== row.parentAgency) { level = 'sub_agency'; name = row.subAgency as string; }
    else if (parentKey && mk === parentKey) { level = 'department'; name = row.parentAgency as string; }
    else { level = 'department'; name = matched; }
    out.push({
      name: p.name,
      contractCount: p.contractCount ?? undefined,
      totalValue: p.totalContractValue ?? undefined,
      matched_level: level,
      matched_name: name,
      _v: p.totalContractValue || 0,
    });
  }
  return out
    .sort((a, b) => b._v - a._v)
    .slice(0, TOP_N)
    .map(({ _v, ...rest }) => { void _v; return rest; });
}

/** Top incumbent primes for a TMR row with honest match labels. */
export function matchedPrimesForRow(
  row: { subAgency?: string; parentAgency?: string; name?: string },
  primes: PrimeLike[] = getAllPrimeContractors() as PrimeLike[],
): MatchedPrime[] {
  const subKey = row.subAgency || row.parentAgency || row.name || '';
  const first = primesForKey(subKey, row, primes);
  if (first.length || !row.parentAgency || row.parentAgency === subKey) return first;
  return primesForKey(row.parentAgency, row, primes);
}
