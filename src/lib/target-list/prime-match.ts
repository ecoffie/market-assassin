/**
 * Incumbent identity for a TMR row (2026-12-05, Codex rounds 2–3).
 *
 * getPrimesByAgency() matches by raw SUBSTRING in either direction, so a FERC row matched primes listed
 * under "ENERGY", the U.S. Coast Guard matched "STATE" (inside "United States"), and every
 * "Department of …" key matched the 259 primes whose agency string is the bare fragment "DEPARTMENT OF".
 * This module matches by IDENTITY only, with no substring matching at all:
 *
 *   identity(s) = normalizeAgencyKey(s) (the shared canonical: "DEPT OF THE ARMY" and "Department of
 *                 the Army" → "ARMY"), minus a trailing "(ACRONYM)", then an explicit alias table for
 *                 known spellings ("DOD" → "DEFENSE", "UNITED STATES COAST GUARD" → "COAST GUARD", …).
 *
 * A prime matches a row when one of its agency strings has the same identity as the row's sub-agency
 * (→ matched_level 'sub_agency', matched_name = the sub-agency) or, only if the sub-agency found none,
 * the row's parent department (→ 'department', matched_name = the parent). No identity match → no
 * incumbents (honest). Top 3 by total contract value. Never office-level.
 *
 * The prime list is indexed by identity once per process, so a row lookup is a map read, not a scan of
 * all 3,502 primes.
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

/**
 * Known spellings → canonical identity. Keys and values are run through normalizeAgencyKey at load,
 * so 'DEPARTMENT OF THE ARMY' / 'DEPT OF THE ARMY' / 'ARMY' all land on the same key. Every entry is a
 * one-to-one spelling of the same agency (no parent/child folding: Corps of Engineers is NOT Army here).
 */
const RAW_ALIASES: Array<[string, string]> = [
  ['DEPT OF THE ARMY', 'ARMY'], ['DEPARTMENT OF THE ARMY', 'ARMY'], ['U.S. ARMY', 'ARMY'], ['UNITED STATES ARMY', 'ARMY'],
  ['DEPT OF THE NAVY', 'NAVY'], ['DEPARTMENT OF THE NAVY', 'NAVY'], ['U.S. NAVY', 'NAVY'],
  ['DEPT OF THE AIR FORCE', 'AIR FORCE'], ['DEPARTMENT OF THE AIR FORCE', 'AIR FORCE'], ['U.S. AIR FORCE', 'AIR FORCE'],
  ['DEPT OF DEFENSE', 'DEFENSE'], ['DEPARTMENT OF DEFENSE', 'DEFENSE'], ['DOD', 'DEFENSE'], ['DEPARTMENT OF WAR', 'DEFENSE'],
  ['DEPT OF ENERGY', 'ENERGY'], ['DOE', 'ENERGY'],
  ['DEPT OF HOMELAND SECURITY', 'HOMELAND SECURITY'], ['DHS', 'HOMELAND SECURITY'],
  ['DEPT OF VETERANS AFFAIRS', 'VETERANS AFFAIRS'], ['VA', 'VETERANS AFFAIRS'],
  // Derived from the distinct agency strings in prime-contractors-database.json where unambiguous.
  ['UNITED STATES COAST GUARD', 'COAST GUARD'], ['USCG', 'COAST GUARD'],
  ['NASA', 'NATIONAL AERONAUTICS AND SPACE ADMINISTRATION'],
  ['DLA', 'DEFENSE LOGISTICS AGENCY'],
  ['DISA', 'DEFENSE INFORMATION SYSTEMS AGENCY'],
  ['DARPA', 'DEFENSE ADVANCED RESEARCH PROJECTS AGENCY'],
  ['DHA', 'DEFENSE HEALTH AGENCY'],
  ['USSOCOM', 'U.S. SPECIAL OPERATIONS COMMAND'], ['SOCOM', 'U.S. SPECIAL OPERATIONS COMMAND'],
  ['UNITED STATES TRANSPORTATION COMMAND', 'USTRANSCOM'], ['U.S. TRANSPORTATION COMMAND', 'USTRANSCOM'],
  ['NIH', 'NATIONAL INSTITUTES OF HEALTH'],
  ['CDC', 'CENTERS FOR DISEASE CONTROL AND PREVENTION'],
  ['CMS', 'CENTERS FOR MEDICARE AND MEDICAID SERVICES'],
  ['FAA', 'FEDERAL AVIATION ADMINISTRATION'],
  ['FEMA', 'FEDERAL EMERGENCY MANAGEMENT AGENCY'],
  ['EPA', 'ENVIRONMENTAL PROTECTION AGENCY'],
  ['FBI', 'FEDERAL BUREAU OF INVESTIGATION'],
  ['IRS', 'INTERNAL REVENUE SERVICE'],
  ['FDA', 'FOOD AND DRUG ADMINISTRATION'],
  ['NOAA', 'NATIONAL OCEANIC AND ATMOSPHERIC ADMINISTRATION'],
  ['CBP', 'U.S. CUSTOMS AND BORDER PROTECTION'], ['CUSTOMS AND BORDER PROTECTION', 'U.S. CUSTOMS AND BORDER PROTECTION'],
  ['ICE', 'U.S. IMMIGRATION AND CUSTOMS ENFORCEMENT'], ['IMMIGRATION AND CUSTOMS ENFORCEMENT', 'U.S. IMMIGRATION AND CUSTOMS ENFORCEMENT'],
  ['BUREAU OF PRISONS', 'FEDERAL PRISON SYSTEM / BUREAU OF PRISONS'], ['FEDERAL PRISON SYSTEM', 'FEDERAL PRISON SYSTEM / BUREAU OF PRISONS'],
  ['DEPARTMENT OF STATE', 'STATE'], ['DEPT OF STATE', 'STATE'],
  ['DEPARTMENT OF EDUCATION', 'EDUCATION'], ['DEPT OF EDUCATION', 'EDUCATION'],
];

function baseKey(s: string): string {
  return normalizeAgencyKey(s).replace(/\s*\([A-Z0-9&.\- ]+\)\s*$/, '').trim();
}
let aliasMap: Map<string, string> | null = null;
function aliases(): Map<string, string> {
  if (!aliasMap) {
    aliasMap = new Map();
    for (const [from, to] of RAW_ALIASES) {
      const f = baseKey(from);
      const t = baseKey(to);
      if (f && t && f !== t) aliasMap.set(f, t);
    }
  }
  return aliasMap;
}

/** The canonical identity of an agency string, or '' when it names no agency ("DEPARTMENT OF"). */
export function agencyIdentity(s: string | null | undefined): string {
  const k = baseKey(s || '');
  if (!k) return '';
  return aliases().get(k) ?? k;
}

type IndexedPrime = { p: PrimeLike; v: number };
const indexCache = new WeakMap<PrimeLike[], Map<string, IndexedPrime[]>>();
function primeIndex(primes: PrimeLike[]): Map<string, IndexedPrime[]> {
  let idx = indexCache.get(primes);
  if (idx) return idx;
  idx = new Map();
  for (const p of primes) {
    const seen = new Set<string>();
    for (const a of p.agencies || []) {
      const id = agencyIdentity(a);
      if (!id || seen.has(id)) continue;
      seen.add(id);
      const list = idx.get(id) ?? [];
      list.push({ p, v: p.totalContractValue || 0 });
      idx.set(id, list);
    }
  }
  for (const list of idx.values()) list.sort((a, b) => b.v - a.v);
  indexCache.set(primes, idx);
  return idx;
}

function top(list: IndexedPrime[] | undefined, level: IncumbentMatchLevel, name: string): MatchedPrime[] {
  return (list || []).slice(0, TOP_N).map(({ p }) => ({
    name: p.name,
    contractCount: p.contractCount ?? undefined,
    totalValue: p.totalContractValue ?? undefined,
    matched_level: level,
    matched_name: name,
  }));
}

/** Top incumbent primes for a TMR row, matched by identity only, with honest labels. */
export function matchedPrimesForRow(
  row: { subAgency?: string; parentAgency?: string; name?: string },
  primes: PrimeLike[] = getAllPrimeContractors() as PrimeLike[],
): MatchedPrime[] {
  const idx = primeIndex(primes);
  const sub = row.subAgency || '';
  const parent = row.parentAgency || '';
  const subId = agencyIdentity(sub);
  const parentId = agencyIdentity(parent);
  // The sub-agency's own identity (a sub-agency that IS the department is labelled department below).
  if (subId && subId !== parentId) {
    const own = top(idx.get(subId), 'sub_agency', sub);
    if (own.length) return own;
  }
  if (parentId) return top(idx.get(parentId), 'department', parent);
  // Neither present: the row's own name, e.g. a department-only row.
  if (!subId) {
    const nameId = agencyIdentity(row.name);
    return nameId ? top(idx.get(nameId), 'department', row.name as string) : [];
  }
  return subId === parentId ? top(idx.get(subId), 'department', sub) : [];
}
