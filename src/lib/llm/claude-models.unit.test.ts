import { describe, it, expect } from 'vitest';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';

import {
  CLAUDE_FAST_MODEL,
  CLAUDE_PREMIUM_MODEL,
  CLAUDE_QUALITY_MODEL,
  CLAUDE_THINKING_HEADROOM,
  RETIRED_CLAUDE_MODELS,
  claudeModelFromEnv,
  claudeResponseText,
  claudeShortCallParams,
  isClaude5,
} from './claude-models';
import { jobSlots, resolveSlot } from './model-table';

function walk(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) { if (name !== 'node_modules' && name !== '__tests__' && name !== '__fixtures__') walk(p, out); }
    else if (/\.(tsx?|mts)$/.test(name) && !/\.test\.|test-helper/.test(name)) out.push(p);
  }
  return out;
}

/**
 * Admin routes are HIGH risk (src/lib/release/risk-tier.ts), so the admin briefing sender's model swap ships in its own
 * PR. Remove this entry in that PR; nothing else may be added here.
 */
const PENDING_HIGH_RISK_SWAP = [join('src', 'app', 'api', 'admin', 'send-all-briefings', 'route.ts')];

describe('retired Claude models', () => {
  it('no source file or script sends a retired Claude model (each request fails)', () => {
    // A quoted string literal is a model a call can send; a mention in a comment (history) is not.
    const offenders: string[] = [];
    for (const f of [...walk('src'), ...walk('scripts')]) {
      if (f.endsWith(join('llm', 'claude-models.ts')) || PENDING_HIGH_RISK_SWAP.includes(f)) continue;
      const text = readFileSync(f, 'utf8');
      for (const id of RETIRED_CLAUDE_MODELS) if (text.includes(`'${id}'`) || text.includes(`"${id}"`)) offenders.push(`${f}: ${id}`);
    }
    expect(offenders).toEqual([]);
  });

  it('replaces tier for tier with current models', () => {
    expect(CLAUDE_FAST_MODEL).toBe('claude-haiku-5-5');
    expect(CLAUDE_QUALITY_MODEL).toBe('claude-sonnet-5-5');
    expect(CLAUDE_PREMIUM_MODEL).toBe('claude-opus-5-5');
    for (const m of [CLAUDE_FAST_MODEL, CLAUDE_QUALITY_MODEL, CLAUDE_PREMIUM_MODEL]) expect(RETIRED_CLAUDE_MODELS).not.toContain(m);
  });

  it('briefing Claude fallbacks resolve to current models, and a retired env override is ignored', () => {
    const claude = (job: string) => jobSlots(job).find((s) => s.provider === 'anthropic')!;
    expect(resolveSlot(claude('briefing.daily'), {})).toBe(CLAUDE_FAST_MODEL);
    expect(resolveSlot(claude('briefing.weekly'), {})).toBe(CLAUDE_QUALITY_MODEL);
    expect(resolveSlot(claude('briefing.pursuit'), {})).toBe(CLAUDE_PREMIUM_MODEL);
    expect(resolveSlot(claude('briefing.weekly'), { BRIEFING_WEEKLY_FALLBACK_MODEL: 'claude-sonnet-4-20250514' })).toBe(CLAUDE_QUALITY_MODEL);
    expect(resolveSlot(claude('briefing.weekly'), { BRIEFING_WEEKLY_FALLBACK_MODEL: 'claude-sonnet-4-6' })).toBe('claude-sonnet-4-6');
  });
});

describe('claudeShortCallParams', () => {
  it('gives a 5.x model low effort and headroom so thinking cannot eat the answer budget', () => {
    expect(claudeShortCallParams(CLAUDE_QUALITY_MODEL, 500)).toEqual({ max_tokens: 500 + CLAUDE_THINKING_HEADROOM, output_config: { effort: 'low' } });
    expect(claudeShortCallParams(CLAUDE_FAST_MODEL, 2000).output_config).toEqual({ effort: 'low' });
    expect(claudeShortCallParams(CLAUDE_PREMIUM_MODEL, 6000).max_tokens).toBe(6000 + CLAUDE_THINKING_HEADROOM);
  });

  it('leaves an older model (an env override) with the caller\'s budget and no effort field', () => {
    expect(claudeShortCallParams('claude-haiku-4-5-20251001', 600)).toEqual({ max_tokens: 600 });
  });

  it('recognises 5.x IDs only', () => {
    expect(isClaude5('claude-sonnet-5')).toBe(true);
    expect(isClaude5('claude-fable-5-2')).toBe(true);
    expect(isClaude5('claude-sonnet-4-6')).toBe(false);
    expect(isClaude5('claude-haiku-4-5-20251001')).toBe(false);
  });
});

describe('claudeResponseText', () => {
  it('skips a leading thinking block (content[0] is not always the text)', () => {
    expect(claudeResponseText([{ type: 'thinking' }, { type: 'text', text: '["a"]' }])).toBe('["a"]');
  });

  it('returns empty text when there is none', () => {
    expect(claudeResponseText(undefined)).toBe('');
    expect(claudeResponseText([{ type: 'thinking' }])).toBe('');
  });
});

describe('claudeModelFromEnv', () => {
  it('uses the fallback when unset, blank or retired; honors anything else', () => {
    expect(claudeModelFromEnv(undefined, CLAUDE_FAST_MODEL)).toBe(CLAUDE_FAST_MODEL);
    expect(claudeModelFromEnv('  ', CLAUDE_FAST_MODEL)).toBe(CLAUDE_FAST_MODEL);
    expect(claudeModelFromEnv('claude-3-5-haiku-latest', CLAUDE_FAST_MODEL)).toBe(CLAUDE_FAST_MODEL);
    expect(claudeModelFromEnv('claude-haiku-4-5', CLAUDE_FAST_MODEL)).toBe('claude-haiku-4-5');
  });
});
