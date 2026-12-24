import { describe, it, expect, beforeAll } from 'vitest';
import { PGlite } from '@electric-sql/pglite';
import { retiringUsageQuery } from './retiring-usage-query';

/** The retiring-model usage query, run on a real Postgres engine with synthetic rows (no production data). */
let db: PGlite;
beforeAll(async () => {
  db = new PGlite();
  await db.exec(`CREATE TABLE llm_usage_log (id BIGSERIAL PRIMARY KEY, user_email TEXT, tool TEXT NOT NULL, job TEXT, provider TEXT, model TEXT,
    prompt_tokens INTEGER DEFAULT 0, completion_tokens INTEGER DEFAULT 0, cost_usd NUMERIC(10,5) DEFAULT 0, created_at TIMESTAMPTZ DEFAULT now())`);
  await db.exec(`INSERT INTO llm_usage_log (user_email, tool, job, provider, model, prompt_tokens, completion_tokens, cost_usd, created_at) VALUES
    ('a@x.test', 'chat', NULL, 'openai', 'gpt-4o', 100, 10, 0.001, now() - interval '1 day'),
    ('b@x.test', 'chat', NULL, 'openai', 'gpt-4o-2024-11-20', 100, 10, 0.001, now() - interval '2 days'),
    (NULL, 'briefing_generate', NULL, 'openai', 'gpt-4o-mini', 500, 50, 0.002, now() - interval '3 days'),
    (NULL, 'briefing_generate', NULL, 'openai', 'gpt-4o-mini', 500, 50, 0.002, now() - interval '40 days'),
    ('a@x.test', 'chat', 'research_mode', 'anthropic', 'claude-opus-5-5', 900, 90, 0.5, now() - interval '1 day'),
    ('a@x.test', 'proposal_chat', NULL, 'openai', 'gpt-4o-minimal-fake', 1, 1, 0, now() - interval '1 day'),
    ('c@x.test', 'spend_reservation', 'standard', NULL, NULL, 0, 0, 0, now() - interval '1 day')`);
});

describe('retiringUsageQuery', () => {
  it('counts the retiring aliases and their dated snapshots in the window, grouped per tool/job/model', async () => {
    const q = retiringUsageQuery({ days: 30, models: ['gpt-4o', 'gpt-4o-mini'] });
    const { rows } = await db.query<Record<string, unknown>>(q.grouped, q.params);
    expect(rows.map((r) => [r.tool, r.model, r.calls, r.users])).toEqual([
      ['briefing_generate', 'gpt-4o-mini', 1, 0], // the 40-day-old row is outside the window
      ['chat', 'gpt-4o', 1, 1],
      ['chat', 'gpt-4o-2024-11-20', 1, 1], // dated snapshot counted; an unrelated 'gpt-4o-minimal-fake' is not
    ]);
    const { rows: [tot] } = await db.query<Record<string, unknown>>(q.total, q.params);
    expect(tot.calls).toBe(3);
  });

  it('with no model filter (--all) lists every model in the window', async () => {
    const q = retiringUsageQuery({ days: 30, models: null });
    const { rows } = await db.query<Record<string, unknown>>(q.grouped, q.params);
    expect(rows.map((r) => r.model)).toContain('claude-opus-5-5');
    expect(rows.map((r) => r.tool)).not.toContain('spend_reservation'); // a spending hold is not a model call
    expect(rows).toHaveLength(5);
  });
});
