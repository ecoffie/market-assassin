import { describe, it, expect, beforeAll } from 'vitest';
import { PGlite } from '@electric-sql/pglite';
import {
  effectiveModelQuery, effectiveModelReport, formatEffectiveModelReport, modelJobsForTag, sameModel, type UsageAggRow,
} from './effective-model-report';
import { CALL_LLM_SLOTS, CALL_SITE_SLOTS, MODEL_TABLE } from './model-table';

const row = (o: Partial<UsageAggRow> & Pick<UsageAggRow, 'tool' | 'model' | 'calls'>): UsageAggRow =>
  ({ job: '', provider: 'openai', failed: 0, unpriced: 0, cost_usd: 0, ...o });

describe('modelJobsForTag', () => {
  it('maps every usage tag the model table governs, and nothing else', () => {
    expect(modelJobsForTag('seo_enrich', 'extraction')).toEqual(['llm.extraction']);
    expect(modelJobsForTag('untagged', 'reasoning')).toEqual(['llm.reasoning']);
    expect(modelJobsForTag('bid_no_bid', 'reasoning')).toEqual(['llm.reasoning.bid-no-bid']);
    expect(modelJobsForTag('proposal_chat', '')).toEqual(['proposal.chat']);
    expect(modelJobsForTag('briefing_generate', '')).toEqual(['briefing.daily', 'briefing.weekly', 'briefing.pursuit']);
    expect(modelJobsForTag('chat', '')).toEqual(['ask-mindy.planner', 'ask-mindy.answer']);
    expect(modelJobsForTag('chat', 'research_mode')).toBeNull();
    expect(modelJobsForTag('embeddings', 'embed_text')).toBeNull();
  });
  it('every mapped job exists in the model table (a renamed job fails here, not silently in production)', () => {
    const tags: Array<[string, string]> = [['x', 'extraction'], ['x', 'drafting'], ['x', 'referee'], ['x', 'reasoning'], ['vault_doc_parse', ''], ['proposal_bid_gates', ''], ['bid_no_bid', ''], ['proposal_chat', ''], ['briefing_generate', ''], ['chat', ''], ['chat_tool_round', '']];
    for (const [t, j] of tags) for (const name of modelJobsForTag(t, j)!) expect(MODEL_TABLE.some((m) => m.job === name), name).toBe(true);
  });
  it('a dated snapshot is the same model; a longer name is not', () => {
    expect(sameModel('gpt-4o-2024-11-20', 'gpt-4o')).toBe(true);
    expect(sameModel('gpt-4o-mini', 'gpt-4o')).toBe(false);
  });
});

describe('effectiveModelReport', () => {
  const extractionDefault = CALL_LLM_SLOTS.openai.default;
  const groq = CALL_LLM_SLOTS.groq70b.default;

  it('per job: call share, cost, failure and fallback share; no flag when the default serves most calls', () => {
    const r = effectiveModelReport([
      row({ tool: 'seo_enrich', job: 'extraction', model: extractionDefault, calls: 90, cost_usd: 0.9 }),
      row({ tool: 'untagged', job: 'extraction', provider: 'groq70b', model: groq, calls: 10, cost_usd: 0.05 }),
    ]);
    const j = r.jobs.find((x) => x.job === 'llm.extraction')!;
    expect(j).toMatchObject({ calls: 100, cost_usd: 0.95, fallback_share: 0.1, failure_share: 0, differs: false, tags: ['seo_enrich/extraction', 'untagged/extraction'] });
    expect(j.served.map((s) => [s.model, s.share, s.role])).toEqual([[extractionDefault, 0.9, 'primary'], [groq, 0.1, 'fallback']]);
  });

  it('flags a job whose most-called model is not its default, naming the env override that may explain it', () => {
    const r = effectiveModelReport([
      row({ tool: 'proposal_chat', model: 'gpt-6-luna', calls: 40 }),
      row({ tool: 'proposal_chat', model: CALL_SITE_SLOTS.proposalChat.default, calls: 2 }),
    ]);
    const j = r.jobs[0];
    expect(j).toMatchObject({ job: 'proposal.chat', differs: true, env_overrides: ['PROPOSAL_CHAT_OPENAI_MODEL'] });
    expect(j.served[0]).toMatchObject({ model: 'gpt-6-luna', role: 'other' });
  });

  it('a fallback storm is flagged: the fallback served most calls', () => {
    const r = effectiveModelReport([
      row({ tool: 'x', job: 'extraction', provider: 'groq70b', model: groq, calls: 70 }),
      row({ tool: 'x', job: 'extraction', model: extractionDefault, calls: 30 }),
    ]);
    expect(r.jobs[0]).toMatchObject({ differs: true, fallback_share: 0.7 });
  });

  it('failure share comes from failed usage rows; unpriced calls are counted, not priced at $0', () => {
    const r = effectiveModelReport([
      row({ tool: 'x', job: 'reasoning', model: CALL_LLM_SLOTS.openai.default, calls: 8, unpriced: 2, cost_usd: 0.4 }),
      row({ tool: 'bid_no_bid', job: 'reasoning', model: CALL_SITE_SLOTS.bidNoBid.default, calls: 4, failed: 1 }),
    ]);
    expect(r.jobs.find((j) => j.job === 'llm.reasoning')).toMatchObject({ unpriced_calls: 2, cost_usd: 0.4 });
    expect(r.jobs.find((j) => j.job === 'llm.reasoning.bid-no-bid')).toMatchObject({ failure_share: 0.25 });
  });

  it('briefings are one combined row (the log does not say daily/weekly/pursuit); each default counts as primary', () => {
    const r = effectiveModelReport([row({ tool: 'briefing_generate', model: 'gpt-6-luna', calls: 5 }), row({ tool: 'briefing_generate', model: 'gpt-6-luna-2026-12-01', calls: 3 })]);
    expect(r.jobs[0].job).toBe('briefing.daily | briefing.weekly | briefing.pursuit');
    expect(r.jobs[0].differs).toBe(false);
    expect(r.jobs[0].served.every((s) => s.role === 'primary')).toBe(true);
  });

  it('tags the table does not govern are listed under unmapped, never dropped', () => {
    const r = effectiveModelReport([row({ tool: 'embeddings', job: 'embed_text', model: 'text-embedding-3-small', calls: 50, cost_usd: 0.01 }), row({ tool: 'chat', job: 'research_mode', provider: 'anthropic', model: 'claude-opus-5-5', calls: 3 })]);
    expect(r.jobs).toEqual([]);
    expect(r.unmapped.map((u) => [u.tag, u.calls])).toEqual([['embeddings/embed_text', 50], ['chat/research_mode', 3]]);
  });

  it('the printed report lists flagged jobs first and carries no address', () => {
    const r = effectiveModelReport([
      row({ tool: 'seo_enrich', job: 'extraction', model: extractionDefault, calls: 9, cost_usd: 5 }),
      row({ tool: 'proposal_chat', model: 'gpt-6-luna', calls: 1 }),
    ]);
    const text = formatEffectiveModelReport(r, 7);
    expect(text).toMatch(/NOT the model-table default: proposal\.chat\n/);
    expect(text.split('\n').find((l) => l.startsWith('DIFFERS'))).toMatch(/^DIFFERS\tproposal\.chat/);
    expect(text).not.toMatch(/@/);
  });
});

describe('effectiveModelQuery on PGlite (synthetic rows)', () => {
  let db: PGlite;
  beforeAll(async () => {
    db = new PGlite();
    await db.exec(`CREATE TABLE llm_usage_log (id BIGSERIAL PRIMARY KEY, user_email TEXT, tool TEXT NOT NULL, job TEXT, provider TEXT, model TEXT,
      prompt_tokens INTEGER DEFAULT 0, completion_tokens INTEGER DEFAULT 0, cost_usd NUMERIC(10,5) DEFAULT 0, created_at TIMESTAMPTZ DEFAULT now())`);
    await db.exec(`INSERT INTO llm_usage_log (user_email, tool, job, provider, model, cost_usd, created_at) VALUES
      ('a@x.test', 'proposal_chat', NULL, 'openai', 'gpt-6-luna', 0.01, now() - interval '1 day'),
      ('b@x.test', 'proposal_chat', NULL, 'openai', 'gpt-6-luna', NULL, now() - interval '2 days'),
      (NULL, 'chat', 'research_mode_failed', 'anthropic', 'claude-opus-5-5', 0.002, now() - interval '1 day'),
      (NULL, 'seo_enrich', 'extraction', 'openai', 'gpt-6-luna', 0.001, now() - interval '20 days'),
      ('c@x.test', 'spend_reservation', 'standard', NULL, NULL, 0, now() - interval '1 day')`);
  });

  it('aggregates per tag and model inside the window, counts failed and unpriced rows, and never returns user_email', async () => {
    const q = effectiveModelQuery(7);
    const { rows } = await db.query<Record<string, unknown>>(q.text, q.params);
    expect(rows.map((r) => [r.tool, r.job, r.model, r.calls, r.failed, r.unpriced, Number(r.cost_usd)])).toEqual([
      ['chat', 'research_mode_failed', 'claude-opus-5-5', 1, 1, 0, 0.002],
      ['proposal_chat', '', 'gpt-6-luna', 2, 0, 1, 0.01],
    ]);
    expect(Object.keys(rows[0])).not.toContain('user_email');
    const report = effectiveModelReport(rows as unknown as UsageAggRow[]);
    expect(report.jobs.map((j) => [j.job, j.differs])).toEqual([['proposal.chat', true]]);
  });
});
