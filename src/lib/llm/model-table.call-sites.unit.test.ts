import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import * as table from './model-table';

/**
 * GPT-4o retirement (A3, plan PR 2): the four per-call model choices that were string literals in route files are
 * named slots in model-table.ts, with the SAME values. Written before the move: red until the slots exist and the
 * routes read them.
 */
const SITES: Array<[slot: string, file: string, env?: string]> = [
  ['vaultDocParse', 'src/app/api/app/vault/documents/parse/route.ts'],
  ['proposalBidGates', 'src/app/api/app/proposal/bid-gates/route.ts'],
  ['bidNoBid', 'src/app/api/analyst/bid-no-bid/route.ts'],
  ['proposalChat', 'src/app/api/app/proposal/chat/route.ts', 'PROPOSAL_CHAT_OPENAI_MODEL'],
];

// Default per slot: proposal chat left gpt-4o for gpt-6.1-terra on 2026-12-13, vault parse on 2026-12-25; the two bid
// jobs stay on gpt-4o until their output lengths are measured.
const DEFAULT: Record<string, string> = { vaultDocParse: 'gpt-6.1-terra', proposalBidGates: 'gpt-4o', bidNoBid: 'gpt-4o', proposalChat: 'gpt-6.1-terra' };

describe('call-site model slots', () => {
  const slots = (table as unknown as { CALL_SITE_SLOTS?: Record<string, table.ModelSlot> }).CALL_SITE_SLOTS ?? {};

  it.each(SITES)('%s has its default (OpenAI) and env override', (slot, _file, env) => {
    const s = slots[slot];
    expect(s).toBeDefined();
    expect(s.provider).toBe('openai');
    expect(table.resolveSlot(s, {})).toBe(DEFAULT[slot]);
    expect(s.env).toBe(env);
    if (env) expect(table.resolveSlot(s, { [env]: 'gpt-6-luna' })).toBe('gpt-6-luna');
  });

  it.each(SITES)('%s: the route reads the slot and holds no model literal', (slot, file) => {
    const src = readFileSync(join(process.cwd(), file), 'utf8');
    expect(src).toMatch(new RegExp(`CALL_SITE_SLOTS\\.${slot}\\b`));
    expect(src.match(/'gpt-4o(-mini)?'/g) ?? []).toEqual([]);
  });

  it('each call site is a job in MODEL_TABLE with its real fallback order', () => {
    const chain = (job: string) => table.jobSlots(job).map((s) => `${s.provider}:${table.resolveSlot(s, {})}`);
    expect(chain('llm.reasoning.vault-doc-parse')).toEqual(['openai:gpt-6.1-terra', 'anthropic:claude-haiku-4-5-20251001', 'groq:openai/gpt-oss-120b']);
    expect(chain('llm.reasoning.proposal-bid-gates')).toEqual(['openai:gpt-4o', 'anthropic:claude-haiku-4-5-20251001', 'groq:openai/gpt-oss-120b']);
    expect(chain('llm.reasoning.bid-no-bid')).toEqual(['openai:gpt-4o', 'anthropic:claude-haiku-4-5-20251001', 'groq:openai/gpt-oss-120b']);
    expect(chain('proposal.chat')).toEqual(['openai:gpt-6.1-terra', 'groq:openai/gpt-oss-20b', 'groq:openai/gpt-oss-120b']);
  });
});
