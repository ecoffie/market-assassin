import type { WorkedOutcome } from './worked-outcomes';

/**
 * The ONE placeholder story, for the design-fixture page only (/design-fixtures/worked-outcome,
 * noindex, 404 in production). It is not a customer: every field is bracketed sample text, it has no
 * permission, and isPublishable() returns false for it. Never add it to WORKED_OUTCOMES.
 */
export const PLACEHOLDER_OUTCOME: WorkedOutcome = {
  slug: 'example',
  headline: '[Headline: what changed for this company, in one plain sentence]',
  descriptor: '[Example company: size, what they sell, where]',
  before:
    '[Where they were before Mindy: what they were trying to win, what was in the way, how they were finding work.]',
  found: [
    '[What Mindy surfaced: an opportunity, an expiring contract, a buyer, a teaming partner]',
    '[A second finding, with the record it came from]',
  ],
  did: [
    '[What the company did with it: a call, a capability statement, a bid, a teaming agreement]',
    '[A second action]',
  ],
  whereItStands: {
    stage: 'pursuing',
    detail: '[Where it stands now, stated plainly. A win is claimed only when it is on the record.]',
  },
  sources: [{ label: '[Source for each figure, e.g. the award record]' }],
  permission: null,
};
