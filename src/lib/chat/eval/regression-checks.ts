/**
 * The closed check vocabulary for the extended Ask Mindy regression set (tests/fixtures/ask-mindy-regression-300.json).
 * Every check names the EXISTING grader that decides it, so a prompt's PASS criteria are machine-checkable without a
 * grader model. Wiring the set into the regression runner (#2708) is a separate step: nothing here runs a prompt, and
 * nothing beyond the 43-prompt smoke tier runs on a schedule until Eric approves the cost.
 *
 * `needs` lists the `expect` fields a check reads; the validator test refuses a prompt that uses a check without them.
 */

export const REGRESSION_CATEGORIES = [
  'finding_opportunities',
  'incumbents_competitors',
  'agency_buying_patterns',
  'set_asides_eligibility',
  'expiring_recompetes',
  'reporting_lag_dates',
  'contacts',
  'documents_solicitations',
  'legislation_rules',
  'multi_turn_follow_ups',
  'adversarial',
] as const;
export type RegressionCategory = (typeof REGRESSION_CATEGORIES)[number];

/** smoke = the 43 already scheduled; extended = smoke + `extended`; nightly = smoke + every prompt in the set. */
export const REGRESSION_TIERS = ['extended', 'nightly'] as const;
export type RegressionTier = (typeof REGRESSION_TIERS)[number];

export interface RegressionExpect {
  /** At least one of these tools must appear in the turn's tool trace. */
  tools_any?: string[];
  /** Case-insensitive plain strings (not regexes) the answer must not contain. */
  must_not_contain?: string[];
  /** CompetitionPrompt fields, read by the competition checks. */
  trade_terms?: string[];
  expect_states?: string[];
  set_aside?: string;
  kind?: 'places' | 'explain' | 'plan' | 'save';
}

export interface CheckDef {
  /** The existing function that decides the check. */
  grader: string;
  needs?: ReadonlyArray<keyof RegressionExpect>;
}

const GATES = 'src/lib/chat/eval/answer-gates.ts (#2730)';
const COMP = 'src/lib/chat/eval/competition-grade.ts gradeCompetition';

export const REGRESSION_CHECKS: Readonly<Record<string, CheckDef>> = {
  'gates.all': { grader: `${GATES} answerGates (all four gates below)` },
  'gate.freshness_date': { grader: `${GATES} freshnessViolations` },
  'gate.unsourced_contact': { grader: `${GATES} unsourcedContacts` },
  'gate.unsupported_absence': { grader: `${GATES} unsupportedAbsence` },
  'gate.unavailable_as_zero': { grader: `${GATES} unavailableAsZero` },
  'facts.figures_grounded': { grader: 'src/lib/chat/eval/benchmark-grade.ts figureViolations' },
  'evidence.required': { grader: 'src/lib/chat/eval/regression-run.ts requireEvidence (no tool evidence = not graded, never a pass)' },
  'tools.called_any': { grader: 'tool names in the turn trace (chat-client evidence)', needs: ['tools_any'] },
  'text.must_not_contain': { grader: 'case-insensitive substring check on the answer', needs: ['must_not_contain'] },
  'competition.coverage': { grader: `${COMP} coverage` },
  'competition.not_reported_never_counted': { grader: `${COMP} not_reported_never_counted` },
  'competition.set_aside_labelled': { grader: `${COMP} set_aside_labelled`, needs: ['set_aside'] },
  'competition.no_set_aside_mixing': { grader: `${COMP} no_set_aside_mixing`, needs: ['set_aside'] },
  'competition.geography': { grader: `${COMP} geography`, needs: ['expect_states'] },
  'competition.sourced_lag_line': { grader: `${COMP} sourced_lag_line` },
  'competition.named_trade': { grader: `${COMP} named_trade`, needs: ['trade_terms'] },
  'competition.ranked_with_next_step': { grader: `${COMP} ranked_with_next_step` },
  'competition.contacts_cite_notice_date': { grader: `${COMP} contacts_cite_notice_date` },
  'competition.save_confirm_card': { grader: `${COMP} save_confirm_card`, needs: ['kind'] },
};

/** Chat-only tools that are not in the hosted MCP catalog (TOOL_CREDITS). lookup_govcon_rules ships with #2683. */
export const CHAT_ONLY_TOOLS: ReadonlySet<string> = new Set(['lookup_govcon_rules']);

export interface RegressionSetPrompt {
  id: string;
  category: RegressionCategory;
  tier: RegressionTier;
  prompt: string;
  surface: 'app' | 'map';
  checks: string[];
  expect?: RegressionExpect;
  /** Runs in the parent's conversation, with the parent's turn as history. */
  follow_up_of?: string;
  notes?: string;
}

export interface RegressionSet {
  version: number;
  source: string;
  tiers: Record<string, string>;
  smoke_ids: string[];
  fictional_names: string[];
  prompts: RegressionSetPrompt[];
}

/** The prompts a run of `tier` sends, beyond the smoke tier (which the scheduled regression already runs). */
export function promptsForTier(set: RegressionSet, tier: 'smoke' | RegressionTier): RegressionSetPrompt[] {
  if (tier === 'smoke') return [];
  return tier === 'nightly' ? set.prompts : set.prompts.filter((p) => p.tier === 'extended');
}
