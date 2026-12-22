import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { OVERLAP_MARKER, findOverlaps, openedBefore, renderOverlapComment, type PrFiles } from './pr-overlap';
import { checkOverlap, type OverlapDeps, type PrSummary } from '../../../scripts/release/pr-overlap';

// The real pair this check exists for: #3609 (opened 10:30:24Z) and #3611 (opened 10:38:51Z, 2026-12-22) both changed
// src/lib/release/merge-gate.ts and its unit test.
const pr3609: PrFiles = { number: 3609, createdAt: '2026-12-22T10:30:24Z', draft: true, title: 'fix(release): linear-time FAIL-blocking reviewer header readers [HIGH]', files: ['src/lib/release/merge-gate.ts', 'src/lib/release/merge-gate.unit.test.ts'] };
const pr3611: PrFiles = { number: 3611, createdAt: '2026-12-22T10:38:51Z', draft: false, title: 'merge-gate readers', files: ['src/lib/release/merge-gate.ts', 'src/lib/release/merge-gate.unit.test.ts', 'docs/agents/release-trains.md'] };
const other: PrFiles = { number: 3600, createdAt: '2026-12-22T09:00:00Z', draft: false, title: 'maps', files: ['src/lib/maps/layout-move.ts'] };

// The check never reads the clock; it compares creation times. Freeze it anyway so the fixture dates stay fixed.
beforeAll(() => { vi.useFakeTimers(); vi.setSystemTime(new Date('2026-12-22T12:00:00Z')); });
afterAll(() => { vi.useRealTimers(); });

describe('findOverlaps', () => {
  it('blocks the second of #3609 / #3611, naming the first and the shared files', () => {
    expect(findOverlaps(pr3611, [pr3609, pr3611, other])).toEqual([
      { number: 3609, title: pr3609.title, draft: true, shared: ['src/lib/release/merge-gate.ts', 'src/lib/release/merge-gate.unit.test.ts'] },
    ]);
  });

  it('never blocks the first PR because of a later one, and ignores PRs on other files', () => {
    expect(findOverlaps(pr3609, [pr3609, pr3611, other])).toEqual([]);
    expect(findOverlaps({ ...pr3611, files: ['README.md'] }, [pr3609, other])).toEqual([]);
  });

  it('counts a draft as an open PR, and breaks a same-second tie by PR number', () => {
    const tie = { ...pr3611, createdAt: pr3609.createdAt };
    expect(findOverlaps(tie, [pr3609]).map((o) => o.number)).toEqual([3609]);
    expect(findOverlaps({ ...pr3609, createdAt: pr3609.createdAt }, [tie])).toEqual([]);
    expect(openedBefore(pr3609, pr3611)).toBe(true);
    expect(() => openedBefore({ number: 1, createdAt: 'nope' }, pr3611)).toThrow(/createdAt/);
  });

  it('lists every earlier overlapping PR, oldest first', () => {
    const early: PrFiles = { ...other, number: 3500, createdAt: '2026-12-21T00:00:00Z', files: ['src/lib/release/merge-gate.ts'] };
    expect(findOverlaps(pr3611, [pr3609, early]).map((o) => o.number)).toEqual([3500, 3609]);
  });
});

describe('renderOverlapComment', () => {
  it('names the earlier PR number and the shared files, and says when this PR was put back to draft', () => {
    const body = renderOverlapComment(3611, findOverlaps(pr3611, [pr3609]), true);
    expect(body.startsWith(OVERLAP_MARKER)).toBe(true);
    expect(body).toMatch(/blocked/);
    expect(body).toMatch(/#3609 \(draft\): `src\/lib\/release\/merge-gate\.ts`/);
    expect(body).toMatch(/converted back to a draft/);
    expect(renderOverlapComment(3611, [], false)).toMatch(/clear/);
  });

  it('caps the path list', () => {
    const shared = Array.from({ length: 13 }, (_, i) => `f${i}.ts`);
    expect(renderOverlapComment(2, [{ number: 1, title: 't', draft: false, shared }], false)).toMatch(/and 3 more/);
  });
});

function fakeDeps(prs: PrFiles[], opts: { comment?: { id: number } } = {}) {
  const calls = { posted: [] as string[], edited: [] as Array<[number, string]>, converted: [] as string[], filesRead: [] as number[] };
  const sum = (p: PrFiles): PrSummary => ({ number: p.number, createdAt: p.createdAt, draft: p.draft, title: p.title, nodeId: `PR_${p.number}`, open: true });
  const deps: OverlapDeps = {
    pr: async (n) => sum(prs.find((p) => p.number === n)!),
    files: async (n) => { calls.filesRead.push(n); return prs.find((p) => p.number === n)!.files; },
    openPrs: async () => prs.map(sum),
    findComment: async () => opts.comment ?? null,
    postComment: async (_n, b) => { calls.posted.push(b); },
    editComment: async (id, b) => { calls.edited.push([id, b]); },
    convertToDraft: async (id) => { calls.converted.push(id); },
  };
  return { deps, calls };
}

describe('checkOverlap', () => {
  it('fails the second PR: comments with the first PR number and converts a ready PR back to draft', async () => {
    const { deps, calls } = fakeDeps([pr3609, pr3611, other]);
    const r = await checkOverlap(3611, deps);
    expect(r.overlaps.map((o) => o.number)).toEqual([3609]);
    expect(r.convertedToDraft).toBe(true);
    expect(calls.converted).toEqual(['PR_3611']);
    expect(calls.posted).toHaveLength(1);
    expect(calls.posted[0]).toMatch(/#3609/);
    // PRs opened after this one are never read.
    expect(calls.filesRead).not.toContain(9999);
  });

  it('leaves the first PR alone and posts nothing on a clean PR', async () => {
    const { deps, calls } = fakeDeps([pr3609, pr3611, other]);
    const r = await checkOverlap(3609, deps);
    expect(r.overlaps).toEqual([]);
    expect(calls.converted).toEqual([]);
    expect(calls.posted).toEqual([]);
    expect(calls.filesRead).not.toContain(3611);
  });

  it('does not convert a PR that is already a draft, but still fails it', async () => {
    const { deps, calls } = fakeDeps([pr3609, { ...pr3611, draft: true }]);
    const r = await checkOverlap(3611, deps);
    expect(r.overlaps).toHaveLength(1);
    expect(r.convertedToDraft).toBe(false);
    expect(calls.converted).toEqual([]);
  });

  it('edits its one comment in place, and says so when the overlap clears', async () => {
    const { deps, calls } = fakeDeps([pr3611], { comment: { id: 77 } });
    await checkOverlap(3611, deps);
    expect(calls.posted).toEqual([]);
    expect(calls.edited).toHaveLength(1);
    expect(calls.edited[0]![0]).toBe(77);
    expect(calls.edited[0]![1]).toMatch(/clear/);
  });

  it('fails closed when a file list cannot be read', async () => {
    const { deps } = fakeDeps([pr3609, pr3611]);
    deps.files = async (n) => { if (n === 3609) throw new Error('HTTP 502'); return pr3611.files; };
    await expect(checkOverlap(3611, deps)).rejects.toThrow(/502/);
  });
});

describe('pr-overlap workflow', () => {
  const wf = readFileSync(join(__dirname, '../../../.github/workflows/pr-overlap.yml'), 'utf8');
  it('runs when a PR is opened, reopened, pushed to or marked ready, and can comment and convert to draft', () => {
    expect(wf).toMatch(/^ {2}pull_request:\n {4}types: \[opened, reopened, synchronize, ready_for_review\]/m);
    expect(wf).not.toMatch(/pull_request_target/);
    expect(wf).toMatch(/pull-requests: write/);
    expect(wf).toMatch(/scripts\/release\/pr-overlap\.ts/);
  });
});
