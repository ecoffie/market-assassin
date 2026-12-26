import { describe, it, expect } from 'vitest';
import * as table from './model-table';

/**
 * GPT-4o retirement (A3, plan PR 6): every code default in the model table is checked against RETIRING_MODELS.
 * The report lists each default still on a model with an announced shutdown. The guard fails when a NEW default
 * names a retiring model; replacing one only removes a line from KNOWN_ON_RETIRING (the stale check makes sure
 * of that). No date comparison: the test never depends on today's date.
 */
// The two bid jobs stay on gpt-4o until their output lengths are measured (Eric 2026-12-26).
const KNOWN_ON_RETIRING = ['CALL_SITE_SLOTS.bidNoBid', 'CALL_SITE_SLOTS.proposalBidGates'];

type Row = { key: string; provider: string; model: string; env?: string; shutdown: string; jobs: string[] };
const report = (): Row[] => (table as unknown as { retiringModelReport: () => Row[] }).retiringModelReport();

describe('retiring-model report over every model-table slot', () => {
  it('reports only the two unmeasured bid jobs on a retiring model (the other gpt-4o / gpt-4o-mini defaults moved)', () => {
    expect(report().map((r) => r.key).sort()).toEqual([...KNOWN_ON_RETIRING].sort());
    // The report still reads every slot, including ones no job lists: retiring a model a default names brings it back.
    const before = table.RETIRING_MODELS['gpt-6-luna'];
    (table.RETIRING_MODELS as Record<string, { shutdown: string }>)['gpt-6-luna'] = { shutdown: '2099-01-01' };
    try {
      const keys = report().map((r) => r.key);
      expect(keys).toContain('ASK_MINDY_SLOTS.downgrade');
      expect(keys).toContain('ASK_MINDY_SLOTS.chat');
      expect(keys).toContain('briefing.daily:openai');
    } finally {
      delete (table.RETIRING_MODELS as Record<string, { shutdown: string }>)['gpt-6-luna'];
      if (before) (table.RETIRING_MODELS as Record<string, { shutdown: string }>)['gpt-6-luna'] = before;
    }
  });

  it('a NEW default on a retiring model fails (and a replaced one must leave the known list)', () => {
    const now = report().map((r) => r.key);
    const added = now.filter((k) => !KNOWN_ON_RETIRING.includes(k));
    const stale = KNOWN_ON_RETIRING.filter((k) => !now.includes(k));
    expect({ added, stale }).toEqual({ added: [], stale: [] });
  });

  it('checks defaults, not the live env: an override is not counted either way', () => {
    // A Production override back to a retiring name is NOT caught here; keep CHAT_OPENAI_MODEL / LLM_OPENAI_MODEL unset
    // or on a current model.
    const before = process.env.CHAT_OPENAI_MODEL;
    process.env.CHAT_OPENAI_MODEL = 'gpt-4o';
    try {
      expect(report().map((r) => r.key).sort()).toEqual([...KNOWN_ON_RETIRING].sort());
    } finally {
      if (before === undefined) delete process.env.CHAT_OPENAI_MODEL; else process.env.CHAT_OPENAI_MODEL = before;
    }
  });

  it('RETIRING_MODELS is the same object planner-config exports (one list)', async () => {
    const pc = await import('@/lib/chat/planner-config');
    expect(pc.RETIRING_MODELS).toBe(table.RETIRING_MODELS);
  });
});
