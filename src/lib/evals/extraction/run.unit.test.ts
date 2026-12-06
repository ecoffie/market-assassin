import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { EXTRACTION_PIPELINE_FILES, extractionPipelineVersion, runFingerprint, runGoldCase } from './run';
import { openAiCompatibleCaller } from './model-client';
import { sha256, type GoldFile, type PackageSnapshot } from './gold';
import type { CallStat } from './score';
import type { ExtractionModelCall } from '@/lib/proposal/compliance-matrix';

const TEXT =
  'INSTRUCTIONS TO OFFERORS\n\n' +
  'Quotes shall be emailed to the Contracting Officer no later than 2:00 PM on March 3, 2027. ' +
  'The technical volume shall not exceed ten (10) pages in 12-point font. ' +
  'The Government will evaluate past performance for recency and relevance to this requirement. ' +
  'The contractor shall provide all labor, materials and equipment to replace the roof of Building 12.';

const snapshot: PackageSnapshot = {
  notice_id: 'n1', solicitation_number: 'W912-27-Q-0001', title: 'Roof replacement', notice_type: 'Solicitation',
  fetched_at: '2025-03-01T00:00:00Z',
  documents: [{ document_id: 'd1', filename: 'RFQ.docx', text: TEXT, doc_kind: null, role: 'attachment' }],
};

const gold: GoldFile = {
  notice_id: 'n1', solicitation_number: 'W912-27-Q-0001', label: 'Roof replacement', notice_type: 'Solicitation',
  built: '2025-03-01', method: 'test', selection: { source: 'sam_opportunities_public_sample', rule: 'test sample' }, reviewed_by: 'Reviewer', reviewed_at: '2025-03-01',
  documents: [{ document_id: 'd1', filename: 'RFQ.docx', sha256: sha256(TEXT), chars: TEXT.length }],
  anchors: [
    { id: 'A01', document_id: 'd1', category: 'submission', sentence: 'Quotes shall be emailed to the Contracting Officer no later than 2:00 PM on March 3, 2027.' },
    { id: 'A02', document_id: 'd1', category: 'evaluation', sentence: 'The Government will evaluate past performance for recency and relevance to this requirement.' },
    { id: 'A03', document_id: 'd1', category: 'technical', sentence: 'The contractor shall provide all labor, materials and equipment to replace the roof of Building 12.' },
  ],
};

/** A fake model: finds A01 with a verbatim quote, invents one row, misses the rest. */
const fake: ExtractionModelCall = async () => ({
  model: 'fake',
  text: JSON.stringify({
    requirements: [
      {
        id: 'REQ-001',
        requirement: 'Email quotes to the Contracting Officer by 2:00 PM on March 3, 2027',
        category: 'submission',
        source_quote: 'Quotes shall be emailed to the Contracting Officer no later than 2:00 PM on March 3, 2027.',
      },
      {
        id: 'REQ-002',
        requirement: 'Provide a 5-year warranty on all roofing materials',
        category: 'technical',
        source_quote: 'The contractor shall provide a five year warranty on all roofing materials installed under this contract.',
      },
    ],
  }),
});

describe('runGoldCase', () => {
  it('scores a model through the production gate: found, missed and invented', async () => {
    const stats: CallStat[] = [];
    const counted: ExtractionModelCall = async (req) => {
      stats.push({ ms: 10, input_tokens: 100, output_tokens: 50, cost_usd: 0.0001, ok: true });
      return fake(req);
    };
    const r = await runGoldCase(gold, snapshot, counted, stats);
    expect(r.errors).toEqual([]);
    const s = r.score!;
    expect(s.anchors.find((a) => a.id === 'A01')).toMatchObject({ found: true, category_match: true });
    expect(s.anchors.find((a) => a.id === 'A02')!.found).toBe(false);
    expect(s.rows_withheld).toBeGreaterThanOrEqual(1);
    expect(s.windows_ok).toBe(s.windows_planned);
    expect(s.calls).toBe(stats.length);
    expect(r.models_answered).toEqual(['fake']);
  });

  it('marks every window failed when the model only errors, and finds nothing', async () => {
    const broken: ExtractionModelCall = async () => { throw new Error('down'); };
    const r = await runGoldCase(gold, snapshot, broken, []);
    expect(r.score!.windows_ok).toBe(0);
    expect(r.score!.anchors_found).toBe(0);
  });

  it('refuses to score when the gold does not match the snapshot', async () => {
    const changed = { ...snapshot, documents: [{ ...snapshot.documents[0], text: TEXT + ' Amendment 1.' }] };
    const r = await runGoldCase(gold, changed, fake, []);
    expect(r.score).toBeNull();
    expect(r.errors.join()).toMatch(/text changed/);
  });

  it('counts and prices a call that outlives the deadline in its own case', async () => {
    // Real caller over a fake endpoint that answers after the extraction deadline.
    let release!: () => void;
    const gate = new Promise<void>((r) => { release = r; });
    const slowFetch = async () => {
      await gate;
      return {
        ok: true, status: 200, text: async () => '',
        json: async () => ({ choices: [{ message: { content: '{"requirements":[]}' } }], usage: { prompt_tokens: 1000, completion_tokens: 200 } }),
      };
    };
    const caller = openAiCompatibleCaller(
      { id: 'slow', base_url: 'http://x', model: 'slow', price_in_per_m: 1, price_out_per_m: 2 },
      {}, slowFetch as never,
    );
    const pending = runGoldCase(gold, snapshot, caller.call, caller.stats, { deadlineMs: 5, settle: caller.settle });
    setTimeout(release, 40);
    const r = await pending;
    const s = r.score!;
    expect(s.windows_ok).toBe(0);
    expect(s.calls).toBeGreaterThan(0);
    expect(s.calls).toBe(caller.stats.length);
    expect(s.cost_usd).toBeGreaterThan(0);
  });
});

describe('runFingerprint', () => {
  const base = { gold: [gold], snapshots: [snapshot], limit: null, deadline: 'production' as const, pipelineVersion: 'pipeline-a' };
  it('is stable and ignores case order', () => {
    const other = { ...gold, notice_id: 'n2' };
    const snap2 = { ...snapshot, notice_id: 'n2' };
    expect(runFingerprint({ ...base, gold: [gold, other], snapshots: [snapshot, snap2] }))
      .toBe(runFingerprint({ ...base, gold: [other, gold], snapshots: [snap2, snapshot] }));
  });
  it('changes when only the extraction pipeline version changes', () => {
    const sources = Object.fromEntries(EXTRACTION_PIPELINE_FILES.map((path) => [path, readFileSync(path, 'utf8')]));
    const promptSource = 'src/lib/proposal/compliance-matrix.ts';
    const original = extractionPipelineVersion(sources);
    const modified = extractionPipelineVersion({ ...sources, [promptSource]: sources[promptSource] + '\n' });
    expect(runFingerprint({ ...base, pipelineVersion: original }))
      .not.toEqual(runFingerprint({ ...base, pipelineVersion: modified }));
  });
  it('changes with the gold, the snapshot text, the limit or the deadline mode', () => {
    const fp = runFingerprint(base);
    expect(runFingerprint({ ...base, gold: [{ ...gold, anchors: gold.anchors.slice(1) }] })).not.toBe(fp);
    expect(runFingerprint({ ...base, snapshots: [{ ...snapshot, documents: [{ ...snapshot.documents[0], text: TEXT + ' x' }] }] })).not.toBe(fp);
    expect(runFingerprint({ ...base, limit: 3 })).not.toBe(fp);
    expect(runFingerprint({ ...base, deadline: 'none' })).not.toBe(fp);
  });
});
