/**
 * #2970 step 1: no LLM call goes unlogged. Every source file that calls a model provider must log its usage
 * (recordLlmUsage), or be listed below with the reason it does not need to. A new silent call fails here.
 */
import { describe, it, expect } from 'vitest';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';

const PROVIDER_CALL = /api\.anthropic\.com|\.messages\.create\(|api\.openai\.com\/v1|api\.perplexity\.ai|api\.groq\.com|api\.x\.ai/;

/** Files that reach a provider but bill nothing, or whose usage the caller logs. Each needs a reason. */
const EXEMPT: Record<string, string> = {
  'src/app/api/admin/tool-health/route.ts': 'GET /models health probe (unbilled)',
  'src/app/api/cron/check-provider-health/route.ts': 'GET /models health probes (unbilled)',
  'src/lib/ops/credential-health.ts': 'GET /models credential probe (unbilled)',
  'src/lib/chat/planner-config.ts': 'endpoint URL constants only; the chat route makes and logs the calls',
  'src/lib/chat/anthropic-answer.ts': 'streams usage in its final SSE frame; the chat route logs it with the answer (recordAnswerUsage)',
  'src/lib/ask-mindy/research-mode.ts': 'returns loop usage; the chat route logs research_mode / research_mode_failed',
  'src/lib/ask-mindy/analyst.ts': 'returns usage; the chat route logs intelligence_gate_analyst',
  'src/lib/ask-mindy/evaluator.ts': 'returns usage; the chat route logs intelligence_gate_evaluator',
  'src/lib/proposal/v2.ts': 'an unused Groq URL constant; its draft goes through callLLM, which logs every call',
};

function walk(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) { if (name !== 'node_modules' && name !== '__tests__') walk(p, out); }
    else if (/\.tsx?$/.test(name) && !/\.test\.|test-helper/.test(name)) out.push(p);
  }
  return out;
}

describe('every provider call logs its usage', () => {
  const files = walk('src').filter((f) => PROVIDER_CALL.test(readFileSync(f, 'utf8')));

  it('found the provider-calling files (sanity)', () => {
    expect(files.length).toBeGreaterThan(15);
  });

  it('each logs via recordLlmUsage or has a stated exemption', () => {
    const silent = files.filter((f) => !EXEMPT[f] && !readFileSync(f, 'utf8').includes('recordLlmUsage'));
    expect(silent).toEqual([]);
  });

  // A file-level check passes a file that logs ONE call and leaves another silent: the chat route logged
  // research_mode but not the two Opus rewrite calls after it (found 2026-12-11 from llm_usage_log). So each
  // Anthropic SDK call in a non-exempt file must log its usage within the lines that follow it.
  it('each .messages.create( call is followed by its own recordLlmUsage', () => {
    const WINDOW = 30;
    const unlogged: string[] = [];
    for (const f of files.filter((x) => !EXEMPT[x])) {
      const lines = readFileSync(f, 'utf8').split('\n');
      lines.forEach((line, i) => {
        if (!line.includes('.messages.create(')) return;
        if (!lines.slice(i, i + WINDOW).some((l) => l.includes('recordLlmUsage('))) unlogged.push(`${f}:${i + 1}`);
      });
    }
    expect(unlogged).toEqual([]);
  });

  it('no stale exemptions (an exempt file still calls a provider)', () => {
    const stale = Object.keys(EXEMPT).filter((f) => !files.includes(f));
    expect(stale).toEqual([]);
  });

  it('callLLM logs every successful call, named or not', () => {
    const src = readFileSync('src/lib/llm/call-llm.ts', 'utf8');
    expect(src).toContain("tool: opts.tool || 'untagged'");
    expect(src).not.toMatch(/if \(opts\.tool\) \{\s*void recordLlmUsage/);
  });
});
