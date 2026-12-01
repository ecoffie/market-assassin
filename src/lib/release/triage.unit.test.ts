import { describe, expect, it } from 'vitest';
import { classifyOpenPr, filesAlreadyOnMain, issueRefs, mergeableFromDetail, orderTriage, type TriageInput } from './triage';

const NOW = Date.parse('2026-12-01T00:00:00Z');
const day = (n: number) => new Date(NOW - n * 86_400_000).toISOString();
const pr = (over: Partial<TriageInput> = {}): TriageInput => ({
  number: 1, title: 't', draft: false, headDate: day(1), updatedAt: day(1), mergeable: true, files: ['src/lib/a.ts'], identicalOnMain: false, referencedIssues: [], ...over,
});

describe('open PR triage', () => {
  it('classifies conflict, a head unchanged for 30 days, a closed issue, a draft, and a recent customer path', () => {
    expect(classifyOpenPr(pr({ mergeable: false }), NOW).classes).toContain('conflicting');
    expect(classifyOpenPr(pr({ headDate: day(31) }), NOW).classes).toContain('stale');
    expect(classifyOpenPr(pr({ headDate: day(29) }), NOW).classes).not.toContain('stale');
    expect(classifyOpenPr(pr({ identicalOnMain: true }), NOW).classes).toContain('superseded');
    expect(classifyOpenPr(pr({ referencedIssues: [{ number: 4, state: 'closed' }] }), NOW).classes).toContain('superseded');
    expect(classifyOpenPr(pr({ draft: true }), NOW).classes).toContain('draft');
    const customer = classifyOpenPr(pr({ files: ['src/app/pricing/page.tsx'], updatedAt: day(3) }), NOW);
    expect(customer.classes).toContain('customer');
    expect(classifyOpenPr(pr({ files: ['src/app/admin/orbital/page.tsx'], updatedAt: day(1) }), NOW).classes).not.toContain('customer');
    expect(classifyOpenPr(pr({ files: ['src/components/app/Toast.tsx'], updatedAt: day(20) }), NOW).classes).not.toContain('customer');
  });

  it('a list payload with no mergeable field is not a conflict, and content identity is not a three-dot diff', () => {
    expect(mergeableFromDetail({})).toBeNull();
    expect(mergeableFromDetail(undefined)).toBeNull();
    expect(mergeableFromDetail({ mergeable: null })).toBeNull();
    expect(mergeableFromDetail({ mergeable: false })).toBe(false);
    expect(classifyOpenPr(pr({ mergeable: mergeableFromDetail({}) }), NOW).classes).not.toContain('conflicting');
    expect(filesAlreadyOnMain([{ status: 'modified', headSha: 'blob', mainSha: 'blob' }])).toBe(true);
    expect(filesAlreadyOnMain([{ status: 'modified', headSha: 'blob', mainSha: 'other' }])).toBe(false);
    expect(filesAlreadyOnMain([{ status: 'removed', headSha: 'blob', mainSha: null }])).toBe(true);
    expect(filesAlreadyOnMain([{ status: 'removed', headSha: 'blob', mainSha: 'still' }])).toBe(false);
    expect(filesAlreadyOnMain([{ status: 'removed', headSha: 'blob', mainSha: 'unknown' }])).toBe(false);
    expect(filesAlreadyOnMain([{ status: 'modified', headSha: 'blob', mainSha: 'unknown' }])).toBe(false);
    expect(filesAlreadyOnMain([{ status: 'renamed', headSha: 'blob', mainSha: 'blob', previousSha: null }])).toBe(true);
    expect(filesAlreadyOnMain([{ status: 'renamed', headSha: 'blob', mainSha: 'blob', previousSha: 'old' }])).toBe(false);
    expect(filesAlreadyOnMain([{ status: 'renamed', headSha: 'blob', mainSha: 'blob', previousSha: 'unknown' }])).toBe(false);
  });

  it('puts customer-facing rows first and reads Fixes/Closes/Resolves issue numbers', () => {
    const rows = orderTriage([
      { number: 2, title: 'lib', classes: ['stale'] },
      { number: 9, title: 'page', classes: ['customer'] },
    ]);
    expect(rows.map((r) => r.number)).toEqual([9, 2]);
    expect(issueRefs('Fixes #12 and closes #3. See #99.')).toEqual([12, 3]);
  });
});
