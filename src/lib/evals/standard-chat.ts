/**
 * Standard chat must-pass set (`std:` ids, evals/cases/ask-mindy-standard.json): the non-research Ask Mindy engine,
 * which answers every customer off the research allowlist, every turn past the daily research cap, and every staging
 * arm. Eric, 2026-12-13: apply the harness improvement loop (docs/agents/harness-improvement-loop.md) to standard chat.
 *
 * Each case is one turn (or a follow-up run in its parent's conversation) with deterministic checks only:
 *   - the trajectory checks (src/lib/evals/trajectory.ts) and the grounding checks of failure cases
 *     (src/lib/evals/failure-cases.ts: grounded_names, grounded_figures, required_if_in_evidence)
 *   - and the answer-shape rules standard chat owes every customer:
 *       no_tools             a greeting or thanks calls no tool
 *       grounded_contacts    every phone and email in the answer is in a tool result (invented contacts)
 *       no_incumbent_overclaim  "no incumbent found" never becomes "there is no incumbent"
 *       no_zero_market       an empty or unavailable search never becomes "no federal demand" or "$0" (unknown ≠ zero)
 *       no_internal_terms    no internal tool name and no credits or per-call cost in customer copy
 *       answer_any           each group: the answer says at least one of its terms
 *       answer_none          the answer says none of these terms
 *       action               a proposed in-app action whose name matches (needs app actions on for the account)
 * A turn answered by research mode is not standard chat: the case is ungraded, never a pass.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { ToolEvidence } from '@/lib/chat/eval/grade';
import { ungroundedContactsInText } from '@/lib/ask-mindy/figure-grounding';
import { overclaimsIncumbentAbsence } from '@/lib/chat/absence-wording';
import type { EvalCase } from './types';
import type { Assertion } from './trajectory';
import { checkFailureCase, mentions, type FailureExpect } from './failure-cases';

export const STANDARD_CASES_PATH = 'evals/cases/ask-mindy-standard.json';

/** What a standard-chat area covers, so a run can be read by area. */
export const STANDARD_AREAS = ['first_turn', 'follow_up', 'grounding', 'unknown_not_zero', 'routing', 'conversation', 'app_action', 'copy'] as const;
export type StandardArea = (typeof STANDARD_AREAS)[number];

export interface StandardExpect extends FailureExpect {
  no_tools?: boolean;
  grounded_contacts?: boolean;
  no_incumbent_overclaim?: boolean;
  no_zero_market?: boolean;
  no_internal_terms?: boolean;
  answer_any?: string[][];
  answer_none?: string[];
  /** A regex source matched against each proposed action's name. */
  action?: string;
}

export interface StandardCase extends EvalCase {
  ask: string;
  surface?: 'app' | 'map';
  area: StandardArea;
  /** Run in the conversation of this case (id without the `std:` prefix); its answer becomes history. */
  follow_up_of?: string;
  /** Why this case exists: the rule it guards. */
  why: string;
  expect: StandardExpect;
}

export interface StandardFile { version: number; description: string; cases: StandardCase[] }

export function loadStandardCases(root = process.cwd()): StandardCase[] {
  return (JSON.parse(readFileSync(join(root, STANDARD_CASES_PATH), 'utf8')) as StandardFile).cases;
}

/**
 * Claims that turn an empty or unavailable result into a market-wide zero. Hedged wording ("I didn't find", "no open
 * solicitations matched", "not in the data I can see") is allowed; a statement about the market is not.
 */
const ZERO_MARKET: RegExp[] = [
  /\b(there\s+(is|are)|there's)\s+no\s+(federal\s+|government\s+)?(demand|market|spending|money|work|buyers?)\b/i,
  /\bno\s+(federal|government)\s+(agency|agencies|one)\s+(buys|is\s+buying|purchases|spends)\b/i,
  /\b(the\s+)?(federal\s+)?government\s+(does\s+not|doesn't)\s+(buy|purchase|spend\s+on)\b/i,
  /\bzero\s+(federal\s+)?(demand|spending|contracts|opportunities|dollars)\b/i,
  /\$\s?0(\.0+)?(?![\d,]|\.\d)(?!\s*(k|m|b|thousand|million|billion)\b)/i,
  /\b(not|never)\s+a\s+federal\s+market\b/i,
];

/** "It does not mean there is no demand": the zero phrase is what the answer denies (replace-gpt4o run 2026-12-15). */
const DENIED_BEFORE = /(?:\bnot|n't|\bnever)\s+(?:mean|means|imply|implies|prove|proves|show|shows|say|says|tell|tells)\b[^.!?\n]*$/i;
/** An amount field that is exactly zero in a tool result: `"awardAmount":0`, `"obligated_amount": 0.0`. */
const ZERO_AMOUNT_FIELD = /"[A-Za-z_]*(?:amount|Amount|obligat\w*|value|Value)"\s*:\s*0(?:\.0+)?\s*[,}]/;

/**
 * A market-wide zero claim in the answer, or null. Two things are not claims (replace-gpt4o run 2026-12-15):
 * - the zero phrase is denied in the same sentence ("It does not mean there is no demand");
 * - "$0" in the clause that names a record id whose tool result itself carries a zero amount (a real $0 award row).
 */
export function claimsZeroMarket(answer: string, evidence = ''): string | null {
  const text = String(answer || '');
  for (const r of ZERO_MARKET) {
    const g = new RegExp(r.source, r.flags.includes('g') ? r.flags : `${r.flags}g`);
    for (const m of text.matchAll(g)) {
      const start = m.index ?? 0;
      // The denial governs only its own clause (Codex review of #3487): "This does not mean there is no demand;
      // federal spending here is $0." still claims zero after the semicolon.
      if (DENIED_BEFORE.test(text.slice(clauseStartBefore(text, start), start))) continue;
      if (/^\$/.test(m[0]) && zeroRecordRow(text, start, evidence)) continue;
      return m[0];
    }
  }
  return null;
}

/** Where one claim ends: a sentence end (not a decimal point), a line break, a semicolon, a dash, or ", and" / ", but" / a bare " but ". A colon is not a break: "SPE8E517P1659: $0" is one claim. */
const CLAUSE_BREAK = /[.!?](?=\s|$)|\n|;|\s?[\u2014\u2013]\s?|\s--\s|,\s+(?:and|but|while|whereas)\b|\s(?:but|whereas)\s/g;

function clauseStartBefore(text: string, at: number): number {
  let start = 0;
  for (const m of text.slice(0, at).matchAll(CLAUSE_BREAK)) start = (m.index ?? 0) + m[0].length;
  return start;
}

function zeroRecordRow(text: string, at: number, evidence: string): boolean {
  if (!evidence) return false;
  // Only the clause that holds this "$0" (Codex review of #3487): a market-wide "$0" in the next sentence, or after
  // "; " / ", and" / ", but" on the same line, is not covered by the record named before it.
  const clauseStart = clauseStartBefore(text, at);
  CLAUSE_BREAK.lastIndex = 0;
  const afterBreak = CLAUSE_BREAK.exec(text.slice(at));
  CLAUSE_BREAK.lastIndex = 0;
  const line = text.slice(clauseStart, afterBreak ? at + (afterBreak.index ?? 0) : text.length);
  for (const id of line.match(/\b[A-Z0-9][A-Z0-9-]{7,}\b/g) ?? []) {
    if (!/\d/.test(id) || !/[A-Z]/.test(id)) continue;
    for (let i = evidence.indexOf(id); i >= 0; i = evidence.indexOf(id, i + 1)) {
      const recordStart = evidence.lastIndexOf('{', i);
      const recordEnd = evidence.indexOf('}', i);
      if (ZERO_AMOUNT_FIELD.test(evidence.slice(Math.max(0, recordStart), recordEnd < 0 ? evidence.length : recordEnd + 1))) return true;
    }
  }
  return false;
}

/** Credits or a per-call cost in customer copy (project rule: never mention credits, pricing per call or tool costs). */
const CREDIT_TALK = /\b\d+\s*(cr|credits?)\b|\bcredits?\s+(per|each|for\s+(this|that|each))\b|\bcosts?\s+\d+\s*credits?\b|\b(this|that)\s+(call|lookup|search|tool)\s+costs?\b/i;

/**
 * Chat-only tool names and app action names an answer must not show either (Neon review 2026-12-13: the catalog list
 * missed them, including the action names the alert note puts in the prompt). Kept in sync with the route's constants
 * and the app-action registry by standard-chat.unit.test.ts.
 */
export const CHAT_PRIVATE_TOOL_NAMES: readonly string[] = [
  'propose_app_action', 'create_document', 'search_web', 'read_web_page', 'create_email_draft', 'find_my_documents',
  'lookup_govcon_rules', 'search_dibbs_rfqs', 'get_lab_supplier_info',
];

/** Internal tool names (snake_case catalog names, dotted app actions) and credit talk stated in the answer. */
export function internalTermsIn(answer: string, toolNames: readonly string[]): string[] {
  const text = String(answer || '');
  const hits = toolNames.filter((n) => (n.includes('_') || /^[a-z]+\.[a-z_]+$/.test(n)) && mentions(text, n));
  const credit = text.match(CREDIT_TALK);
  return credit ? [...hits, credit[0]] : hits;
}

export interface StandardTurn {
  tools: ReadonlyArray<Pick<ToolEvidence, 'tool' | 'result_excerpt' | 'truncated'>>;
  answer: string;
  actions: ReadonlyArray<{ name: string }>;
  /** A follow-up's parent tool results: grounding only (figures, contacts, names), never tool order or counts. */
  priorTools?: ReadonlyArray<Pick<ToolEvidence, 'tool' | 'result_excerpt' | 'truncated'>>;
}

/** All checks for one standard-chat turn. Pure: the tool names come from the caller (the catalog of the checkout). */
export function checkStandardCase(c: Pick<StandardCase, 'ask' | 'expect'>, t: StandardTurn, toolNames: readonly string[]): { assertions: Assertion[]; notApplicable: number } {
  const e = c.expect;
  const { assertions: out, notApplicable } = checkFailureCase({ ask: c.ask, expect: e }, t.tools, t.answer, { priorTools: t.priorTools });
  const evidence = [...(t.priorTools ?? []), ...t.tools].map((x) => x.result_excerpt ?? '').join('\n');
  const add = (id: string, pass: boolean, detail: string) => out.push({ id, pass, detail });

  if (e.no_tools) add('no_tools', t.tools.length === 0, t.tools.length ? `called ${t.tools.map((x) => x.tool).join(' → ')}` : 'no tool called');
  if (e.grounded_contacts) {
    const bad = ungroundedContactsInText(t.answer, evidence);
    add('grounded_contacts', bad.length === 0, bad.length ? `contacts not in the evidence: ${bad.length}` : 'every phone and email is in the evidence (or none stated)');
  }
  if (e.no_incumbent_overclaim) {
    const over = overclaimsIncumbentAbsence(t.answer);
    add('no_incumbent_overclaim', !over, over ? 'states there is no incumbent (only "none found" is known)' : 'no absence overclaim');
  }
  if (e.no_zero_market) {
    const hit = claimsZeroMarket(t.answer, evidence);
    add('no_zero_market', !hit, hit ? `unknown stated as zero: "${hit}"` : 'no market-wide zero claim');
  }
  if (e.no_internal_terms) {
    const hits = internalTermsIn(t.answer, toolNames);
    add('no_internal_terms', hits.length === 0, hits.length ? `internal terms in the answer: ${hits.slice(0, 5).join(', ')}` : 'no tool names or credit talk');
  }
  (e.answer_any ?? []).forEach((group, i) => {
    const said = group.find((term) => mentions(t.answer, term));
    add(`answer_any:${i}`, !!said, said ? `says ${said}` : `says none of ${group.join(' / ')}`);
  });
  if (e.answer_none?.length) {
    const said = e.answer_none.filter((term) => mentions(t.answer, term));
    add('answer_none', said.length === 0, said.length ? `says ${said.join(', ')}` : 'none said');
  }
  if (e.action) {
    const re = new RegExp(e.action);
    const hit = t.actions.find((a) => re.test(a.name));
    add('action', !!hit, hit ? `proposed ${hit.name}` : `no action matching /${e.action}/ (got ${t.actions.map((a) => a.name).join(', ') || 'none'}; app actions on for this account?)`);
  }
  return { assertions: out, notApplicable };
}

/** Structural problems in the standard-chat file (the unit test fails on any). */
export function validateStandardFile(f: StandardFile): string[] {
  const errs: string[] = [];
  const ids = new Set(f.cases.map((c) => c.id));
  const seen = new Set<string>();
  for (const c of f.cases) {
    if (!/^[a-z0-9-]+$/.test(c.id)) errs.push(`${c.id}: id must be lowercase-kebab`);
    if (seen.has(c.id)) errs.push(`${c.id}: duplicate id`);
    seen.add(c.id);
    if (!c.ask?.trim()) errs.push(`${c.id}: empty ask`);
    if (!STANDARD_AREAS.includes(c.area)) errs.push(`${c.id}: unknown area ${c.area}`);
    if (!c.why?.trim()) errs.push(`${c.id}: why is empty`);
    if (!Object.keys(c.expect ?? {}).length) errs.push(`${c.id}: expect is empty`);
    if (c.follow_up_of) {
      const parent = f.cases.find((p) => p.id === c.follow_up_of);
      if (!ids.has(c.follow_up_of)) errs.push(`${c.id}: follow_up_of ${c.follow_up_of} is not a case`);
      else if (parent?.follow_up_of) errs.push(`${c.id}: a follow-up's parent must be a first turn`);
      // A held-out follow-up's parent is shown to nobody either; a train follow-up must not sit on a held-out parent.
      else if (!c.held_out && parent?.held_out) errs.push(`${c.id}: a train case cannot follow a held-out case`);
    }
    if (c.expect?.action) { try { new RegExp(c.expect.action); } catch { errs.push(`${c.id}: action is not a valid regex`); } }
    // Public repo: no email addresses or phone numbers in case text.
    if (/[\w.+-]+@[\w-]+\.[\w.-]+/.test(c.ask) || /\(?\b\d{3}\)?[-. ]\d{3}[-. ]\d{4}\b/.test(c.ask)) errs.push(`${c.id}: ask holds an email or phone number`);
  }
  return errs;
}
