import { describe, it, expect } from 'vitest';
import { complianceMatrixSuite, gradeCompliance, type ComplianceCase } from './compliance-matrix';
import type { MatrixSourceDoc } from '@/lib/proposal/matrix-verification';

const SRC: Record<string, MatrixSourceDoc> = {
  a: { document_id: 'a', filename: 'RFP.pdf', role: 'attachment', text: 'L.1 Format\nProposals shall not exceed 25 pages, excluding resumes and the cover letter.' },
};
const QUOTE = 'Proposals shall not exceed 25 pages, excluding resumes and the cover letter.';
const failedAxes = (o: ReturnType<typeof gradeCompliance>) => Object.entries(o.axes ?? {}).filter(([, ok]) => !ok).map(([a]) => a);

describe('gradeCompliance', () => {
  it('plan: grades each stated disposition and that every document is accounted for', () => {
    const c: ComplianceCase = {
      id: 't', kind: 'plan', solicitation_number: '36C24525Q0123',
      documents: [
        { document_id: 'x', filename: 'x.pdf', text: 'The contractor shall clean.' },
        { document_id: 'y', filename: 'y.pdf', text: '' },
      ],
      expect: { dispositions: { x: 'extract', y: 'extract' } },
    };
    const o = gradeCompliance(c, SRC);
    expect(o.pass).toBe(false);
    expect(o.failures).toEqual(['disposition: y: expected extract, got empty (no readable text)']);
    expect(o.axes).toEqual({ disposition: false, accounted: true });
  });
  it('verify: bucket, quote status, withheld reason and section are separate axes', () => {
    const c: ComplianceCase = {
      id: 't', kind: 'verify', sources: ['a'],
      rows: [{ id: 'r', requirement: 'Proposals shall not exceed 30 pages', section: 'L.1', source_quote: QUOTE }],
      expect: { rows: { r: { bucket: 'verified', quote_status: 'verified_exact', withheld_reason: 'unverifiable', section_status: 'verified' } } },
    };
    const o = gradeCompliance(c, SRC);
    expect(failedAxes(o)).toEqual(['bucket', 'withheld_reason']);
    expect(o.failures[0]).toBe('bucket: r: expected verified, got withheld (quote_does_not_support_requirement) [verified_exact]');
  });
  it('an unknown source id is ungraded, never a pass', () => {
    const o = gradeCompliance({ id: 't', kind: 'verify', sources: ['nope'], rows: [], expect: {} }, SRC);
    expect(o.pass).toBeNull();
    expect(o.error).toMatch(/unknown source id/);
  });
  it('a row the verifier drops is a failure', () => {
    const o = gradeCompliance({ id: 't', kind: 'verify', sources: ['a'], rows: [], expect: { rows: { r: { bucket: 'verified' } } } }, SRC);
    expect(o.failures).toEqual(['bucket: r: row missing from the result']);
  });
  it('asserts found_in, source_doc, source_evidence, and unsupported_figures (mutation proof)', () => {
    // Wrong found_in + wrong source_doc both fail.
    const wrongDoc = gradeCompliance({
      id: 't', kind: 'verify', sources: ['a'],
      rows: [{ id: 'r', requirement: 'Proposals shall not exceed 25 pages', source_quote: QUOTE }],
      expect: { rows: { r: { bucket: 'verified', found_in: ['other'], source_doc: 'Other.pdf' } } },
    }, SRC);
    expect(wrongDoc.pass).toBe(false);
    expect(failedAxes(wrongDoc)).toEqual(['found_in', 'source_doc']);

    // Interpreted row checks source_evidence_contains.
    const badEv = gradeCompliance({
      id: 't', kind: 'verify', sources: ['a'],
      rows: [{ id: 'r', requirement: 'Proposals must not exceed 25 pages excluding resumes', source_quote: 'Proposals must not exceed 25 pages excluding resumes and cover letter.' }],
      expect: { rows: { r: { bucket: 'interpreted', found_in: ['a'], source_evidence_contains: 'unrelated sentence' } } },
    }, SRC);
    expect(badEv.pass).toBe(false);
    expect(failedAxes(badEv)).toEqual(['source_evidence']);

    // Figure mismatch checks unsupported_figures.
    const badFig = gradeCompliance({
      id: 't', kind: 'verify', sources: ['a'],
      rows: [{ id: 'r', requirement: 'Proposals shall not exceed 30 pages', source_quote: QUOTE }],
      expect: { rows: { r: { bucket: 'withheld', withheld_reason: 'quote_does_not_support_requirement', unsupported_figures: ['99'] } } },
    }, SRC);
    expect(badFig.pass).toBe(false);
    expect(failedAxes(badFig)).toEqual(['unsupported_figures']);
  });
});

describe('compliance-matrix gold cases', () => {
  const suite = complianceMatrixSuite();
  const cases = suite.cases();
  it('ids are unique and every case asserts something it can grade', () => {
    expect(new Set(cases.map((c) => c.id)).size).toBe(cases.length);
    for (const c of cases) {
      const n = Object.keys(c.expect.dispositions ?? {}).length + Object.keys(c.expect.rows ?? {}).length;
      expect(n, c.id).toBeGreaterThan(0);
      if (c.kind === 'plan') for (const id of Object.keys(c.expect.dispositions ?? {})) expect(c.documents?.some((d) => d.document_id === id), `${c.id}/${id}`).toBe(true);
      if (c.kind === 'verify') for (const id of Object.keys(c.expect.rows ?? {})) expect(c.rows?.some((r) => r.id === id), `${c.id}/${id}`).toBe(true);
    }
  });
  it('covers every disposition and every withheld reason', () => {
    const disp = new Set(cases.flatMap((c) => Object.values(c.expect.dispositions ?? {})));
    expect([...disp].sort()).toEqual(['duplicate', 'empty', 'extract', 'foreign_instrument', 'reference_data']);
    const reasons = new Set(cases.flatMap((c) => Object.values(c.expect.rows ?? {}).map((r) => r.withheld_reason).filter(Boolean)));
    expect([...reasons].sort()).toEqual(['no_source_quote', 'quote_does_not_support_requirement', 'source_mismatch', 'source_unavailable', 'unverifiable']);
  });
  it('a known-gap case is the only kind allowed to fail today (anything else failing is a regression)', async () => {
    for (const c of cases) {
      const o = await suite.runCase(c, {} as never);
      expect(o.pass, `${c.id}: ${o.error ?? ''}`).not.toBeNull();
      if (!o.pass) expect(c.tags ?? [], `${c.id}: ${o.failures.join('; ')}`).toContain('known-gap');
    }
  });
  it('every verified/interpreted gold row asserts found_in, and interpreted rows assert source_evidence_contains', () => {
    for (const c of cases) {
      if (c.kind !== 'verify') continue;
      for (const [id, e] of Object.entries(c.expect.rows ?? {})) {
        if (e.bucket === 'verified' || e.bucket === 'interpreted') {
          expect(e.found_in && e.found_in.length > 0, `${c.id}/${id} missing found_in`).toBe(true);
        }
        if (e.bucket === 'interpreted') {
          expect(Boolean(e.source_evidence_contains), `${c.id}/${id} missing source_evidence_contains`).toBe(true);
        }
      }
    }
  });
  it('is deterministic and free', async () => {
    const c = cases[0];
    const a = await suite.runCase(c, {} as never), b = await suite.runCase(c, {} as never);
    expect(a).toEqual(b);
    expect(a.cost_usd).toBe(0);
  });
});
