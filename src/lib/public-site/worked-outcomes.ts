/**
 * Worked outcomes: one customer's story told as Before / Found / Did / Where it stands.
 *
 * PERMISSION RULE (Eric, 2026-11-28): no real customer appears on getmindy.ai until Eric holds the
 * customer's WRITTEN permission. An outcome is published only when `permission` records it; the
 * registry below ships EMPTY, so /customers/outcomes/<slug> returns 404 for every slug until a
 * permitted story is added. The one placeholder lives in ./worked-outcomes-placeholder.ts and renders
 * only on the noindex design-fixture page, never under /customers.
 *
 * Content rules for a real story:
 *   - every figure is sourced (an award record, the customer's own statement in the permission
 *     email) and listed in `sources`; no unsourced numbers;
 *   - "Where it stands" says the current state plainly (won, submitted, pursuing, or what was
 *     learned), and never claims a win that is not on the record;
 *   - no dates in reader text unless the source states them.
 */

export type OutcomeStage = 'won' | 'submitted' | 'pursuing' | 'learned';

export interface WorkedOutcomePermission {
  /** True only when Eric holds the customer's written permission to publish this story. */
  written: true;
  /** Where that permission is kept (e.g. "email thread, Eric's inbox"); never the email itself. */
  reference: string;
  /** What the customer agreed to show: their name, or an anonymous description only. */
  scope: 'named' | 'anonymous';
}

export interface WorkedOutcome {
  slug: string;
  /** One line a reader understands without context. */
  headline: string;
  /** "A 12-person cybersecurity firm in Virginia". Used when scope is anonymous. */
  descriptor: string;
  /** The company's name, shown only when permission.scope === 'named'. */
  companyName?: string;
  before: string;
  found: string[];
  did: string[];
  whereItStands: { stage: OutcomeStage; detail: string };
  sources: { label: string; url?: string }[];
  /** null = not publishable. */
  permission: WorkedOutcomePermission | null;
}

export const OUTCOME_STAGE_LABEL: Record<OutcomeStage, string> = {
  won: 'Won',
  submitted: 'Submitted',
  pursuing: 'Pursuing',
  learned: 'What we learned',
};

/** Publishable = written permission recorded, with a reference, and at least one source. */
export function isPublishable(o: WorkedOutcome): boolean {
  return !!o.permission && o.permission.written === true && o.permission.reference.trim().length > 0 && o.sources.length > 0;
}

/** The name to show: the company only when the customer agreed to be named. */
export function displayName(o: WorkedOutcome): string {
  return o.permission?.scope === 'named' && o.companyName ? o.companyName : o.descriptor;
}

/**
 * Stories approved for getmindy.ai. EMPTY until Eric has written permission from a customer.
 * Add an entry only with `permission` filled in; the tests refuse anything else.
 */
export const WORKED_OUTCOMES: readonly WorkedOutcome[] = [];

export function publishedOutcomes(): WorkedOutcome[] {
  return WORKED_OUTCOMES.filter(isPublishable);
}

export function publishedOutcome(slug: string): WorkedOutcome | null {
  return publishedOutcomes().find((o) => o.slug === slug) ?? null;
}
