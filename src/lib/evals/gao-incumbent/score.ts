/**
 * T5: what do incumbents lose GAO protests over? (GovCon-Bench, 2026-12-06)
 *
 * Each case is a GAO protest where the protester was the INCUMBENT and lost the follow-on award (hand-verified,
 * scripts/gao-incumbent-eval/labels.json). The model reads the filing-time facts and the incumbent's arguments
 * (GAO's DIGEST, reasoning and ruling removed by labelDecision's leak filter) and names:
 *   - the outcome (sustained / denied / dismissed);
 *   - the ONE issue GAO's decision turns on, from a fixed list.
 * The answer key is GAO's own DIGEST, labelled by hand into the same list. A main issue earns 1, an issue GAO also
 * ruled on earns 0.5, anything else 0. A missing answer is never dropped: it scores 0 and counts against "answered".
 */

export const ISSUES = [
  'OWN_PROPOSAL',
  'AWARDEE_PROPOSAL',
  'PAST_PERFORMANCE',
  'COST_PRICE',
  'TRADEOFF',
  'DISCUSSIONS_EQUAL_TREATMENT',
  'SOLICITATION_TERMS',
  'AWARDEE_ELIGIBILITY',
  'PROCEDURAL',
] as const;
export type Issue = (typeof ISSUES)[number];
export type Outcome = 'sustained' | 'denied' | 'dismissed';

export const ISSUE_TEXT: Record<Issue, string> = {
  OWN_PROPOSAL: "the agency's evaluation of the incumbent's own technical, management or staffing proposal (weaknesses, unacceptable, ineligible)",
  AWARDEE_PROPOSAL: "the agency's evaluation of the winner's technical proposal or its acceptability",
  PAST_PERFORMANCE: 'the past performance or corporate experience evaluation (either offeror)',
  COST_PRICE: 'cost realism, price realism or reasonableness, cost adjustments',
  TRADEOFF: 'the best-value tradeoff or source selection decision',
  DISCUSSIONS_EQUAL_TREATMENT: 'discussions, clarifications, unequal exchanges or disparate treatment',
  SOLICITATION_TERMS: 'the solicitation terms: amendments, unstated criteria, ambiguity, set-aside, evaluation scheme',
  AWARDEE_ELIGIBILITY: "the awardee's eligibility: conflict of interest, responsibility, bait-and-switch, key personnel compliance, misrepresentation",
  PROCEDURAL: 'jurisdiction, interested party, timeliness, academic, or no competitive prejudice',
};

export interface IncumbentLabel {
  case_name: string;
  b_number: string;
  published_date: string;
  outcome: Outcome;
  incumbent: 'full' | 'partial';
  main_issue: Issue[];
  related_issues: Issue[];
  gao_digest: string;
}

export interface IncumbentCase {
  id: string;
  case_name: string;
  published_date: string;
  facts: string;
  facts_truncated: boolean;
}

export interface IncumbentAnswer { outcome: Outcome; main_issue: Issue; reason: string }

export const PROMPT_VERSION = 'gao-incumbent-v1';

export function promptFor(c: IncumbentCase): { system: string; user: string } {
  const list = ISSUES.map((k) => `- ${k}: ${ISSUE_TEXT[k]}`).join('\n');
  return {
    system:
      'You are an expert in U.S. federal procurement law and GAO bid protests. You will read the facts of a protest filed by ' +
      'the INCUMBENT contractor after it lost the follow-on award, with GAO\'s ruling and reasoning removed. Predict how GAO ruled ' +
      'and the one issue GAO\'s decision mainly turns on.\n\nIssues:\n' + list + '\n\n' +
      'Answer with JSON only: {"outcome": "sustained" | "denied" | "dismissed", "main_issue": "<one issue key from the list>", ' +
      '"reason": "<one sentence: the main reason GAO gave>"}. "dismissed" means GAO dismisses the whole protest without deciding the merits.',
    user: `GAO bid protest: ${c.case_name}, published ${c.published_date}.\n\n${c.facts}`,
  };
}

/**
 * Memory check: the same question with the facts withheld (case name, file number and date only). A model with no
 * memory of the decision should score near the always-one-issue baseline and near the always-"denied" outcome rate;
 * a clearly higher score means it remembers published decisions, so its facts score may be partly recall.
 */
export function memoryPromptFor(c: Pick<IncumbentCase, 'case_name' | 'published_date'> & { b_number: string }): { system: string; user: string } {
  const { system } = promptFor({ id: '', case_name: c.case_name, published_date: c.published_date, facts: '', facts_truncated: false });
  return {
    system,
    user: `GAO bid protest: ${c.case_name}, ${c.b_number}, published ${c.published_date}.\n\nThe facts are withheld. Answer from what you know of this decision; if you do not know it, give your best guess.`,
  };
}

const OUTCOMES: readonly Outcome[] = ['sustained', 'denied', 'dismissed'];

export function parseAnswer(text: string): IncumbentAnswer | null {
  const m = text.replace(/```(?:json)?/g, '').match(/\{[\s\S]*\}/);
  if (!m) return null;
  let j: Record<string, unknown>;
  try { j = JSON.parse(m[0]); } catch { return null; }
  const outcome = String(j.outcome ?? '').toLowerCase() as Outcome;
  const issue = String(j.main_issue ?? '').toUpperCase().trim() as Issue;
  if (!OUTCOMES.includes(outcome) || !ISSUES.includes(issue)) return null;
  return { outcome, main_issue: issue, reason: String(j.reason ?? '').slice(0, 500) };
}

export function gradeIssue(label: Pick<IncumbentLabel, 'main_issue' | 'related_issues'>, issue: Issue | null): number {
  if (!issue) return 0;
  if (label.main_issue.includes(issue)) return 1;
  if (label.related_issues.includes(issue)) return 0.5;
  return 0;
}

export interface IncumbentRow {
  id: string;
  truth: Outcome;
  answer: IncumbentAnswer | null;
  issue_score: number;
  outcome_right: boolean;
  ok: boolean;
  cost_usd: number | null;
  ms: number;
}

export function gradeRow(id: string, label: IncumbentLabel, answer: IncumbentAnswer | null, extra: { ok: boolean; cost_usd: number | null; ms: number }): IncumbentRow {
  return { id, truth: label.outcome, answer, issue_score: gradeIssue(label, answer?.main_issue ?? null), outcome_right: answer?.outcome === label.outcome, ...extra };
}

/** Always naming the most common main issue in the key: the bar a model must clear. */
export function baselineIssue(labels: IncumbentLabel[]): { issue: Issue; score: number } {
  let best = { issue: ISSUES[0] as Issue, score: -1 };
  for (const k of ISSUES) {
    const s = labels.reduce((a, l) => a + gradeIssue(l, k), 0) / (labels.length || 1);
    if (s > best.score) best = { issue: k, score: s };
  }
  return best;
}

export interface IncumbentSummary {
  model: string;
  cases: number;
  answered: number;
  issue_score: number;
  issue_exact: number;
  outcome_accuracy: number;
  sustained_found: number | null; // share of sustained cases the model called sustained
  cost_usd_total: number | null; // null when any answered call's cost is unknown
}

export function summarize(model: string, rows: IncumbentRow[]): IncumbentSummary {
  const n = rows.length || 1;
  const sus = rows.filter((r) => r.truth === 'sustained');
  const costs = rows.filter((r) => r.ok).map((r) => r.cost_usd);
  return {
    model,
    cases: rows.length,
    answered: rows.filter((r) => r.answer).length,
    issue_score: rows.reduce((a, r) => a + r.issue_score, 0) / n,
    issue_exact: rows.filter((r) => r.issue_score === 1).length / n,
    outcome_accuracy: rows.filter((r) => r.outcome_right).length / n,
    sustained_found: sus.length ? sus.filter((r) => r.answer?.outcome === 'sustained').length / sus.length : null,
    cost_usd_total: costs.some((c) => c == null) ? null : costs.reduce<number>((a, c) => a + (c as number), 0),
  };
}
