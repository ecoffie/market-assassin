import { describe, it, expect } from 'vitest';
import * as table from './model-table';

/**
 * GPT-4o retirement (A3, plan PR 6): every code default in the model table is checked against RETIRING_MODELS.
 * The report lists each default still on a model with an announced shutdown. The guard fails when a NEW default
 * names a retiring model; replacing one only removes a line from KNOWN_ON_RETIRING (the stale check makes sure
 * of that). No date comparison: the test never depends on today's date.
 */
const KNOWN_ON_RETIRING = [
  'ASK_MINDY_SLOTS.answerFallback',
  'ASK_MINDY_SLOTS.chat',
  'ASK_MINDY_SLOTS.downgrade',
  'CALL_LLM_SLOTS.grok',
  'CALL_LLM_SLOTS.openai',
  'CALL_SITE_SLOTS.bidNoBid',
  'CALL_SITE_SLOTS.proposalBidGates',
  'CALL_SITE_SLOTS.proposalChat',
  'CALL_SITE_SLOTS.vaultDocParse',
  'briefing.daily:openai',
  'briefing.pursuit:openai',
  'briefing.weekly:openai',
];

type Row = { key: string; provider: string; model: string; env?: string; shutdown: string; jobs: string[] };
const report = (): Row[] => (table as unknown as { retiringModelReport: () => Row[] }).retiringModelReport();

describe('retiring-model report over every model-table slot', () => {
  it('reports each default on a retiring model with its model, env override, shutdown date and jobs', () => {
    const rows = report();
    expect(rows.map((r) => r.key).sort()).toEqual([...KNOWN_ON_RETIRING].sort());
    const chat = rows.find((r) => r.key === 'ASK_MINDY_SLOTS.chat')!;
    expect(chat).toEqual({
      key: 'ASK_MINDY_SLOTS.chat', provider: 'openai', model: 'gpt-4o', env: 'CHAT_OPENAI_MODEL',
      shutdown: table.RETIRING_MODELS['gpt-4o'].shutdown, jobs: ['ask-mindy.planner', 'ask-mindy.answer'],
    });
    expect(rows.find((r) => r.key === 'CALL_LLM_SLOTS.openai')!.jobs).toEqual(['llm.extraction', 'llm.drafting', 'llm.referee', 'llm.reasoning']);
    // A slot no job lists (the over-budget downgrade) is still checked.
    expect(rows.find((r) => r.key === 'ASK_MINDY_SLOTS.downgrade')!.jobs).toEqual([]);
  });

  it('a NEW default on a retiring model fails (and a replaced one must leave the known list)', () => {
    const now = report().map((r) => r.key);
    const added = now.filter((k) => !KNOWN_ON_RETIRING.includes(k));
    const stale = KNOWN_ON_RETIRING.filter((k) => !now.includes(k));
    expect({ added, stale }).toEqual({ added: [], stale: [] });
  });

  it('checks defaults, not the live env: an override does not hide a retiring default', () => {
    const before = process.env.CHAT_OPENAI_MODEL;
    process.env.CHAT_OPENAI_MODEL = 'gpt-6.1-terra';
    try {
      expect(report().some((r) => r.key === 'ASK_MINDY_SLOTS.chat')).toBe(true);
    } finally {
      if (before === undefined) delete process.env.CHAT_OPENAI_MODEL; else process.env.CHAT_OPENAI_MODEL = before;
    }
  });

  it('RETIRING_MODELS is the same object planner-config exports (one list)', async () => {
    const pc = await import('@/lib/chat/planner-config');
    expect(pc.RETIRING_MODELS).toBe(table.RETIRING_MODELS);
  });
});
