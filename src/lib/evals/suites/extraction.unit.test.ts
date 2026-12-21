import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { budgetedCall, extractionSuite, EXTRACTION_DEFAULTS } from './extraction';
import { compareConfigs, runSuite, spendTracker } from '../harness';
import { sha256, type GoldFile, type PackageSnapshot } from '../extraction/gold';
import type { CallStat } from '../extraction/score';
import type { ModelSpec } from '../extraction/model-client';
import type { ExtractionModelCall } from '@/lib/proposal/compliance-matrix';
import type { SuiteContext } from '../types';

const TEXT =
  'INSTRUCTIONS TO OFFERORS\n\n' +
  'Quotes shall be emailed to the Contracting Officer no later than 2:00 PM on March 3, 2025. ' +
  'The Government will evaluate past performance for recency and relevance to this requirement. ' +
  'The contractor shall provide all labor, materials and equipment to replace the roof of Building 12.';
const SNAP: PackageSnapshot = {
  notice_id: 'n1', solicitation_number: 'W912-25-Q-0001', title: 'Roof replacement', notice_type: 'Solicitation', fetched_at: '2025-01-10T00:00:00Z',
  documents: [{ document_id: 'd1', filename: 'RFQ.docx', text: TEXT, doc_kind: null, role: 'attachment' }],
};
const GOLD = (reviewed: boolean): GoldFile => ({
  notice_id: 'n1', solicitation_number: 'W912-25-Q-0001', label: 'Roof replacement', notice_type: 'Solicitation', built: '2025-01-10', method: 'test',
  selection: { source: 'sam_opportunities_public_sample', rule: 'test sample' }, reviewed_by: reviewed ? 'Reviewer' : null, reviewed_at: reviewed ? '2025-01-10' : null,
  documents: [{ document_id: 'd1', filename: 'RFQ.docx', sha256: sha256(TEXT), chars: TEXT.length }],
  anchors: [
    { id: 'A01', document_id: 'd1', category: 'submission', sentence: 'Quotes shall be emailed to the Contracting Officer no later than 2:00 PM on March 3, 2025.' },
    { id: 'A02', document_id: 'd1', category: 'evaluation', sentence: 'The Government will evaluate past performance for recency and relevance to this requirement.' },
    { id: 'A03', document_id: 'd1', category: 'technical', sentence: 'The contractor shall provide all labor, materials and equipment to replace the roof of Building 12.' },
  ],
} as GoldFile);
const MODELS: ModelSpec[] = [
  { id: 'test/finder', base_url: 'https://example.invalid/v1', model: 'm', api_key_env: 'TEST_EXTRACTION_KEY', price_in_per_m: 1, price_out_per_m: 2 },
  { id: 'test/unpriced', base_url: 'https://example.invalid/v1', model: 'm', price_in_per_m: null, price_out_per_m: null },
];
const row = (id: string, q: string, cat: string) => ({ id, requirement: q.replace(/\.$/, ''), category: cat, source_quote: q });
/** Finds every anchor verbatim; each call costs $0.001 (or unmeasured for the unpriced model). */
function fakeCaller(m: ModelSpec) {
  const stats: CallStat[] = [];
  const call: ExtractionModelCall = async () => {
    stats.push({ ms: 5, input_tokens: 100, output_tokens: 50, cost_usd: m.price_in_per_m === null ? null : 0.001, ok: true });
    return { model: m.id, text: JSON.stringify({ requirements: GOLD(true).anchors.map((a, i) => row(`R${i}`, a.sentence, a.category)) }) };
  };
  return { call, stats, settle: async () => {} };
}

let root: string;
const setup = (reviewed: boolean, withSnap = true, modelsPayload: unknown = { note: 'test models', models: MODELS }) => {
  mkdirSync(join(root, 'scripts/extraction-eval/gold'), { recursive: true });
  writeFileSync(join(root, 'scripts/extraction-eval/gold/n1.json'), JSON.stringify(GOLD(reviewed)));
  writeFileSync(join(root, 'scripts/extraction-eval/models.json'), JSON.stringify(modelsPayload));
  if (withSnap) { mkdirSync(join(root, 'scripts/extraction-eval/out/snapshots'), { recursive: true }); writeFileSync(join(root, 'scripts/extraction-eval/out/snapshots/n1.json'), JSON.stringify(SNAP)); }
};
const ctx = (config: string | null, args: Record<string, string> = {}, budget = 1): SuiteContext => ({ config, args, outDir: root, ...spendTracker('model', budget) });
const suite = (env: Record<string, string | undefined> = { TEST_EXTRACTION_KEY: 'x' }) => extractionSuite({ root, env, caller: (m) => fakeCaller(m) });

beforeEach(() => { root = mkdtempSync(join(tmpdir(), 'extraction-suite-')); });
afterEach(() => { rmSync(root, { recursive: true, force: true }); });

describe('extraction suite', () => {
  it('one case per gold file; a draft is tagged', () => {
    setup(false);
    expect(suite().cases()).toEqual([{ id: 'n1', notice_id: 'n1', reviewed: false, tags: ['draft-gold'] }]);
    expect(suite().kind).toBe('model');
    expect(suite().defaultRuns).toBe(1);
  });
  it('no gold files: no cases', () => {
    expect(suite().cases()).toEqual([]);
  });
  it('grades through the production gate: recall, invented, windows, measured cost', async () => {
    setup(true);
    const c = ctx('test/finder');
    const o = await suite().runCase(suite().cases()[0], c);
    expect(o).toMatchObject({ pass: true, score: 100, max: 100, axes: { recall: true, invented: true, windows: true }, failures: [] });
    expect(o.cost_usd).toBeGreaterThan(0);
    expect(c.spentUsd()).toBeCloseTo(o.cost_usd!, 10);
  });
  it('a recall below the threshold fails with the numbers', async () => {
    setup(true);
    const o = await suite().runCase(suite().cases()[0], ctx('test/finder', { 'min-recall': '1.01' }));
    expect(o.pass).toBe(false);
    expect(o.failures).toEqual(['recall: 3/3 = 1.00 < 1.01']);
  });
  it.each([
    ['no --config', null, {}, { TEST_EXTRACTION_KEY: 'x' }, /no model: pass --config/],
    ['unknown model', 'test/nope', {}, { TEST_EXTRACTION_KEY: 'x' }, /unknown model test\/nope/],
    ['key unset', 'test/finder', {}, {}, /TEST_EXTRACTION_KEY is not set/],
  ] as const)('ungraded, never pass or fail: %s', async (_n, config, args, env, re) => {
    setup(true);
    const s = suite(env as Record<string, string>);
    const o = await s.runCase(s.cases()[0], ctx(config, args));
    expect(o.pass).toBeNull();
    expect(o.error).toMatch(re);
  });
  it('ungraded: snapshot missing; draft gold without --draft', async () => {
    setup(true, false);
    expect((await suite().runCase(suite().cases()[0], ctx('test/finder'))).error).toMatch(/package snapshot missing/);
    setup(false);
    expect((await suite().runCase(suite().cases()[0], ctx('test/finder'))).error).toMatch(/DRAFT gold/);
    expect((await suite().runCase(suite().cases()[0], ctx('test/finder', { draft: 'true' }))).pass).toBe(true);
  });
  it('an unpriced model is unmeasured: the budget stops the run', async () => {
    setup(true);
    const c = ctx('test/unpriced');
    await suite().runCase(suite().cases()[0], c);
    expect(c.overBudget()).toBe(true);
    expect(c.budgetStopReason?.()).toMatch(/cost unmeasured/);
  });
  it('reads both { models: [...] } (repo models.json shape) and bare array; fails closed on malformed models file', async () => {
    setup(true, true, MODELS);
    expect((await suite().runCase(suite().cases()[0], ctx('test/finder'))).pass).toBe(true);
    setup(true, true, { note: 'corrupt' });
    const bad = await suite().runCase(suite().cases()[0], ctx('test/finder'));
    expect(bad.pass).toBeNull();
    expect(bad.error).toMatch(/invalid models file/);
    // Real committed scripts/extraction-eval/models.json parses without throwing.
    setup(true, true, { note: 'unused' });
    const realModelsPath = join(process.cwd(), 'scripts/extraction-eval/models.json');
    const missingKey = await suite({}).runCase(suite({}).cases()[0], ctx('openai/gpt-4o-mini', { models: realModelsPath }));
    expect(missingKey.pass).toBeNull();
    expect(missingKey.error).toMatch(/OPENAI_API_KEY is not set/);
  });
  it('compareConfigs with checkTtft=false passes two extraction models when graded, and fails when ungraded/0-case', async () => {
    setup(true);
    const s = suite();
    expect(s.configLatencyBudget).toBe('none');
    const r1 = await runSuite(s, ctx('test/finder'), { runs: 1 });
    const r2 = await runSuite(s, ctx('test/finder'), { runs: 1 });
    const cc = compareConfigs([r1, r2], { checkTtft: s.configLatencyBudget !== 'none' });
    expect(cc.exit).toBe(0);
    expect(cc.verdicts[0]?.pass).toBe(true);
    expect(cc.verdicts[0]?.ttftOver).toBe(false);
    // Missing key → ungraded on both sides must NEVER return PASS.
    const u1 = await runSuite(suite({}), ctx('test/finder'), { runs: 1 });
    const u2 = await runSuite(suite({}), ctx('test/finder'), { runs: 1 });
    const ucc = compareConfigs([u1, u2], { checkTtft: s.configLatencyBudget !== 'none' });
    expect(ucc.exit).toBe(1);
    expect(ucc.verdicts[0]?.pass).toBe(false);
    expect(ucc.verdicts[0]?.ungraded).toBe(true);
  });
  it('all-failed calls report unknown (null) cost, never $0', async () => {
    setup(true);
    const failingSuite = extractionSuite({
      root,
      env: { TEST_EXTRACTION_KEY: 'x' },
      caller: () => {
        const stats: CallStat[] = [];
        const call: ExtractionModelCall = async () => {
          stats.push({ ms: 5, input_tokens: null, output_tokens: null, cost_usd: null, ok: false });
          throw new Error('timeout');
        };
        return { call, stats, settle: async () => {} };
      },
    });
    const c = ctx('test/finder');
    const o = await failingSuite.runCase(failingSuite.cases()[0], c);
    expect(o.pass).toBe(false);
    expect(o.cost_usd).toBeNull();
    expect(c.overBudget()).toBe(true);
    expect(c.budgetStopReason?.()).toMatch(/cost unmeasured/);
  });
  it('fingerprint: prompts, the model spec, thresholds, pipeline version and the gold+snapshot hash', () => {
    setup(true);
    const f = suite().fingerprintInputs!(ctx('test/finder'));
    expect(Object.keys(f.prompts ?? {})).toEqual(['system', 'amendment']);
    expect(f.models).toEqual(['test/finder']);
    expect(f.settings).toMatchObject({
      minRecall: EXTRACTION_DEFAULTS.minRecall,
      maxInvented: EXTRACTION_DEFAULTS.maxInvented,
      draft: false,
      model_spec: { id: 'test/finder', model: 'm', base_url: 'https://example.invalid/v1', json_mode: true },
    });
    expect(typeof f.settings?.extraction_pipeline_version).toBe('string');
    expect((f.settings?.extraction_pipeline_version as string).length).toBeGreaterThan(0);
    expect(typeof f.settings?.gold_and_snapshots).toBe('string');
    // No max_tokens on the spec: the key is absent, so fingerprints from before per-model limits are unchanged.
    expect(f.settings?.model_spec).not.toHaveProperty('max_tokens');
    // Unvalidated --config strings never enter fingerprint.models (prevents accidental secret persistence in public history).
    const unknownFp = suite().fingerprintInputs!(ctx('sk-not-a-valid-model-id'));
    expect(unknownFp.models).toBeNull();
  });
});

describe('extraction fingerprint: a per-model output limit (Codex P2 on #3578)', () => {
  it('records max_tokens when the spec sets it, so a 4000 run and a 16000 run do not share a fingerprint', () => {
    setup(true, true, { note: 'test models', models: MODELS.map((m) => (m.id === 'test/finder' ? { ...m, max_tokens: 16000 } : m)) });
    const f = suite().fingerprintInputs!(ctx('test/finder'));
    expect(f.settings?.model_spec).toMatchObject({ id: 'test/finder', max_tokens: 16000 });
  });
  it('two runs whose external model files differ only in max_tokens (4000, 16000, unset) fingerprint differently', () => {
    const fingerprintWith = (max_tokens?: number) => {
      setup(true, true, { note: 'test models', models: MODELS.map((m) => (m.id === 'test/finder' && max_tokens !== undefined ? { ...m, max_tokens } : m)) });
      return JSON.stringify(suite().fingerprintInputs!(ctx('test/finder')).settings);
    };
    const [unset, low, high] = [fingerprintWith(), fingerprintWith(4000), fingerprintWith(16000)];
    expect(new Set([unset, low, high]).size).toBe(3);
  });
});

describe('budgetedCall', () => {
  it('refuses a call once over budget, before it is sent', async () => {
    let sent = 0;
    const stats: CallStat[] = [];
    const inner: ExtractionModelCall = async () => { sent++; stats.push({ ms: 1, input_tokens: 1, output_tokens: 1, cost_usd: 0.6, ok: true }); return { text: '{}', model: 'm' }; };
    const c = ctx('m', {}, 1);
    const call = budgetedCall(inner, stats, c);
    const req = { system: '', user: '', maxTokens: 1, temperature: 0 } as Parameters<ExtractionModelCall>[0];
    await call(req); await call(req);
    await expect(call(req)).rejects.toThrow(/budget reached/);
    expect(sent).toBe(2);
    expect(c.spentUsd()).toBeCloseTo(1.2);
  });
  it('charges concurrent calls exactly once (no double-counting across parallel windows)', async () => {
    const stats: CallStat[] = [];
    const resolvers: Array<() => void> = [];
    const inner: ExtractionModelCall = () => new Promise((resolve) => {
      resolvers.push(() => {
        stats.push({ ms: 1, input_tokens: 1, output_tokens: 1, cost_usd: 0.4, ok: true });
        resolve({ text: '{}', model: 'm' });
      });
    });
    const c = ctx('m', {}, 1);
    const call = budgetedCall(inner, stats, c);
    const req = { system: '', user: '', maxTokens: 1, temperature: 0 } as Parameters<ExtractionModelCall>[0];
    const p1 = call(req);
    const p2 = call(req);
    resolvers[0]();
    await p1;
    resolvers[1]();
    await p2;
    expect(c.spentUsd()).toBeCloseTo(0.8);
    expect(c.overBudget()).toBe(false);
  });
  it('a failed/timed-out call marks cost unmeasured (fail closed on budget, never $0)', async () => {
    const stats: CallStat[] = [];
    const inner: ExtractionModelCall = async () => { stats.push({ ms: 1, input_tokens: null, output_tokens: null, cost_usd: null, ok: false }); throw new Error('down'); };
    const c = ctx('m');
    await expect(budgetedCall(inner, stats, c)({} as never)).rejects.toThrow('down');
    expect(c.overBudget()).toBe(true);
    expect(c.budgetStopReason?.()).toMatch(/cost unmeasured/);
    expect(c.spentUsd()).toBe(0);
  });
});
