import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { requestFor, routeConstants, userTurn } from '../../../scripts/eval-proposal-chat-cap';
import { openAiChatParams } from '@/lib/chat/planner-config';

/** scripts/eval-proposal-chat-cap.ts: the candidate / floor request is the route's, the reference arm sends Claude the same turns. */
const SRC = readFileSync(join(process.cwd(), 'src/app/api/app/proposal/chat/route.ts'), 'utf8');
const c = routeConstants(SRC);
const user = userTurn('Write the executive summary.', 'COMPANY PROFILE:\nAcme');

describe('eval-proposal-chat-cap arms', () => {
  it('the user turn is the route shape', () => {
    expect(user).toBe("Write the executive summary.\n\n---\nUSE ONLY THIS CONTEXT (the user's own docs):\nCOMPANY PROFILE:\nAcme");
  });

  it('a claude-* reference gets the route system prompt as `system`, the same user turn, and the answer budget plus thinking headroom', () => {
    const { url, init, ceiling } = requestFor('reference', 'claude-opus-5-5', c.system, user, c, 'k');
    expect(url).toBe('https://api.anthropic.com/v1/messages');
    expect(init.headers).toMatchObject({ 'x-api-key': 'k', 'anthropic-version': '2023-06-01' });
    const body = JSON.parse(String(init.body));
    expect(body).toEqual({
      model: 'claude-opus-5-5', max_tokens: c.maxTokens + 2048, output_config: { effort: 'low' },
      system: c.system, messages: [{ role: 'user', content: user }],
    });
    expect(body).not.toHaveProperty('temperature'); // Claude 5.x rejects a non-default temperature
    expect(ceiling).toBe(c.maxTokens + 2048);
  });

  it('candidate and floor arms send the route OpenAI request unchanged', () => {
    for (const arm of ['candidate', 'floor'] as const) {
      const { url, init, ceiling } = requestFor(arm, 'gpt-4o', c.system, user, c, 'k');
      expect(url).toBe('https://api.openai.com/v1/chat/completions');
      expect(init.body).toBe(JSON.stringify({
        model: 'gpt-4o', messages: [{ role: 'system', content: c.system }, { role: 'user', content: user }],
        ...openAiChatParams('gpt-4o', { temperature: c.temperature, maxTokens: c.maxTokens }),
      }));
      expect(ceiling).toBe(c.maxTokens);
    }
  });

  it('says it measures length only (no quality check)', () => {
    const script = readFileSync(join(process.cwd(), 'scripts/eval-proposal-chat-cap.ts'), 'utf8');
    expect(script).toContain('This script measures OUTPUT LENGTH ONLY. It has no quality check');
    expect(script).toContain("'output length only: this script has no quality check and does not score what the model writes'");
  });
});
