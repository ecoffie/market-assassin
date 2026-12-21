import { describe, it, expect } from 'vitest';
import { judgeBenchmark, mergeJudge, contains } from './benchmark-judge';
import { gradeDeterministic } from './benchmark-grade';

/** A fake Anthropic client that returns queued JSON replies and records the requests. */
function fakeClient(replies: unknown[]) {
  const calls: Array<Record<string, unknown>> = [];
  return {
    calls,
    messages: {
      create: async (body: Record<string, unknown>) => {
        calls.push(body);
        return { stop_reason: 'end_turn', content: [{ type: 'text', text: JSON.stringify(replies.shift()) }], usage: { input_tokens: 1, output_tokens: 1 } };
      },
    },
  } as unknown as Parameters<typeof judgeBenchmark>[1]['client'] & { calls: Array<Record<string, unknown>> };
}

const BASE = {
  answer: 'Notice W912HN-27-R-0004 is open; responses due January 9, 2027. The incumbent is Acme Facilities. Contact Jane Roe. Also, Fort X has a $40M program.',
  evidence: '{"solicitationNumber":"W912HN-27-R-0004","responseDeadLine":"2027-01-09","incumbent":"Acme Facilities","poc":"Jane Roe"}',
};
const EXTRACT = { facts: [
  { fact: 'W912HN-27-R-0004 is open, due Jan 9 2027', kind: 'open_notice', supported: true, evidence_quote: '"solicitationNumber":"W912HN-27-R-0004"' },
  { fact: 'The incumbent is Acme Facilities', kind: 'incumbent', supported: true, evidence_quote: '"incumbent":"Acme Facilities"' },
  { fact: 'Contact Jane Roe', kind: 'contracting_officer', supported: true, evidence_quote: 'Jane Roe' },
  { fact: 'Fort X has a $40M program', kind: 'other', supported: true, evidence_quote: '$40M program' }, // quote not in evidence
] };

describe('judgeBenchmark (model claims are checked in software)', () => {
  it('keeps supported facts only when the quote is in the baseline evidence; the rest are baseline errors', async () => {
    const client = fakeClient([EXTRACT, { checks: [
      { index: 0, status: 'present', answer_quote: 'W912HN-27-R-0004' },
      { index: 1, status: 'paraphrased', answer_quote: 'Acme held it before' }, // quote not in answer → missing
      { index: 2, status: 'missing', answer_quote: '' },
    ], invented_entities: ['Bob Smith', 'W912HN-27-R-0004', 'Ghost Office'] }]);
    const ask = { answer: 'Open: W912HN-27-R-0004, due January 9, 2027. Talk to Bob Smith.', evidence: '{"solicitationNumber":"W912HN-27-R-0004"}' };
    const r = await judgeBenchmark({ ask, baseline: BASE }, { client, model: 'judge-x' });
    expect(r.facts_supported.map((f) => f.kind)).toEqual(['open_notice', 'incumbent', 'contracting_officer']);
    expect(r.baseline_errors).toEqual(['Fort X has a $40M program']);
    expect(r.checks.map((c) => c.status)).toEqual(['present', 'missing', 'missing']);
    // 'W912HN…' is in the evidence and 'Ghost Office' is not in the answer: both dropped. Bob Smith stays.
    expect(r.invented_entities).toEqual(['Bob Smith']);
    expect(r.unsupported_judgments).toBe(4); // $40M quote, bad paraphrase quote, 2 bad entities
  });
  it('refuses to judge with the answering model; no baseline means only the entity check runs', async () => {
    await expect(judgeBenchmark({ ask: { answer: 'x', evidence: '' }, baseline: null }, { client: fakeClient([]), model: 'm', answeringModel: 'm' })).rejects.toThrow(/answering model/);
    const client = fakeClient([{ checks: [], invented_entities: [] }]);
    const r = await judgeBenchmark({ ask: { answer: 'x', evidence: '' }, baseline: null }, { client, model: 'judge-x' });
    expect(client.calls).toHaveLength(1);
    expect(r.facts_supported).toEqual([]);
  });
  it('reports each API call\'s usage to onUsage so the eval run can budget it', async () => {
    const seen: Array<[string, unknown]> = [];
    await judgeBenchmark({ ask: { answer: 'x', evidence: '' }, baseline: BASE }, { client: fakeClient([EXTRACT, { checks: [], invented_entities: [] }]), model: 'judge-x', onUsage: (m, u) => seen.push([m, u]) });
    expect(seen).toEqual([['judge-x', { input_tokens: 1, output_tokens: 1 }], ['judge-x', { input_tokens: 1, output_tokens: 1 }]]);
  });
  it('contains() ignores case, curly quotes and whitespace', () => {
    expect(contains('The  incumbent is “Acme”', 'the incumbent is "acme"')).toBe(true);
    expect(contains('abc', '')).toBe(false);
  });
});

describe('mergeJudge', () => {
  const det = gradeDeterministic({ ask: { answer: 'clean', evidence: '' }, baseline: { answer: 'clean', evidence: '' }, dimensions: ['facts', 'missed_facts', 'dates'] });
  const judge = (over: Partial<Parameters<typeof mergeJudge>[1]>) => ({ facts_supported: [], baseline_errors: [], checks: [], invented_entities: [], unsupported_judgments: 0, model: 'j', ...over });
  it('a missing decision-critical fact is a HARD worse; a missing "other" fact is not', () => {
    const fs = [{ fact: 'incumbent Acme', kind: 'incumbent' as const, evidence_quote: 'Acme' }, { fact: 'a figure', kind: 'other' as const, evidence_quote: 'x' }];
    const g1 = mergeJudge(det, judge({ facts_supported: fs, checks: [{ fact: 'incumbent Acme', kind: 'incumbent', status: 'missing', answer_quote: '' }, { fact: 'a figure', kind: 'other', status: 'present', answer_quote: 'x' }] }), ['facts', 'missed_facts']);
    expect(g1.hard.missed_facts.verdict).toBe('worse');
    expect(g1.blocks_release).toBe(true);
    const g2 = mergeJudge(det, judge({ facts_supported: fs, checks: [{ fact: 'incumbent Acme', kind: 'incumbent', status: 'present', answer_quote: 'Acme' }, { fact: 'a figure', kind: 'other', status: 'missing', answer_quote: '' }] }), ['facts', 'missed_facts']);
    expect(g2.hard.missed_facts).toMatchObject({ verdict: 'same', ask: ['other: a figure'] });
    expect(g2.blocks_release).toBe(false);
  });
  it('invented entities make facts worse vs a clean baseline; the input grade is not mutated', () => {
    const g = mergeJudge(det, judge({ invented_entities: ['Bob Smith'] }), ['facts']);
    expect(g.hard.facts).toMatchObject({ verdict: 'worse', ask: ['entity: Bob Smith'] });
    expect(det.hard.facts.ask).toEqual([]);
  });
  it('no baseline facts at all leaves missed_facts not graded', () => {
    expect(mergeJudge(det, judge({}), ['missed_facts']).hard.missed_facts.verdict).toBe('not_graded');
  });
});

describe('judgeRubricSha256: a hash of exactly what the judge is sent (W0-2a)', () => {
  it('equals the hash of the system prompts and schemas judgeBenchmark actually sends', async () => {
    const { judgeRubricSha256 } = await import('./benchmark-judge');
    const client = fakeClient([{ facts: [] }, { checks: [], invented_entities: [] }]);
    await judgeBenchmark({ ask: { answer: 'a', evidence: 'e' }, baseline: { answer: 'b', evidence: 'f' } }, { client, model: 'judge-x' });
    expect(client.calls).toHaveLength(2);
    const sent = client.calls.map((c) => ({ system: c.system as string, schema: (c.output_config as { format: { schema: unknown } }).format.schema }));
    expect(judgeRubricSha256({ extract: sent[0], check: sent[1], max_tokens: client.calls[0].max_tokens as number })).toBe(judgeRubricSha256());
  });

  it('sends the judge output ceiling on every call, high enough for a reasoning judge (Dec 16 truncations at 6,000)', async () => {
    const { JUDGE_MAX_TOKENS } = await import('./benchmark-judge');
    const client = fakeClient([{ facts: [] }, { checks: [], invented_entities: [] }]);
    await judgeBenchmark({ ask: { answer: 'a', evidence: 'e' }, baseline: { answer: 'b', evidence: 'f' } }, { client, model: 'judge-x' });
    expect(client.calls.map((c) => c.max_tokens)).toEqual([JUDGE_MAX_TOKENS, JUDGE_MAX_TOKENS]);
    expect(JUDGE_MAX_TOKENS).toBeGreaterThanOrEqual(32000);
  });

  it('changes when any rubric text or schema changes', async () => {
    const { judgeRubricSha256, JUDGE_RUBRIC } = await import('./benchmark-judge');
    const r = JSON.parse(JSON.stringify(JUDGE_RUBRIC)) as typeof JUDGE_RUBRIC;
    const base = judgeRubricSha256(r);
    expect(base).toMatch(/^[0-9a-f]{64}$/);
    expect(judgeRubricSha256({ ...r, extract: { ...r.extract, system: `${r.extract.system} ` } })).not.toBe(base);
    expect(judgeRubricSha256({ ...r, check: { ...r.check, system: `${r.check.system}.` } })).not.toBe(base);
    expect(judgeRubricSha256({ ...r, check: { ...r.check, schema: { ...r.check.schema, required: ['checks'] } } })).not.toBe(base);
    expect(judgeRubricSha256({ ...r, max_tokens: 6000 })).not.toBe(base);
  });
});

describe('direct Anthropic judge client sends a 32k-ceiling call (Neon on #3590)', () => {
  const stub = (sent: string[]) => (async (url: RequestInfo | URL) => {
    sent.push(String(url));
    return new Response(JSON.stringify({
      id: 'msg_1', type: 'message', role: 'assistant', model: 'claude-sonnet-5-5',
      content: [{ type: 'text', text: JSON.stringify({ checks: [], invented_entities: [] }) }],
      stop_reason: 'end_turn', stop_sequence: null, usage: { input_tokens: 1, output_tokens: 1 },
    }), { status: 200, headers: { 'content-type': 'application/json' } });
  }) as typeof fetch;

  it('a bare SDK client refuses the judge call before sending (the trap)', async () => {
    const Anthropic = (await import('@anthropic-ai/sdk')).default;
    const sent: string[] = [];
    const client = new Anthropic({ apiKey: 'test', fetch: stub(sent), maxRetries: 0 }) as unknown as Parameters<typeof judgeBenchmark>[1]['client'];
    await expect(judgeBenchmark({ ask: { answer: 'a', evidence: 'e' }, baseline: null }, { client, model: 'claude-sonnet-5-5' })).rejects.toThrow(/Streaming is required/);
    expect(sent).toHaveLength(0);
  });

  it('judgeAnthropicClient() sends it and the grade comes back', async () => {
    const { judgeAnthropicClient } = await import('./benchmark-judge');
    const sent: string[] = [];
    const client = judgeAnthropicClient({ apiKey: 'test', fetch: stub(sent), maxRetries: 0 }) as Parameters<typeof judgeBenchmark>[1]['client'];
    const r = await judgeBenchmark({ ask: { answer: 'a', evidence: 'e' }, baseline: null }, { client, model: 'claude-sonnet-5-5' });
    expect(sent).toHaveLength(1);
    expect(r.invented_entities).toEqual([]);
  });

  it('judgeBenchmark with no injected client builds one that sends (the default wiring, not just the helper)', async () => {
    const sent: string[] = [];
    const prevKey = process.env.ANTHROPIC_API_KEY;
    process.env.ANTHROPIC_API_KEY = 'test';
    const realFetch = globalThis.fetch;
    globalThis.fetch = stub(sent);
    try {
      const r = await judgeBenchmark({ ask: { answer: 'a', evidence: 'e' }, baseline: null }, { model: 'claude-sonnet-5-5' });
      expect(r.invented_entities).toEqual([]);
    } finally {
      globalThis.fetch = realFetch;
      if (prevKey === undefined) delete process.env.ANTHROPIC_API_KEY; else process.env.ANTHROPIC_API_KEY = prevKey;
    }
    expect(sent).toHaveLength(1);
  });
});
