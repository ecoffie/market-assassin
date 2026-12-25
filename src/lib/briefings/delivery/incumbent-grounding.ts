/**
 * The incumbent a daily briefing shows must be a company named in the data the model was given (2026-12-25 length
 * run of the daily briefing on gpt-6-luna: on R&D / BAA / grant rows the model wrote "research grant opportunity",
 * "R&D BAA" and "Not applicable — research grant opportunity" into the incumbent field, where a customer reads a
 * holder's name). Model-agnostic and deterministic, like date-grounding.ts:
 *   - "None", "Unknown", "No incumbent" and the like are kept as written (they name nobody);
 *   - each name that is in the input is kept; a name that is not is dropped;
 *   - when nothing named remains, the field says INCUMBENT_NOT_IN_DATA. It never says a holder is absent, only
 *     that the data names none (unknown is never zero).
 * Pure.
 */
import type { AIBriefingOpportunity } from './ai-briefing-generator';
import { companyIn, incumbentNames, words } from '../eval/daily-grounding';

export const INCUMBENT_NOT_IN_DATA = 'None named in the data';

/** One incumbent field, grounded in `evidence` (the user prompt the model was given). */
export function groundIncumbent(field: unknown, evidence: string): string {
  if (typeof field !== 'string' || !field.trim()) return INCUMBENT_NOT_IN_DATA;
  const names = incumbentNames(field);
  if (!names.length) return field;
  const ev = words(evidence);
  const kept = names.filter((n) => companyIn(n, ev));
  if (kept.length === names.length) return field;
  return kept.length ? kept.join('; ') : INCUMBENT_NOT_IN_DATA;
}

/** Every opportunity's incumbent grounded in the briefing's input. */
export function groundBriefingIncumbents<T extends Pick<AIBriefingOpportunity, 'incumbent'>>(opps: readonly T[], evidence: string): T[] {
  return opps.map((o) => ({ ...o, incumbent: groundIncumbent(o.incumbent, evidence) }));
}
