import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

/**
 * A ceiling entry that cites a saved per-call run file must match it: the recorded longest output is the largest
 * output in that file for that slot, every call there names the slot's model and none stopped at the limit.
 * A narrative evidence string alone cannot be checked (Codex on #3687).
 */
type Ceiling = { model: string; longest_output_tokens: number | null; ceiling_tokens: number | null; evidence: string | null };
type Call = { model: string; output_tokens: number; max_tokens?: number; finish?: string; fallback?: boolean };
type Turn = { case: string; planner_calls: Call[]; answer: Call };

const root = join(__dirname, '..', '..', '..');
const ceilings = (JSON.parse(readFileSync(join(__dirname, 'model-output-ceilings.json'), 'utf8')) as { slots: Record<string, Ceiling> }).slots;
const RUN_FILE = 'docs/benchmarks/gpt4o-exit/lengths-8811977.json';
const run = JSON.parse(readFileSync(join(root, RUN_FILE), 'utf8'));
const turns = (cfg: string): Turn[] => run.askMindy.configs[cfg].turns;

// Each slot that cites the run file, and the calls in it that measure that slot.
const CALLS: Record<string, () => Call[]> = {
  'ask-mindy.planner:chat': () => turns('current').flatMap((t) => t.planner_calls),
  'ask-mindy.answer:chat': () => turns('current').map((t) => t.answer),
  'ASK_MINDY_SLOTS.downgrade': () => turns('over-budget-terra').flatMap((t) => [...t.planner_calls, t.answer]),
  'ask-mindy.answer:answerFallback': () => turns('fallback-luna').map((t) => t.answer),
  'briefing.daily:openai': () => run.dailyBriefing.calls,
  'llm.reasoning.vault-doc-parse:vaultDocParse': () => run.vaultParse.calls,
};

describe('model-output-ceilings: entries that cite a per-call run file match it', () => {
  const citing = Object.entries(ceilings).filter(([, c]) => c.evidence?.includes(RUN_FILE)).map(([k]) => k).sort();

  it('every entry citing the file is mapped to its calls, and every mapped slot cites it', () => {
    expect(citing).toEqual(Object.keys(CALLS).sort());
  });

  it.each(Object.keys(CALLS))('%s: longest output, model and finish come from the saved calls', (key) => {
    const entry = ceilings[key];
    const calls = CALLS[key]();
    expect(calls.length).toBeGreaterThan(0);
    expect(new Set(calls.map((c) => c.model))).toEqual(new Set([entry.model]));
    expect(entry.longest_output_tokens).toBe(Math.max(...calls.map((c) => c.output_tokens)));
    expect(calls.filter((c) => c.finish === 'length')).toEqual([]);
    expect(entry.longest_output_tokens!).toBeLessThan(entry.ceiling_tokens!);
  });

  it('the answer-fallback calls were all answered by the fallback', () => {
    expect(turns('fallback-luna').every((t) => t.answer.fallback === true)).toBe(true);
    expect(turns('current').every((t) => t.answer.fallback === false)).toBe(true);
  });
});
