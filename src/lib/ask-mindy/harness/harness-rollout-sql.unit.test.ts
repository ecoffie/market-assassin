/**
 * The post-launch check (scripts/ops/harness-rollout-check.sql) must read the trace the route really writes. Before this
 * test it queried harness.continuations / question_type / residual and log actions 'final_step' / 'claim_fix', none of
 * which exist, so three rollback triggers read 0 (Gemini 4 Neon review of the go-live steps, 2026-12-13).
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, it, expect, vi, beforeAll, afterAll } from 'vitest';
import { createHarness } from './index';

const SQL = readFileSync(join(process.cwd(), 'scripts/ops/harness-rollout-check.sql'), 'utf8');
const ROUTE = readFileSync(join(process.cwd(), 'src/app/api/app/chat/route.ts'), 'utf8');

/** Postgres jsonb `@>` for an array of objects: every pattern element is a sub-object of some log element. */
const contains = (log: unknown[], pattern: Array<Record<string, unknown>>) =>
  pattern.every((p) => log.some((e) => Object.entries(p).every(([k, v]) => (e as Record<string, unknown>)[k] === v)));

/** A real harness log: two extra passes, the final step, a claim-fix rewrite, then an accepted answer. */
function realLog(): unknown[] {
  const h = createHarness('Which janitorial contracts are expiring at Fort Liberty next year?', { today: new Date('2026-12-13T15:00:00Z') });
  h.onAnswer('Here is what I found.', []);
  h.onAnswer('Here is what I found.', []);
  h.onAnswer('Here is what I found.', []);
  h.onAnswer('Contact the Fort Invented District about it.', []);
  h.onAnswer('Contact the contracting office about it.', []);
  return JSON.parse(JSON.stringify(h.log));
}

describe('rollout SQL reads the trace shape the route writes', () => {
  beforeAll(() => { vi.useFakeTimers(); vi.setSystemTime(new Date('2026-12-13T15:00:00Z')); });
  afterAll(() => { vi.useRealTimers(); });
  it('the route writes trace.harness = { type, model, log }', () => {
    expect(ROUTE).toMatch(/rmTrace\.harness = \{ type: harness\.type, model, log: harness\.log \}/);
  });
  it('every log pattern the SQL tests for occurs in a real harness log', () => {
    const log = realLog();
    const patterns = [...SQL.matchAll(/'harness'->'log' @> '(\[[^']+\])'/g)].map((m) => JSON.parse(m[1]) as Array<Record<string, unknown>>);
    expect(patterns.length).toBeGreaterThanOrEqual(3);
    for (const p of patterns) expect(contains(log, p), JSON.stringify(p)).toBe(true);
  });
  it('residual is the last claim check, read by step name; the type key is "type"', () => {
    const log = realLog() as Array<{ step: string; violations?: string[]; rewrite?: boolean }>;
    const checks = log.filter((e) => e.step === 'claim_check');
    expect(checks[0]).toMatchObject({ rewrite: true });
    expect(checks[0].violations?.some((v) => v.startsWith('name not in the tool results:'))).toBe(true);
    expect(checks[checks.length - 1]).toMatchObject({ rewrite: false, violations: [] });
    expect(SQL).toMatch(/e->>'step' = 'claim_check' ORDER BY i DESC LIMIT 1/);
    expect(SQL).toMatch(/trace->'harness'->>'type' AS question_type/);
  });
  it('names no key the trace never has, and counts cut_off as a forced final', () => {
    for (const gone of ["'continuations'", "'question_type'", "'residual'", '"action"', "'version'"]) expect(SQL).not.toContain(`->${gone}`);
    expect(SQL).not.toContain('"action"');
    expect(SQL).toMatch(/'deadline', 'cut_off'\)/);
  });
});
