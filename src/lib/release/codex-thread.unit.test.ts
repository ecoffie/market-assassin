/**
 * readCodexThread feeds the merge gate every review, conversation comment and inline comment. The Reviewer A/B
 * verdicts are conversation comments from ecoffie (User) and cursor[bot] (Bot), so the thread must carry their
 * account type, the head they name only in text (commitId null), and an edit marker that stops an edited PASS counting.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { readCodexThread } from './codex-thread';
import { crossFamilyApproval } from './merge-gate';

const HEAD = 'c'.repeat(40);

function respond(routes: Record<string, unknown>) {
  vi.stubGlobal('fetch', vi.fn(async (url: string) => {
    const path = String(url).replace('https://api.github.com/', '').split('?')[0]!;
    if (!(path in routes)) throw new Error(`unexpected fetch ${url}`);
    return { ok: true, status: 200, json: async () => routes[path] };
  }));
}

afterEach(() => vi.unstubAllGlobals());

describe('readCodexThread with Reviewer A/B comments', () => {
  const comments = [
    { id: 1, user: { login: 'ecoffie', type: 'User' }, body: `## Reviewer A (Max, Grok) — PASS @${HEAD}`, created_at: '2024-12-01T01:00:00Z', updated_at: '2024-12-01T01:00:00Z' },
    { id: 2, user: { login: 'cursor[bot]', type: 'Bot' }, body: `Reviewer B (gemini-4-neon) review at ${HEAD}: PASS`, created_at: '2024-12-01T01:05:00Z', updated_at: '2024-12-01T01:05:00Z' },
  ];
  const routes = (over: Record<string, unknown> = {}) => ({
    'repos/o/r/pulls/9/reviews': [],
    'repos/o/r/issues/9/comments': comments,
    'repos/o/r/pulls/9/comments': [],
    ...over,
  });

  it('keeps the account type and an unedited marker, so two families on the head pass', async () => {
    respond(routes());
    const thread = await readCodexThread(null, 'o/r', 9);
    expect(thread.map((r) => [r.login, r.userType, r.commitId, r.lastEditedAt])).toEqual([
      ['ecoffie', 'User', null, null],
      ['cursor[bot]', 'Bot', null, null],
    ]);
    expect(crossFamilyApproval(thread, HEAD)).toMatchObject({ ok: true, families: ['gemini', 'grok'] });
  });

  it('a comment whose updated_at moved is an edit, and an edited PASS does not count', async () => {
    respond(routes({ 'repos/o/r/issues/9/comments': [comments[0], { ...comments[1], updated_at: '2024-12-01T05:00:00Z' }] }));
    const thread = await readCodexThread(null, 'o/r', 9);
    expect(thread[1]!.lastEditedAt).toBe('2024-12-01T05:00:00Z');
    const result = crossFamilyApproval(thread, HEAD);
    expect(result.ok).toBe(false);
    expect(result.families).toEqual(['grok']);
  });

  it('a submitted review body is read too, with its commit (edit history read through GraphQL)', async () => {
    const conn = (nodes: unknown[]) => ({ pageInfo: { hasNextPage: false, endCursor: null }, nodes });
    respond(routes({
      graphql: { data: { repository: { pullRequest: { reviews: conn([{ databaseId: 5, lastEditedAt: null, editor: null }]), comments: conn([{ databaseId: 1, lastEditedAt: null, editor: null }]), reviewThreads: conn([]) } } } },
      'repos/o/r/pulls/9/reviews': [{ id: 5, user: { login: 'cursor[bot]', type: 'Bot' }, state: 'COMMENTED', commit_id: HEAD, submitted_at: '2024-12-01T02:00:00Z', body: `## Reviewer B (Gemini 4 Neon) — PASS @${HEAD}` }],
      'repos/o/r/issues/9/comments': [comments[0]],
    }));
    const thread = await readCodexThread('token', 'o/r', 9);
    expect(thread.find((r) => r.commitId === HEAD)?.login).toBe('cursor[bot]');
    expect(crossFamilyApproval(thread, HEAD).ok).toBe(true);
  });
});
