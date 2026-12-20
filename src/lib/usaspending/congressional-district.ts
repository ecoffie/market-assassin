/**
 * Congressional district parsing for award search (2026-12-20, Eric: "We need to have Mindy close that gap").
 *
 * USASpending's location filter takes a district only together with `country: 'USA'` and a `state`, and
 * only ONE of `district_current` / `district_original` per location object (it 422s on both, and on a
 * district without a state). The value is matched EXACTLY against the stored code, with no padding, so
 * this module always sends the two-digit form ("02", never "2").
 *
 *   district_current  — the award's location mapped onto today's district lines (USASpending's
 *                       remapping). The default: a district study asks "what lands in MS-02 as it
 *                       is drawn now".
 *   district_original — the district as reported on the award at the time (the lines in force then).
 *
 * At-large states: "AL", "AT-LARGE", "0" and "00" are all read as "00". USASpending's at-large code is
 * checked on the first live call before release (tasks/congressional-district-filter/README.md); until
 * then an at-large query that returns nothing is reported as unverified, not as a zero.
 */
import { normalizeStateCode } from '@/lib/utils/us-states';

export type DistrictBasis = 'current' | 'original';

export interface CongressionalDistrict {
  /** Two-letter state / DC / territory code. */
  state: string;
  /** Two-digit district code as USASpending stores it ("02", "00" for at-large). */
  district: string;
  /** Display label, e.g. "MS-02". */
  label: string;
  atLarge: boolean;
}

export type ParseDistrictResult =
  | { ok: true; value: CongressionalDistrict }
  | { ok: false; reason: string };

/** Largest district number in any state (California has 52). Anything above is rejected, not guessed. */
export const MAX_DISTRICT_NUMBER = 53;

const AT_LARGE = new Set(['AL', 'ATLARGE', '0', '00']);
// Non-voting delegate seats (DC, PR, the territories) — USASpending's code for them is stored as reported.
const DELEGATE_CODES = new Set(['98']);

function normalizeDistrictPart(raw: string): { district: string; atLarge: boolean } | null {
  const t = raw.toUpperCase().replace(/[\s.\-_]/g, '');
  if (!t) return null;
  if (AT_LARGE.has(t)) return { district: '00', atLarge: true };
  if (DELEGATE_CODES.has(t)) return { district: t, atLarge: false };
  if (!/^\d{1,2}$/.test(t)) return null;
  const n = Number(t);
  if (n < 1 || n > MAX_DISTRICT_NUMBER) return null;
  return { district: String(n).padStart(2, '0'), atLarge: false };
}

/**
 * Parse "MS-02", "MS02", "ms 2", "Mississippi-2", "MS-AL", "AK-00", or a bare "2" / "02" with a state hint.
 * The state inside the value wins over the hint; a mismatch is reported by the caller, never silently merged.
 */
export function parseCongressionalDistrict(raw: string | undefined | null, stateHint?: string | null): ParseDistrictResult {
  const input = String(raw ?? '').trim();
  if (!input) return { ok: false, reason: 'empty value' };

  // "<state> <sep> <district>" where state is a code or a full name and the district is the trailing token.
  const m = input.match(/^(.*?)[\s\-_]*((?:at[\s\-_]*large)|AL|\d{1,2})$/i);
  let stateCode: string | null = null;
  let districtPart = input;
  if (m && m[1].trim()) {
    stateCode = normalizeStateCode(m[1].trim().replace(/[\s\-_]+$/, ''));
    if (!stateCode) return { ok: false, reason: `"${m[1].trim()}" is not a recognized US state` };
    districtPart = m[2];
  } else if (m) {
    districtPart = m[2];
  }

  if (!stateCode) {
    stateCode = stateHint ? normalizeStateCode(stateHint) : null;
    if (!stateCode) return { ok: false, reason: 'a district needs a state (e.g. "MS-02", or state:"MS" with "02")' };
  }

  const d = normalizeDistrictPart(districtPart);
  if (!d) return { ok: false, reason: `"${districtPart}" is not a district number (01-${MAX_DISTRICT_NUMBER}, or AL for at-large)` };
  return { ok: true, value: { state: stateCode, district: d.district, label: `${stateCode}-${d.district}`, atLarge: d.atLarge } };
}

/** The USASpending location-object key for a basis. */
export function districtFilterKey(basis: DistrictBasis): 'district_current' | 'district_original' {
  return basis === 'original' ? 'district_original' : 'district_current';
}

/**
 * A district code as USASpending reports it on an award ("6", "06", "6.0", "00") → two digits, or null when
 * empty or not a district number. Used only to COMPARE a reported code with the searched one.
 */
export function normalizeReportedDistrict(raw: string | null | undefined): string | null {
  const t = String(raw ?? '').trim();
  if (!t) return null;
  const n = Number(t);
  if (!Number.isFinite(n) || !Number.isInteger(n) || n < 0 || n > 99) return null;
  return String(n).padStart(2, '0');
}

/**
 * The per-row record of how a congressional_district filter relates to what the award reports.
 * The award's own district (`congressional_code`) is the one in force at the time of the award; a
 * district_current search maps locations onto today's lines, so the two can differ after redistricting.
 */
export function districtMatchFor(
  row: { popCongressionalDistrictOriginal?: string; recipientCongressionalDistrictOriginal?: string },
  searched: CongressionalDistrict,
  basis: DistrictBasis,
  side: 'pop' | 'recipient' | 'both',
): { filter: string; basis: DistrictBasis; side: 'pop' | 'recipient' | 'both'; reported: string | null; differs: boolean | null } {
  const raw = side === 'pop' ? row.popCongressionalDistrictOriginal : side === 'recipient' ? row.recipientCongressionalDistrictOriginal : undefined;
  const reported = side === 'both' ? null : normalizeReportedDistrict(raw);
  return { filter: searched.label, basis, side, reported, differs: reported === null ? null : reported !== searched.district };
}
