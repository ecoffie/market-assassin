/**
 * The matching key for a solicitation number (Outcome Loop, PRD §3 B1 and §9.1 #4).
 *
 * - Trim, upper-case, strip dashes and spaces.
 * - Strip the measured suffixes before matching: "-P2" (part) and "-PR16144890" (purchase request).
 * - NOT a solicitation number → null, so it never matches anything and the outcome stays not_established:
 *   free text and stamps (DetentionFacility…, FY27_Maxwell_…, RFICode300-01). The rule: it must pass
 *   isSolicitationIdentifier (letters and digits, 8-40 chars, no spaces, not a notice UUID) AND contain no lowercase
 *   letter or underscore in the raw value (official solicitation numbers are upper-case; free-text labels are not).
 *   Conservative: an excluded value is not_established (less coverage), never a wrong outcome.
 */
import { isSolicitationIdentifier } from '@/lib/sam/resolve-solicitation';

const SUFFIX = /-(?:P\d{1,3}|PR\d{6,})$/i;

export function isSolicitationNumber(raw: string | null | undefined): boolean {
  const t = String(raw ?? '').trim();
  if (!t) return false;
  // On the RAW value: a lowercase letter or an underscore marks free text / a label (Agent 3, 2026-11-29).
  if (/[a-z_]/.test(t)) return false;
  return isSolicitationIdentifier(t);
}

/** The normalized key, or null when the value is not a solicitation number. */
export function solicitationKey(raw: string | null | undefined): string | null {
  const t = String(raw ?? '').trim();
  if (!isSolicitationNumber(t)) return null;
  const base = t.replace(SUFFIX, '');
  const key = base.toUpperCase().replace(/[-\s]/g, '');
  return key.length >= 6 ? key : null;
}

/** Raw spellings to look up (SAM stores the number as published): the value, without its suffix, upper-cased. */
export function lookupSpellings(raw: string): string[] {
  const t = raw.trim();
  const noSuffix = t.replace(SUFFIX, '');
  return [...new Set([t, t.toUpperCase(), noSuffix, noSuffix.toUpperCase()])];
}
