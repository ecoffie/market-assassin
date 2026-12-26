import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { sameModel } from './effective-model-report';

/**
 * A ceiling entry that cites a saved per-call run file must match it: the recorded longest output is the largest
 * output in that file for that slot, every call there names the slot's model and none stopped at the limit.
 * A narrative evidence string alone cannot be checked (Codex on #3687).
 */
type Ceiling = { model: string; longest_output_tokens: number | null; ceiling_tokens: number | null; evidence: string | null };
type Call = { model: string; output_tokens: number; max_tokens?: number; finish?: string | null; fallback?: boolean; failed?: boolean };
type Turn = { case: string; planner_calls: Call[]; answer: Call };

const root = join(__dirname, '..', '..', '..');
const ceilings = (JSON.parse(readFileSync(join(__dirname, 'model-output-ceilings.json'), 'utf8')) as { slots: Record<string, Ceiling> }).slots;
const RUN_FILE = 'docs/benchmarks/gpt4o-exit/lengths-8811977.json';
const BID_FILE = 'docs/benchmarks/gpt4o-exit/bid-lengths-8374072.json';
const read = (f: string) => JSON.parse(readFileSync(join(root, f), 'utf8'));
const run = read(RUN_FILE);
const bid = read(BID_FILE);
const turns = (cfg: string): Turn[] => run.askMindy.configs[cfg].turns;

// Each slot that cites a run file, that file, and the calls in it that measure that slot.
const CALLS: Record<string, { file: string; calls: () => Call[] }> = {
  'ask-mindy.planner:chat': { file: RUN_FILE, calls: () => turns('current').flatMap((t) => t.planner_calls) },
  'ask-mindy.answer:chat': { file: RUN_FILE, calls: () => turns('current').map((t) => t.answer) },
  'ASK_MINDY_SLOTS.downgrade': { file: RUN_FILE, calls: () => turns('over-budget-terra').flatMap((t) => [...t.planner_calls, t.answer]) },
  'ask-mindy.answer:answerFallback': { file: RUN_FILE, calls: () => turns('fallback-luna').map((t) => t.answer) },
  'briefing.daily:openai': { file: RUN_FILE, calls: () => run.dailyBriefing.calls },
  'llm.reasoning.vault-doc-parse:vaultDocParse': { file: RUN_FILE, calls: () => run.vaultParse.calls },
  'llm.reasoning.proposal-bid-gates:proposalBidGates': { file: BID_FILE, calls: () => bid.bidGates.calls },
  'llm.reasoning.bid-no-bid:bidNoBid': { file: BID_FILE, calls: () => bid.bidNoBid.calls },
};

describe('model-output-ceilings: entries that cite a per-call run file match it', () => {
  it.each([RUN_FILE, BID_FILE])('every entry citing %s is mapped to its calls, and every slot mapped to it cites it', (file) => {
    const citing = Object.entries(ceilings).filter(([, c]) => c.evidence?.includes(file)).map(([k]) => k).sort();
    expect(citing).toEqual(Object.keys(CALLS).filter((k) => CALLS[k].file === file).sort());
  });

  it.each(Object.keys(CALLS))('%s: longest output, model and finish come from the saved calls', (key) => {
    const entry = ceilings[key];
    const calls = CALLS[key].calls();
    expect(calls.length).toBeGreaterThan(0);
    expect(new Set(calls.map((c) => c.model))).toEqual(new Set([entry.model]));
    expect(entry.longest_output_tokens).toBe(Math.max(...calls.map((c) => c.output_tokens)));
    expect(calls.filter((c) => c.finish === 'length')).toEqual([]);
    expect(entry.longest_output_tokens!).toBeLessThan(entry.ceiling_tokens!);
    // A call that records the limit it was sent stays under that limit.
    expect(calls.filter((c) => typeof c.max_tokens === 'number' && c.output_tokens >= c.max_tokens)).toEqual([]);
  });

  it.each([
    ['llm.reasoning.proposal-bid-gates:proposalBidGates', () => bid.bidGates.calls as Call[]],
    ['llm.reasoning.bid-no-bid:bidNoBid', () => bid.bidNoBid.calls as Call[]],
  ] as const)('%s: wire records name the served model, a finish reason and the ceiling actually sent', (key, calls) => {
    const entry = ceilings[key];
    expect(bid.exit_code).toBe(0);
    for (const c of calls()) {
      // The model is the one OpenAI's response named (a dated snapshot of the default counts); unknown never passes.
      expect(typeof c.model === 'string' && sameModel(c.model, entry.model)).toBe(true);
      expect(c.finish).toBe('stop');
      expect(c.failed).toBe(false);
      expect(c.max_tokens).toBe(entry.ceiling_tokens);
    }
  });

  it('the answer-fallback calls were all answered by the fallback', () => {
    expect(turns('fallback-luna').every((t) => t.answer.fallback === true)).toBe(true);
    expect(turns('current').every((t) => t.answer.fallback === false)).toBe(true);
  });
});
