/**
 * The incumbent a daily briefing shows must be a holder the data names (2026-12-25 length run of the daily briefing
 * on gpt-6-luna: on R&D / BAA / grant rows the model wrote "research grant opportunity", "R&D BAA" and
 * "Not applicable — research grant opportunity" into the incumbent field, where a customer reads a holder's name).
 * Model-agnostic and deterministic, like date-grounding.ts:
 *   - "None", "Unknown", "No incumbent" and the like are kept as written (they name nobody);
 *   - a name is kept when the input names it as written, or ignoring case, punctuation and the legal suffix
 *     (Inc / LLC / Corp), or
 *     when it is the initials of a holder the input names ("QFS" for "QUILLON FEDERAL SYSTEMS LLC");
 *   - any other text is dropped. When nothing remains the field says INCUMBENT_NOT_IDENTIFIED: the holder was not
 *     identified in the data. It never says there is no holder (unknown is never zero), because a real holder spelled
 *     in a way the data does not show can land here too.
 * Pure.
 */
import type { AIBriefingOpportunity } from './ai-briefing-generator';
import { companyIn, incumbentNames, words } from '../eval/daily-grounding';

export const INCUMBENT_NOT_IDENTIFIED = 'Not identified in the data';

const LEGAL_WORDS = new Set(['inc', 'llc', 'l', 'c', 'corp', 'corporation', 'company', 'co', 'ltd', 'llp', 'lp', 'pllc']);
const LINK_WORDS = new Set(['and', '&', 'of', 'the', 'for']);

/** Initials a holder is commonly written as: with and without link words, legal suffix never counted. */
export function holderInitials(name: string): string[] {
  const w = words(name).split(' ').filter((x) => x && !LEGAL_WORDS.has(x));
  const all = w.map((x) => x[0]).join('');
  const core = w.filter((x) => !LINK_WORDS.has(x)).map((x) => x[0]).join('');
  return [...new Set([all, core])].filter((s) => s.length >= 2);
}

/** One incumbent field, grounded in `evidence` (the user prompt the model was given) and the holders it names. */
export function groundIncumbent(field: unknown, evidence: string, holders: readonly string[] = []): string {
  if (typeof field !== 'string' || !field.trim()) return INCUMBENT_NOT_IDENTIFIED;
  const names = incumbentNames(field);
  if (!names.length) return field;
  const ev = words(evidence);
  const initials = new Set(holders.flatMap(holderInitials));
  // The unchanged name first: companyIn drops the legal word from the name only, so a holder whose legal word sits
  // inside its name ("CACI, INC. - FEDERAL") would not match an exact copy of itself.
  const exact = (n: string) => { const w = words(n); return w !== '' && ` ${ev} `.includes(` ${w} `); };
  const named = (n: string) => exact(n) || companyIn(n, ev) || initials.has(n.toLowerCase().replace(/[^a-z0-9]/g, ''));
  const kept = names.filter(named);
  if (kept.length === names.length) return field;
  return kept.length ? kept.join('; ') : INCUMBENT_NOT_IDENTIFIED;
}

/** Every opportunity's incumbent grounded in the briefing's input. */
export function groundBriefingIncumbents<T extends Pick<AIBriefingOpportunity, 'incumbent'>>(
  opps: readonly T[], evidence: string, holders: readonly string[] = [],
): T[] {
  return opps.map((o) => ({ ...o, incumbent: groundIncumbent(o.incumbent, evidence, holders) }));
}
