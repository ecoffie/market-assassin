import { describe, expect, it } from 'vitest';
import { compareMarkdown, percentile, scoreCase, summarizeRun, type CallStat, type CaseInput } from './score';
import type { ResolvedAnchor } from './gold';

const anchor = (id: string, start: number, end: number, category: ResolvedAnchor['category'] = 'submission'): ResolvedAnchor => ({
  id, document_id: 'd1', filename: 'd1.docx', category, sentence: 'x'.repeat(end - start), char_start: start, char_end: end,
});
const row = (start: number, end: number, category = 'submission', document_id = 'd1') => ({
  category, verification: { found_in: [{ document_id, char_start: start, char_end: end }] },
});
const call = (over: Partial<CallStat> = {}): CallStat => ({ ms: 1000, input_tokens: 1000, output_tokens: 200, cost_usd: 0.001, ok: true, ...over });
const input = (over: Partial<CaseInput> = {}): CaseInput => ({
  notice_id: 'n1', label: 'Case', reviewed: true,
  anchors: [anchor('A01', 100, 200), anchor('A02', 500, 600, 'evaluation'), anchor('A03', 900, 1000)],
  requirements: [], interpretations: [], withheld: [], windows: [{ status: 'ok' }], calls: [call()], wall_ms: 2000, ...over,
});

describe('scoreCase', () => {
  it('counts an anchor found only when verified evidence overlaps it in the same document', () => {
    const s = scoreCase(input({
      requirements: [row(150, 260), row(500, 600, 'technical'), row(900, 1000, 'submission', 'd2')],
    }));
    expect(s.anchors.map((a) => a.found)).toEqual([true, true, false]);
    expect(s.recall).toBeCloseTo(2 / 3);
    expect(s.category_matches).toBe(1);
    expect(s.anchors[1]).toMatchObject({ category_match: false, categories_returned: ['technical'] });
  });

  it('reports an interpretation beside recall, not inside it', () => {
    const s = scoreCase(input({ interpretations: [row(100, 200)] }));
    expect(s.anchors_found).toBe(0);
    expect(s.anchors_found_incl_interpretations).toBe(1);
    expect(s.anchors[0].found_as_interpretation).toBe(true);
  });

  it('scores invented rows as the withheld share of everything produced', () => {
    const s = scoreCase(input({
      requirements: [row(100, 200), row(300, 400), row(700, 800)],
      withheld: [{ withheld_reason: 'unverifiable' }],
    }));
    expect(s.invented_share).toBe(0.25);
    expect(s.withheld_by_reason).toEqual({ unverifiable: 1 });
  });

  it('makes cost unknown, never zero, when a successful call has no price or token count', () => {
    expect(scoreCase(input({ calls: [call(), call({ cost_usd: null })] })).cost_usd).toBeNull();
    expect(scoreCase(input({ calls: [call(), call({ cost_usd: 0.002 })] })).cost_usd).toBeCloseTo(0.003);
  });

  it('counts failed calls without letting them blank the cost', () => {
    const s = scoreCase(input({ calls: [call(), call({ ok: false, cost_usd: null, input_tokens: null, output_tokens: null })] }));
    expect(s.calls_failed).toBe(1);
    expect(s.cost_usd).toBeCloseTo(0.001);
  });

  it('gives no invented share when the model produced nothing', () => {
    expect(scoreCase(input()).invented_share).toBeNull();
  });
});

describe('summarizeRun', () => {
  it('reports micro and macro recall and keeps draft cases visible', () => {
    const a = scoreCase(input({ requirements: [row(100, 200), row(500, 600, 'evaluation'), row(900, 1000)] }));
    const b = scoreCase(input({ reviewed: false, anchors: [anchor('A01', 100, 200)] }));
    const r = summarizeRun('m', [a, b], [call(), call(), call({ ok: false })]);
    expect(r.recall_micro).toBe(3 / 4);
    expect(r.recall_macro).toBe(0.5);
    expect(r.category_accuracy).toBe(1);
    expect(r.reviewed_cases).toBe(1);
    expect(compareMarkdown([r])).toMatch(/DRAFT/);
    expect(compareMarkdown([r])).toMatch(/\| m \| 2 \(1 reviewed\) \| 3\/4 \| 50\.0% \|/);
  });

  it('labels unknown cost as unknown in the table', () => {
    const r = summarizeRun('m', [scoreCase(input({ calls: [call({ cost_usd: null })] }))], [call()]);
    expect(r.cost_usd_per_case).toBeNull();
    expect(compareMarkdown([r])).toMatch(/\| unknown \|/);
  });
});

describe('percentile', () => {
  it('uses nearest rank and returns null for no data', () => {
    expect(percentile([5, 1, 3, 2, 4], 50)).toBe(3);
    expect(percentile([1, 2, 3, 4, 100], 95)).toBe(100);
    expect(percentile([], 50)).toBeNull();
  });
});
