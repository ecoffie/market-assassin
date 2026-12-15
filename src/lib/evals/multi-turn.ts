/**
 * Multi-turn cases for the in-app eval runner (scripts/eval/app-arm/run.mts).
 *
 * Why: in the 30-day production count Eric ran on 2026-12-15, 210 of 321 real customer messages (65%) were later turns
 * on an earlier answer ("now narrow that to Georgia", "write the email to that office"). A single-turn runner never
 * tests them. A case can now carry earlier turns; the runner sends them in one chat session, in order, and grades
 * ONLY the last answer.
 *
 * Two ways to write one:
 *  - `turns`: the earlier customer messages, oldest first, then `prompt` is the graded last turn.
 *  - `follow_up_of`: the pool format (tests/fixtures/ask-mindy-regression-300.json); the chain is resolved by id.
 *
 * Grading evidence for the last answer is every tool result from every turn of the session (the customer saw them
 * all, and the model may rely on them). An EARLIER ANSWER'S TEXT is never evidence: it may itself be invented, and
 * a later answer that repeats an invented figure is still wrong.
 */

export interface TurnCase { id: string; prompt: string; turns?: string[]; follow_up_of?: string }

/** Earlier customer messages of a case, oldest first, then its own prompt last. Throws on a broken or circular chain. */
export function caseTurns(c: TurnCase, byId: ReadonlyMap<string, TurnCase> = new Map()): string[] {
  if (c.turns !== undefined && c.follow_up_of) throw new Error(`${c.id}: use turns or follow_up_of, not both`);
  if (c.turns) {
    if (c.turns.some((t) => typeof t !== 'string' || !t.trim())) throw new Error(`${c.id}: every earlier turn must be a non-empty message`);
    return [...c.turns, c.prompt];
  }
  const chain: string[] = [c.prompt];
  const seen = new Set([c.id]);
  let cur = c;
  while (cur.follow_up_of) {
    const parent = byId.get(cur.follow_up_of);
    if (!parent) throw new Error(`${c.id}: follow_up_of ${cur.follow_up_of} is not in the prompt file`);
    if (seen.has(parent.id)) throw new Error(`${c.id}: follow-up chain loops at ${parent.id}`);
    seen.add(parent.id);
    if (parent.turns?.length) throw new Error(`${c.id}: parent ${parent.id} uses turns; chain one way only`);
    chain.unshift(parent.prompt);
    cur = parent;
  }
  return chain;
}

export interface TurnResult {
  answer: string;
  evidence: unknown[];
  error: string | null;
  /** null = this turn's cost is unmeasured. */
  cost_usd: number | null;
  ttft_ms: number | null;
  notices: string[];
}

/**
 * One graded record from a session's turns. The answer, time to first token and engine notices are the LAST turn's.
 * Evidence is every turn's tool results. Cost is the session's total, and unmeasured (null) when any turn's is. An
 * error on any turn is the record's error, so a session whose earlier turn failed is never graded as a clean pass.
 */
export function mergeTurns(turns: TurnResult[]): { answer: string; evidence: unknown[]; error: string | null; cost_usd: number | null; ttft_ms: number | null; notices: string[]; turn_count: number } {
  if (!turns.length) return { answer: '', evidence: [], error: 'no turns ran', cost_usd: null, ttft_ms: null, notices: [], turn_count: 0 };
  const last = turns[turns.length - 1];
  const failed = turns.findIndex((t) => t.error);
  const costs = turns.map((t) => t.cost_usd);
  return {
    answer: last.answer,
    evidence: turns.flatMap((t) => t.evidence),
    error: failed >= 0 ? (turns.length > 1 ? `turn ${failed + 1} of ${turns.length}: ${turns[failed].error}` : turns[failed].error) : null,
    cost_usd: costs.every((x): x is number => typeof x === 'number') ? costs.reduce((a, b) => a + b, 0) : null,
    ttft_ms: last.ttft_ms,
    notices: last.notices,
    turn_count: turns.length,
  };
}
