import { noPermission, type WorkedOutcome } from './worked-outcomes';

/**
 * The ONE placeholder story, for the design-fixture page only (/design-fixtures/worked-outcome,
 * noindex, 404 in production). It is not a customer: every field is bracketed sample text, it has no
 * permission on any surface, and isPublishable() returns false for it. Never add it to WORKED_OUTCOMES.
 */
export const PLACEHOLDER_OUTCOME: WorkedOutcome = {
  slug: 'example',
  headline: '[Headline: what changed for this company, in one plain sentence]',
  descriptor: '[Example company: size, what they sell, where]',
  beliefBefore:
    '[Before: what they believed about federal work before Mindy, and what that belief cost them.]',
  specificFinding:
    '[Found: the one specific thing Mindy surfaced, naming the office, the contract, the amount or the date. Mindy’s part only.]',
  specifics: {},
  whatTheyDid:
    '[Did: what the person did with it (the call, the capability statement, the bid). Their part only.]',
  whereItStands: {
    stage: 'pursuing',
    detail: '[Where it stands now, stated plainly. A win is claimed only with a linked award record.]',
  },
  sources: [{ label: '[Source for each specific, e.g. the award record]' }],
  permission: noPermission(),
  consideration: 'none',
  followUp: { afterDays: 60, done: false },
};
