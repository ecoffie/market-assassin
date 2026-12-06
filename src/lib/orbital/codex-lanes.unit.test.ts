/**
 * Codex lanes: assigned is not working, unread is unknown, a finished review is evidence,
 * a usage-limit reply is a blocker, and a Codex Cloud issue stays on lane A.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { buildState, type Gathered } from './state';
import { CODEX_GATHER_CAPS } from './sources';
import {
  CODEX_BOT, commitListQuery, deriveCodexLanes, detailPullNumbers, isCloudIssue, linksFromTimeline, newestCommentQuery, nextPageIsLast, pageIsComplete, reviewCommentListQuery, reviewListQuery,
  type CodexComment, type CodexLane, type CodexPull, type CodexSnapshot,
} from './codex-lanes';

const NOW = '2026-12-02T02:00:00.000Z';
const RECENT = '2026-12-02T01:50:00.000Z';
const OLD = '2026-12-01T22:00:00.000Z';
const SHA = '67e18225e1b16d3dda1637ebcb570e5ede259f0e';

const comment = (over: Partial<CodexComment> & Pick<CodexComment, 'id' | 'at' | 'body'>): CodexComment => ({
  userLogin: 'ecoffie', userType: 'User', htmlUrl: `https://github.com/ecoffie/market-assassin/issues/comments/${over.id}`, eyes: 0, ...over,
});
const botComment = (id: number, at: string, body: string): CodexComment => comment({ id, at, body, userLogin: CODEX_BOT, userType: 'Bot' });
const pull = (over: Partial<CodexPull> & Pick<CodexPull, 'number'>): CodexPull => ({
  title: `PR ${over.number}`, body: '', htmlUrl: `https://github.com/ecoffie/market-assassin/pull/${over.number}`,
  headRef: 'cursor/other', headSha: SHA, createdAt: OLD, updatedAt: OLD, closedAt: null, merged: false,
  authorLogin: 'ecoffie', authorType: 'User', state: 'open', verify: 'missing', verifyRun: null, ...over,
});

function snap(over: Partial<CodexSnapshot> = {}): CodexSnapshot {
  return { now: NOW, issues: [], prs: [], comments: {}, reactions: [], reviews: {}, reviewComments: {}, commits: {}, links: {}, localIssues: null, ...over };
}
const lane = (s: CodexSnapshot, id: CodexLane['id']) => deriveCodexLanes(s).lanes.find((l) => l.id === id)!;
const marker = (status: string, sha = SHA) => `<!-- codex-review-state:v1 {"code_review":{"commit_sha":"${sha}","has_any_findings":false,"has_unresolved_findings":false,"status":"${status}"},"security_review":{"commit_sha":null,"has_any_findings":null,"has_unresolved_findings":null,"status":null}} -->`;

describe('lane A is a Codex Cloud issue, not a review and not local Codex', () => {
  it('a [Codex Cloud] title or a codex-cloud label is assigned, with no activity event and not working', () => {
    expect(isCloudIssue({ title: '[Codex Cloud] wire the lanes', labels: [] })).toBe(true);
    expect(isCloudIssue({ title: 'unrelated', labels: ['Codex-Cloud'] })).toBe(true);
    expect(isCloudIssue({ title: 'Codex Cloud without brackets', labels: [] })).toBe(false);
    for (const issue of [
      { number: 10, title: '[Codex Cloud] wire the lanes', labels: [] as string[] },
      { number: 11, title: 'follow-up', labels: ['codex-cloud'] },
    ]) {
      const cloud = lane(snap({
        issues: [{ ...issue, state: 'open', htmlUrl: `https://github.com/ecoffie/market-assassin/issues/${issue.number}`, createdAt: OLD, body: '' }],
        comments: { [issue.number]: [] }, links: { [issue.number]: [] },
      }), 'cloud');
      expect(cloud.state).toBe('assigned');
      expect(cloud.activity).toBeNull();
      expect(cloud.assignments.map((a) => a.number)).toEqual([issue.number]);
      expect(lane(snap({
        issues: [{ ...issue, state: 'open', htmlUrl: null, createdAt: OLD, body: '' }],
        comments: { [issue.number]: [] }, links: { [issue.number]: [] },
      }), 'review').state).toBe('unknown');
    }
  });

  it('a connector comment, a linked branch, or a pull request that names the issue is activity, and the pull request is not a second assignment', () => {
    const issue = { number: 10, title: '[Codex Cloud] wire the lanes', labels: [], state: 'open' as const, htmlUrl: 'https://github.com/ecoffie/market-assassin/issues/10', createdAt: OLD, body: '' };
    const commented = lane(snap({ issues: [issue], comments: { 10: [botComment(5, RECENT, 'Started on the branch.')] }, links: { 10: [] } }), 'cloud');
    expect(commented.state).toBe('working');
    expect(commented.activity).toMatchObject({ at: RECENT, source: 'issue_comment 5 by chatgpt-codex-connector[bot]' });

    const linked = lane(snap({ issues: [issue], comments: { 10: [] }, links: { 10: [{ kind: 'branch', at: RECENT, ref: 'codex/lanes', url: null, source: 'timeline:connected' }] } }), 'cloud');
    expect(linked.state).toBe('working');
    expect(linked.activity).toMatchObject({ source: 'timeline:connected branch codex/lanes' });

    const referenced = lane(snap({
      issues: [issue], comments: { 10: [], 4: [] }, links: { 10: [] }, commits: { 4: [] },
      prs: [pull({ number: 4, title: 'lanes', body: 'Fixes #10', headRef: 'codex/lanes', createdAt: RECENT, htmlUrl: 'https://github.com/ecoffie/market-assassin/pull/4' })],
    }), 'cloud');
    expect(referenced.state).toBe('working');
    expect(referenced.assignments.map((a) => a.kind + a.number)).toEqual(['issue10']);
    expect(referenced.activity).toMatchObject({ source: expect.stringContaining('pull_request #4') });
  });

  it('a merged pull request with green verify is completion evidence and is not working', () => {
    const cloud = lane(snap({
      issues: [{ number: 10, title: '[Codex Cloud] wire the lanes', labels: [], state: 'closed', htmlUrl: 'https://github.com/ecoffie/market-assassin/issues/10', createdAt: OLD, body: '' }],
      comments: { 10: [], 4: [] }, links: { 10: [] }, commits: { 4: [] }, reviewComments: { 4: [] },
      prs: [pull({ number: 4, body: 'Fixes #10', state: 'closed', merged: true, closedAt: OLD, verify: 'success', verifyRun: { id: 99, htmlUrl: 'https://github.com/ecoffie/market-assassin/runs/99', at: OLD }, headSha: SHA })],
    }), 'cloud');
    expect(cloud.state).toBe('inactive');
    expect(cloud.reason).toMatch(/No active assignment/);
    expect(cloud.evidence).toEqual(expect.arrayContaining([
      expect.objectContaining({ kind: 'pr', ref: '#4 merged' }),
      expect.objectContaining({ kind: 'check', ref: 'verify 99' }),
      expect.objectContaining({ kind: 'commit', ref: SHA }),
    ]));
  });

  it('an open Codex Cloud issue stays assigned after a related pull request merges green', () => {
    const cloud = lane(snap({
      issues: [{ number: 10, title: '[Codex Cloud] wire the lanes', labels: [], state: 'open', htmlUrl: 'https://github.com/ecoffie/market-assassin/issues/10', createdAt: OLD, body: '' }],
      comments: { 10: [], 4: [] }, links: { 10: [] }, commits: { 4: [] }, reviewComments: { 4: [] },
      prs: [pull({ number: 4, body: 'Fixes #10', state: 'closed', merged: true, closedAt: OLD, verify: 'success', verifyRun: { id: 99, htmlUrl: 'https://github.com/ecoffie/market-assassin/runs/99', at: OLD }, headSha: SHA })],
    }), 'cloud');
    expect(cloud.state).toBe('assigned');
    expect(cloud.assignments.map((a) => a.number)).toEqual([10]);
    expect(cloud.reason).not.toMatch(/No active assignment/);
    expect(cloud.evidence).toEqual(expect.arrayContaining([
      expect.objectContaining({ kind: 'check', ref: 'verify 99' }),
      expect.objectContaining({ kind: 'commit', ref: SHA }),
    ]));
  });

  it('a commit and a connector comment on a closed unmerged pull request do not make the open Cloud issue working', () => {
    const cloud = lane(snap({
      issues: [{ number: 10, title: '[Codex Cloud] lanes', labels: [], state: 'open', htmlUrl: null, createdAt: OLD, body: '' }],
      prs: [pull({ number: 4, body: 'Fixes #10', state: 'closed', closedAt: '2026-12-02T01:55:00.000Z', verify: 'failure', headRef: 'codex/old' })],
      comments: { 10: [], 4: [botComment(41, RECENT, 'pushed the fix')] },
      links: { 10: [] },
      commits: { 4: [{ sha: 'abc123', at: RECENT, message: 'work', authorLogin: CODEX_BOT, htmlUrl: null }] },
      reviewComments: { 4: [] },
    }), 'cloud');
    expect(cloud.assignments.map((a) => a.number)).toEqual([10]);
    expect(cloud.state).toBe('assigned');
    expect(cloud.state).not.toBe('working');
    expect(JSON.stringify(cloud.activity)).not.toContain('abc123');
    expect(JSON.stringify(cloud.activity)).not.toContain('comment 41');
  });

  it('a truncated inline review list does not leave a Cloud assignment looking clear of blockers', () => {
    const cloud = lane(snap({
      issues: [{ number: 10, title: '[Codex Cloud] lanes', labels: [], state: 'open', htmlUrl: null, createdAt: OLD, body: '' }],
      prs: [pull({ number: 5, body: 'Fixes #10', state: 'open', headRef: 'codex/next', createdAt: OLD })],
      comments: { 10: [], 5: [] },
      links: { 10: [] },
      commits: { 5: [{ sha: 'abc123', at: RECENT, message: 'work', authorLogin: CODEX_BOT, htmlUrl: null }] },
      reviewComments: { 5: [] },
      incomplete: { comments: [], commits: [], reviewComments: [5] },
    }), 'cloud');
    expect(cloud.assignments.map((a) => a.number)).toEqual([10]);
    expect(cloud.blockers).toMatchObject({ unknown: true });
    expect(cloud.state).not.toBe('blocked');
  });

  it('a review completion comment does not make the Cloud lane working', () => {
    const cloud = lane(snap({
      prs: [pull({ number: 1, headRef: 'codex/open', state: 'open', createdAt: OLD })],
      comments: { 1: [botComment(9, RECENT, `${marker('completed')}\nReview summary`)] },
      commits: { 1: [] },
      reviewComments: { 1: [] },
    }), 'cloud');
    expect(cloud.state).toBe('assigned');
    expect(cloud.state).not.toBe('working');
    expect(cloud.activity == null || (typeof cloud.activity === 'object' && !('source' in cloud.activity && String(cloud.activity.source).includes('comment 9')))).toBe(true);
  });

  it('an open codex pull request stays current when the Cloud issue it names is closed', () => {
    const base = {
      issues: [{ number: 10, title: '[Codex Cloud] old', labels: [] as string[], state: 'closed' as const, htmlUrl: 'https://github.com/ecoffie/market-assassin/issues/10', createdAt: OLD, body: '' }],
      comments: { 10: [], 4: [] },
      links: { 10: [] },
      reviewComments: { 4: [] },
    };
    const assigned = lane(snap({ ...base, prs: [pull({ number: 4, body: 'Fixes #10', headRef: 'codex/lanes', state: 'open', createdAt: OLD })], commits: { 4: [] } }), 'cloud');
    expect(assigned.assignments.map((a) => a.number)).toEqual([4]);
    expect(assigned.state).toBe('assigned');
    const working = lane(snap({
      ...base,
      prs: [pull({ number: 4, body: 'Fixes #10', headRef: 'codex/lanes', state: 'open', createdAt: OLD })],
      commits: { 4: [{ sha: 'abc123', at: RECENT, message: 'still going', authorLogin: CODEX_BOT, htmlUrl: null }] },
    }), 'cloud');
    expect(working.assignments.map((a) => a.number)).toEqual([4]);
    expect(working.state).toBe('working');
  });

  it('a failed verify on a closed pull request does not block the open Cloud issue a successor is working on', () => {
    const cloud = lane(snap({
      issues: [{ number: 10, title: '[Codex Cloud] lanes', labels: [], state: 'open', htmlUrl: null, createdAt: OLD, body: '' }],
      prs: [
        pull({ number: 4, body: 'Fixes #10', state: 'closed', closedAt: OLD, verify: 'failure', headRef: 'codex/old' }),
        pull({ number: 5, body: 'Fixes #10', state: 'open', headRef: 'codex/next', createdAt: OLD }),
      ],
      comments: { 10: [], 4: [], 5: [] },
      links: { 10: [] },
      commits: { 4: [], 5: [{ sha: 'abc123', at: RECENT, message: 'replacement', authorLogin: CODEX_BOT, htmlUrl: null }] },
      reviewComments: { 4: [], 5: [] },
    }), 'cloud');
    expect(cloud.assignments.map((a) => a.number)).toEqual([10]);
    expect(cloud.state).toBe('working');
    expect(cloud.state).not.toBe('blocked');
    expect(cloud.blockers).toEqual([]);
  });

  it('a usage-limit reply and a P0 on a closed pull request do not block the open Cloud issue', () => {
    const cloud = lane(snap({
      issues: [{ number: 10, title: '[Codex Cloud] lanes', labels: [], state: 'open', htmlUrl: null, createdAt: OLD, body: '' }],
      prs: [
        pull({ number: 4, body: 'Fixes #10', state: 'closed', closedAt: OLD, headRef: 'codex/old' }),
        pull({ number: 5, body: 'Fixes #10', state: 'open', headRef: 'codex/next', createdAt: OLD }),
      ],
      comments: { 10: [], 4: [botComment(41, RECENT, "You've hit your usage limit.")], 5: [] },
      links: { 10: [] },
      commits: { 4: [], 5: [{ sha: 'abc123', at: RECENT, message: 'replacement', authorLogin: CODEX_BOT, htmlUrl: null }] },
      reviewComments: {
        4: [{ id: 44, reviewId: null, at: RECENT, userLogin: CODEX_BOT, userType: 'Bot', body: 'P0: old gate', commitSha: SHA, htmlUrl: null, resolved: null }],
        5: [],
      },
    }), 'cloud');
    expect(cloud.assignments.map((a) => a.number)).toEqual([10]);
    expect(cloud.state).toBe('working');
    expect(cloud.blockers).toEqual([]);
  });

  it('a truncated read on one pull request does not hide the other pull request on the same Cloud issue', () => {
    const cloud = lane(snap({
      issues: [{ number: 10, title: '[Codex Cloud] lanes', labels: [], state: 'open', htmlUrl: null, createdAt: OLD, body: '' }],
      prs: [
        pull({ number: 4, body: 'Fixes #10', state: 'closed', closedAt: OLD, headRef: 'codex/old' }),
        pull({ number: 5, body: 'Fixes #10', state: 'open', headRef: 'codex/next', createdAt: OLD }),
      ],
      comments: { 10: [], 4: [], 5: [] },
      links: { 10: [] },
      commits: {
        4: [{ sha: 'oldsha', at: RECENT, message: 'cut off', authorLogin: CODEX_BOT, htmlUrl: null }],
        5: [{ sha: 'abc123', at: RECENT, message: 'still going', authorLogin: CODEX_BOT, htmlUrl: null }],
      },
      reviewComments: { 4: [], 5: [] },
      incomplete: { comments: [], commits: [4] },
    }), 'cloud');
    expect(cloud.assignments.map((a) => a.number)).toEqual([10]);
    expect(cloud.state).toBe('working');
    expect(cloud.activity).toMatchObject({ source: expect.stringContaining('commit abc123 on #5') });
    expect(JSON.stringify(cloud.activity)).not.toContain('oldsha');
    const issueCutOff = lane(snap({
      issues: [{ number: 10, title: '[Codex Cloud] lanes', labels: [], state: 'open', htmlUrl: null, createdAt: OLD, body: '' }],
      prs: [pull({ number: 5, body: 'Fixes #10', state: 'open', headRef: 'codex/next', createdAt: OLD })],
      comments: { 5: [] },
      links: {},
      commits: { 5: [{ sha: 'abc123', at: RECENT, message: 'still going', authorLogin: CODEX_BOT, htmlUrl: null }] },
      reviewComments: { 5: [] },
      incomplete: { comments: [10], commits: [] },
    }), 'cloud');
    expect(issueCutOff.assignments.map((a) => a.number)).toEqual([10]);
    expect(issueCutOff.state).toBe('working');
    const noneLeft = lane(snap({
      issues: [{ number: 10, title: '[Codex Cloud] lanes', labels: [], state: 'open', htmlUrl: null, createdAt: OLD, body: '' }],
      prs: [
        pull({ number: 4, body: 'Fixes #10', state: 'closed', closedAt: OLD, headRef: 'codex/old' }),
        pull({ number: 5, body: 'Fixes #10', state: 'open', headRef: 'codex/next', createdAt: OLD }),
      ],
      comments: {},
      links: {},
      commits: {},
      reviewComments: {},
      incomplete: { comments: [10], commits: [4, 5] },
    }), 'cloud');
    expect(noneLeft.assignments).toEqual([]);
    expect(noneLeft.state).toBe('unknown');
    expect(noneLeft.state).not.toBe('assigned');
    expect(noneLeft.state).not.toBe('working');
  });

  it('a closed predecessor and an open successor carry every blocker, and only the open pull request blocks', () => {
    const inline = (id: number, body: string) => ({ id, reviewId: null, at: RECENT, userLogin: CODEX_BOT, userType: 'Bot', body, commitSha: SHA, htmlUrl: null, resolved: null as boolean | null });
    const cloud = lane(snap({
      issues: [{ number: 10, title: '[Codex Cloud] lanes', labels: [], state: 'open', htmlUrl: null, createdAt: OLD, body: '' }],
      prs: [
        pull({ number: 4, body: 'Fixes #10', state: 'closed', closedAt: OLD, verify: 'failure', headRef: 'codex/old' }),
        pull({ number: 5, body: 'Fixes #10', state: 'open', verify: 'failure', headRef: 'codex/next', createdAt: OLD }),
      ],
      comments: {
        10: [],
        4: [botComment(41, RECENT, "You've hit your usage limit."), botComment(42, RECENT, 'create a Codex account and connect'), botComment(43, RECENT, 'P0: old gate')],
        5: [botComment(51, RECENT, "You've hit your usage limit."), botComment(52, RECENT, 'create a Codex account and connect'), botComment(53, RECENT, 'P1: current gate')],
      },
      links: { 10: [] },
      commits: { 4: [], 5: [{ sha: 'abc123', at: RECENT, message: 'replacement', authorLogin: CODEX_BOT, htmlUrl: null }] },
      reviewComments: { 4: [inline(44, 'P1: old inline')], 5: [inline(54, 'P0: current inline')] },
    }), 'cloud');
    expect(cloud.assignments.map((a) => a.number)).toEqual([10]);
    expect(cloud.state).toBe('blocked');
    expect(cloud.blockers).toEqual([
      'verify failed on #5',
      'usage limit reply on comment 51',
      'Codex connector is not connected (comment 52)',
      'P1 on review comment 53 (resolution not read)',
      'P0 on review comment 54 (resolution not read)',
    ]);
  });

  it('a fresh commit on one Cloud pull request stays working when another Cloud pull request merged later', () => {
    const cloud = lane(snap({
      prs: [
        pull({ number: 1, headRef: 'codex/open', state: 'open', createdAt: OLD, updatedAt: RECENT }),
        pull({ number: 2, headRef: 'codex/done', state: 'closed', merged: true, closedAt: '2026-12-02T01:55:00.000Z', createdAt: OLD, verify: 'success', verifyRun: { id: 50, htmlUrl: 'https://github.com/ecoffie/market-assassin/runs/50', at: '2026-12-02T01:55:00.000Z' }, headSha: SHA }),
      ],
      comments: { 1: [], 2: [] },
      commits: { 1: [{ sha: 'abc123', at: RECENT, message: 'work', authorLogin: CODEX_BOT, htmlUrl: null }], 2: [] },
      reviewComments: { 1: [], 2: [] },
    }), 'cloud');
    expect(cloud.state).toBe('working');
    expect(cloud.activity).toMatchObject({ source: expect.stringContaining('commit abc123 on #1') });
    expect(cloud.assignments.map((a) => a.number)).toEqual([1]);
    expect(cloud.evidence).toEqual(expect.arrayContaining([expect.objectContaining({ kind: 'check', ref: 'verify 50' })]));
  });

  it('a merged pull request whose verify was not read is not completion evidence', () => {
    const cloud = lane(snap({
      issues: [{ number: 10, title: '[Codex Cloud] wire the lanes', labels: [], state: 'open', htmlUrl: null, createdAt: OLD, body: '' }],
      comments: { 10: [], 4: [] }, links: { 10: [] }, commits: { 4: [] },
      prs: [pull({ number: 4, body: 'Fixes #10', state: 'closed', merged: true, closedAt: OLD, createdAt: OLD, verify: 'unread' })],
    }), 'cloud');
    expect(cloud.state).not.toBe('working');
    expect(cloud.evidence).toMatchObject({ unknown: true });
  });

  it('opening a codex/* pull request, with no later commit, stays assigned', () => {
    const cloud = lane(snap({
      prs: [pull({ number: 8, headRef: 'codex/task', authorLogin: CODEX_BOT, authorType: 'Bot', createdAt: RECENT })],
      comments: { 8: [] },
      commits: { 8: [{ sha: 'abc', at: RECENT, message: 'open', authorLogin: CODEX_BOT, htmlUrl: null }] },
    }), 'cloud');
    expect(cloud.state).toBe('assigned');
    expect(cloud.assignments.map((a) => a.number)).toEqual([8]);
    expect(cloud.activity).toBeNull();
  });
});

describe('lane B is an @codex review, and lane C is an explicit local assignment', () => {
  it('an @codex review with no eyes, started comment, or summary stays assigned and does not assign lane A or lane C', () => {
    const s = snap({
      prs: [pull({ number: 9, title: 'gate' })],
      comments: { 9: [comment({ id: 1, at: OLD, body: '@codex review\n\nHead: abc' })] },
    });
    expect(lane(s, 'review')).toMatchObject({ state: 'assigned', activity: null });
    expect(lane(s, 'cloud').state).toBe('unknown');
    expect(lane(s, 'local').state).toBe('unknown');
    expect(lane(s, 'review').state).not.toBe('working');
  });

  it('the connector eyes reaction after the request is working', () => {
    const review = lane(snap({
      prs: [pull({ number: 9 })],
      comments: { 9: [comment({ id: 1, at: OLD, body: '@codex review', eyes: 1 })] },
      reactions: [{ commentId: 1, at: RECENT, userLogin: CODEX_BOT, userType: 'Bot', content: 'eyes' }],
    }), 'review');
    expect(review.state).toBe('working');
    expect(review.activity).toMatchObject({ source: 'reaction eyes on comment 1' });
  });

  it('a truncated review list does not keep the review lane working from an eyes reaction', () => {
    const review = lane(snap({
      prs: [pull({ number: 9, state: 'open' })],
      comments: { 9: [comment({ id: 1, at: OLD, body: '@codex review', eyes: 1 })] },
      reactions: [{ commentId: 1, at: RECENT, userLogin: CODEX_BOT, userType: 'Bot', content: 'eyes' }],
      reviews: { 9: [] },
      incomplete: { comments: [], commits: [], reviews: [9] },
    }), 'review');
    expect(review.state).toBe('unknown');
    expect(review.state).not.toBe('working');
    expect(review.state).not.toBe('assigned');
    expect(review.evidence).toEqual([]);
    expect(reviewListQuery()).toContain('per_page=100');
    const page2 = 'https://api.github.com/repos/ecoffie/market-assassin/pulls/9/reviews?per_page=100&page=2';
    expect(nextPageIsLast(`<${page2}>; rel="next", <${page2}>; rel="last"`)).toBe(true);
    expect(nextPageIsLast(`<${page2}>; rel="next", <https://api.github.com/repos/ecoffie/market-assassin/pulls/9/reviews?per_page=100&page=5>; rel="last"`)).toBe(false);
  });

  it('a truncated inline review list does not leave the review lane looking clear of blockers', () => {
    const review = lane(snap({
      prs: [pull({ number: 9, state: 'open' })],
      comments: { 9: [comment({ id: 1, at: OLD, body: '@codex review' })] },
      reviewComments: { 9: [] },
      incomplete: { comments: [], commits: [], reviewComments: [9] },
    }), 'review');
    expect(review.assignments.map((a) => a.number)).toEqual([9]);
    expect(review.blockers).toMatchObject({ unknown: true });
    expect(review.state).not.toBe('blocked');
    expect(reviewCommentListQuery()).toBe(reviewListQuery());
    expect(reviewCommentListQuery()).toBe(commitListQuery());
  });

  it('a truncated inline list on a closed pull request does not hide a clear open review', () => {
    const review = lane(snap({
      prs: [
        pull({ number: 8, state: 'closed', closedAt: OLD }),
        pull({ number: 9, state: 'open' }),
      ],
      comments: {
        8: [comment({ id: 1, at: OLD, body: '@codex review' })],
        9: [comment({ id: 2, at: OLD, body: '@codex review' })],
      },
      reviewComments: { 8: [], 9: [] },
      incomplete: { comments: [], commits: [], reviewComments: [8] },
    }), 'review');
    expect(review.assignments.map((a) => a.number)).toEqual([9]);
    expect(review.blockers).toEqual([]);
    expect(review.state).not.toBe('unknown');
  });

  it('a completed review event yields the review id and the commit SHA, and is not working', () => {
    const review = lane(snap({
      prs: [pull({ number: 9 })],
      comments: { 9: [comment({ id: 1, at: OLD, body: '@codex review' })] },
      reviews: { 9: [{ id: 77, at: RECENT, userLogin: CODEX_BOT, userType: 'Bot', commitSha: SHA, body: `${marker('completed')}\nCodex Review Summary`, state: 'commented', htmlUrl: 'https://github.com/ecoffie/market-assassin/pull/9#pullrequestreview-77' }] },
    }), 'review');
    expect(review.state).toBe('assigned');
    expect(review.reason).toMatch(/Completion evidence/);
    expect(review.reason).not.toMatch(/No active assignment/);
    expect(review.evidence).toEqual(expect.arrayContaining([
      expect.objectContaining({ kind: 'review', ref: 'review 77' }),
      expect.objectContaining({ kind: 'commit', ref: SHA }),
    ]));
  });

  it('a completed security review is evidence and does not stay working', () => {
    const body = `<!-- codex-review-state:v1 {"code_review":{"commit_sha":null,"status":null},"security_review":{"commit_sha":"${SHA}","has_unresolved_findings":false,"status":"completed"}} -->`;
    const review = lane(snap({
      prs: [pull({ number: 9 })],
      comments: { 9: [comment({ id: 1, at: OLD, body: '@codex security review', eyes: 1 })] },
      reactions: [{ commentId: 1, at: RECENT, userLogin: CODEX_BOT, userType: 'Bot', content: 'eyes' }],
      reviews: { 9: [{ id: 88, at: RECENT, userLogin: CODEX_BOT, userType: 'Bot', commitSha: SHA, body, state: 'commented', htmlUrl: null }] },
    }), 'review');
    expect(review.state).not.toBe('working');
    expect(review.evidence).toEqual(expect.arrayContaining([
      expect.objectContaining({ kind: 'review', ref: 'review 88' }),
      expect.objectContaining({ kind: 'commit', ref: SHA }),
    ]));
  });

  it('a connector usage-limit reply is a blocker on the review lane and on the cloud lane', () => {
    const review = lane(snap({
      prs: [pull({ number: 9 })],
      comments: { 9: [comment({ id: 1, at: OLD, body: '@codex review' }), botComment(2, RECENT, "You've hit your usage limit. Try again later.")] },
    }), 'review');
    expect(review.state).toBe('blocked');
    expect(review.blockers).toEqual(['usage limit reply on comment 2']);

    const cloud = lane(snap({
      issues: [{ number: 10, title: '[Codex Cloud] wire the lanes', labels: [], state: 'open', htmlUrl: null, createdAt: OLD, body: '' }],
      comments: { 10: [botComment(6, RECENT, 'Codex usage limit reached for this workspace.')] },
      links: { 10: [] },
    }), 'cloud');
    expect(cloud.state).toBe('blocked');
    expect(cloud.blockers).toEqual(['usage limit reply on comment 6']);
  });

  it('an unresolved P0 on a review comment blocks; a P2 is evidence and not a blocker', () => {
    const review = lane(snap({
      prs: [pull({ number: 9 })],
      comments: { 9: [comment({ id: 1, at: OLD, body: '@codex review' })] },
      reviewComments: { 9: [
        { id: 5, reviewId: 77, at: RECENT, userLogin: CODEX_BOT, userType: 'Bot', body: 'P0: the gate can be skipped', commitSha: SHA, htmlUrl: null, resolved: null },
        { id: 6, reviewId: 77, at: RECENT, userLogin: CODEX_BOT, userType: 'Bot', body: 'P2: rename a local', commitSha: SHA, htmlUrl: null, resolved: false },
      ] },
    }), 'review');
    expect(review.state).toBe('blocked');
    expect(review.blockers).toEqual(['P0 on review comment 5 (resolution not read)']);
    expect(review.evidence).toEqual([expect.objectContaining({ ref: 'P2 comment 6' })]);
  });

  it('a merged Local Codex pull request is not a current assignment and its old usage-limit reply does not block', () => {
    const local = lane(snap({
      localIssues: [],
      prs: [pull({ number: 8, body: 'Owner: Local Codex', state: 'closed', merged: true, closedAt: OLD, createdAt: OLD, verify: 'success', verifyRun: { id: 5, htmlUrl: 'https://github.com/ecoffie/market-assassin/runs/5', at: OLD }, headSha: SHA })],
      comments: { 8: [botComment(12, OLD, "You've hit your usage limit.")] },
      commits: { 8: [] }, links: { 8: [] },
    }), 'local');
    expect(local.assignments).toEqual([]);
    expect(local.state).not.toBe('assigned');
    expect(local.state).not.toBe('blocked');
    expect(local.state).not.toBe('working');
    expect(local.blockers).toEqual([]);
    expect(local.state).toBe('inactive');
    expect(local.evidence).toEqual(expect.arrayContaining([expect.objectContaining({ kind: 'check', ref: 'verify 5' })]));
  });

  it('a long thread whose latest event is past page 1 stays unknown, not a guessed state', () => {
    expect(pageIsComplete('<https://api.github.com/repos/ecoffie/market-assassin/issues/8/comments?page=2>; rel="next"')).toBe(false);
    expect(pageIsComplete(null)).toBe(true);
    expect(newestCommentQuery()).toContain('direction=desc');
    expect(newestCommentQuery()).toContain('per_page=100');
    expect(commitListQuery()).toContain('per_page=100');
    const local = lane(snap({
      localIssues: [],
      prs: [pull({ number: 8, body: 'Owner: Local Codex', state: 'open' })],
      comments: { 8: [comment({ id: 1, at: OLD, body: 'first page only' })] },
      commits: { 8: [] },
      incomplete: { comments: [8], commits: [] },
    }), 'local');
    expect(local.state).toBe('unknown');
    expect(local.state).not.toBe('assigned');
    expect(local.state).not.toBe('working');
    expect(local.state).not.toBe('blocked');
    const cloud = lane(snap({
      prs: [pull({ number: 1, headRef: 'codex/open', state: 'open' })],
      comments: { 1: [] },
      commits: { 1: [{ sha: 'oldpage', at: OLD, message: 'first page', authorLogin: CODEX_BOT, htmlUrl: null }] },
      incomplete: { comments: [], commits: [1] },
      reviewComments: { 1: [] },
    }), 'cloud');
    expect(cloud.state).toBe('unknown');
    expect(cloud.state).not.toBe('working');
    expect(cloud.state).not.toBe('assigned');
  });

  it('a closed issue assigned only by a comment is not assigned', () => {
    const local = lane(snap({
      issues: [{ number: 15, title: 'old work', labels: [], state: 'closed', htmlUrl: null, createdAt: OLD, body: '' }],
      localIssues: [],
      prs: [],
      comments: { 15: [comment({ id: 3, at: RECENT, body: 'Owner: Local Codex' })] },
    }), 'local');
    expect(local.assignments).toEqual([]);
    expect(local.state).not.toBe('assigned');
    expect(local.state).not.toBe('working');
    expect(local.state).not.toBe('blocked');
  });

  it('an Owner: Local Codex pull request is a detail candidate so its commits are read', () => {
    const picked = detailPullNumbers([
      pull({ number: 8, body: 'Owner: Local Codex', headRef: 'cursor/local', updatedAt: RECENT }),
      pull({ number: 9, body: '', headRef: 'cursor/other', updatedAt: OLD }),
    ], {}, [], 3);
    expect(picked).toContain(8);
    expect(picked).not.toContain(9);
  });

  it('an Owner comment on an ordinary pull request is a detail candidate so its later commits are read', () => {
    const picked = detailPullNumbers([
      pull({ number: 8, body: 'ordinary diff', headRef: 'cursor/local', updatedAt: RECENT }),
      pull({ number: 9, body: '', headRef: 'cursor/other', updatedAt: OLD }),
    ], { 8: [{ body: 'Owner: Local Codex' }] }, [], 3);
    expect(picked).toEqual([8]);
    const local = lane(snap({
      localIssues: [],
      prs: [pull({ number: 8, body: 'ordinary diff', createdAt: OLD, state: 'open' })],
      comments: { 8: [comment({ id: 4, at: OLD, body: 'Owner: Local Codex' })] },
      commits: { 8: [{ sha: SHA, at: RECENT, message: 'fix', authorLogin: 'ecoffie', htmlUrl: null }] },
      links: { 8: [] },
    }), 'local');
    expect(local.assignments.map((a) => a.number)).toEqual([8]);
    expect(local.state).toBe('working');
  });

  it('a later connector usage-limit comment on a Local Codex pull request blocks the lane', () => {
    const local = lane(snap({
      prs: [pull({ number: 8, body: 'Owner: Local Codex', createdAt: OLD })],
      comments: { 8: [botComment(12, RECENT, "You've hit your usage limit.")] },
      commits: { 8: [] }, links: { 8: [] },
    }), 'local');
    expect(local.state).toBe('blocked');
    expect(local.blockers).toEqual(['usage limit reply on comment 12']);
  });

  it('a Codex Cloud issue list is not a Local Codex body scan; a searched owner issue is assigned', () => {
    const missed = lane(snap({
      issues: [{ number: 3, title: 'notes', labels: [], state: 'open', htmlUrl: null, createdAt: OLD, body: 'Owner: Local Codex' }],
      localIssues: null, prs: [], comments: {},
    }), 'local');
    expect(missed.state).toBe('unknown');
    expect(missed.assignments).toEqual([]);
    expect(missed.unsupported).toEqual(expect.arrayContaining([expect.objectContaining({ field: 'issue_bodies' })]));
    const found = lane(snap({
      localIssues: [{ number: 12, title: 'lanes', labels: [], state: 'open', htmlUrl: 'https://github.com/ecoffie/market-assassin/issues/12', createdAt: OLD, body: 'Owner: Local Codex' }],
      comments: { 12: [] },
    }), 'local');
    expect(found.state).toBe('assigned');
    expect(found.assignments.map((a) => a.number)).toEqual([12]);
  });

  it('Owner: Local Codex with no later artifact stays assigned, and in-progress stays unknown', () => {
    const local = lane(snap({
      prs: [pull({ number: 8, body: 'Owner: Local Codex\nDone-when: CI is green', createdAt: OLD })],
      comments: { 8: [] }, commits: { 8: [] }, links: { 8: [] },
    }), 'local');
    expect(local.state).toBe('assigned');
    expect(local.activity).toBeNull();
    expect(local.unsupported).toEqual(expect.arrayContaining([expect.objectContaining({ field: 'in_progress' })]));
    expect(lane(snap({
      prs: [pull({ number: 8, body: 'Owner: Local Codex', createdAt: OLD })],
      comments: { 8: [] }, commits: { 8: [{ sha: SHA, at: RECENT, message: 'fix', authorLogin: 'ecoffie', htmlUrl: `https://github.com/ecoffie/market-assassin/commit/${SHA}` }] }, links: { 8: [] },
    }), 'local').state).toBe('working');
  });
});

describe('unread and unsupported fields stay unknown', () => {
  it('no snapshot, a missing reaction read, and cloud task progress are unknown and never working or idle', () => {
    const missing = deriveCodexLanes(null, 'anonymous GitHub mode does not read Codex comments');
    expect(missing.rollup).toBe('unknown');
    for (const l of missing.lanes) {
      expect(l.state).toBe('unknown');
      expect(l.activity).toMatchObject({ unknown: true });
      expect(l.state).not.toBe('working');
      expect(l.state).not.toBe('idle');
      expect(l.state).not.toBe('inactive');
    }
    const cloud = lane(snap({
      issues: [{ number: 10, title: '[Codex Cloud] wire the lanes', labels: [], state: 'open', htmlUrl: null, createdAt: OLD, body: '' }],
      comments: { 10: [botComment(5, RECENT, 'pushed a commit')] }, links: { 10: [] },
    }), 'cloud');
    expect(cloud.state).toBe('working');
    expect(cloud.unsupported).toEqual(expect.arrayContaining([expect.objectContaining({ field: 'cloud_task_progress' })]));

    const review = lane(snap({
      prs: [pull({ number: 9 })],
      comments: { 9: [comment({ id: 1, at: OLD, body: '@codex review', eyes: null })] },
      reactions: null,
    }), 'review');
    expect(review.state).toBe('assigned');
    expect(review.unsupported).toEqual(expect.arrayContaining([expect.objectContaining({ field: 'eyes_reaction' })]));
  });

  it('a human P0 and an @codex mention that is not a review request do not count', () => {
    const review = lane(snap({
      prs: [pull({ number: 9 })],
      comments: { 9: [comment({ id: 1, at: RECENT, body: 'I asked @codex about the usage limit yesterday' })] },
      reviewComments: { 9: [{ id: 5, reviewId: null, at: RECENT, userLogin: 'ecoffie', userType: 'User', body: 'P0: mine', commitSha: SHA, htmlUrl: null, resolved: false }] },
    }), 'review');
    expect(review.state).toBe('unknown');
    expect(review.blockers).not.toEqual(expect.arrayContaining([expect.stringContaining('P0')]));
  });
});

describe('timeline links and the board payload', () => {
  it('cross-referenced pull requests and connected branches become link facts', () => {
    expect(linksFromTimeline([
      { event: 'cross-referenced', created_at: RECENT, source: { issue: { number: 4, html_url: 'https://github.com/ecoffie/market-assassin/pull/4', pull_request: { url: 'x' } } } },
      { event: 'cross-referenced', created_at: RECENT, source: { issue: { number: 3, html_url: 'https://github.com/ecoffie/market-assassin/issues/3' } } },
      { event: 'connected', created_at: RECENT, ref: 'refs/heads/codex/lanes' },
      { event: 'referenced', created_at: OLD, commit_id: SHA },
    ])).toEqual([
      { kind: 'pr', at: RECENT, ref: '4', url: 'https://github.com/ecoffie/market-assassin/pull/4', source: 'timeline:cross-referenced' },
      { kind: 'branch', at: RECENT, ref: 'codex/lanes', url: null, source: 'timeline:connected' },
      { kind: 'commit', at: OLD, ref: SHA, url: null, source: 'timeline:referenced' },
    ]);
  });

  it('buildState always emits the three lanes, and strips an email in a title', () => {
    const base: Gathered = {
      now: NOW, prodSha: null, open: [], merged: [], cron: { runs: 0, failures: 0, by_job: [] }, credentialHealth: null,
      openIncidents: 0, alertFires24h: 0, status: [], releaseChatUrl: null, githubMode: 'anonymous',
      shipped: { today: 0, d7: 0, d30: 0, reverts_30d: 0, today_starts_at: NOW },
    };
    expect(buildState(base).codex.lanes.map((l) => l.id)).toEqual(['cloud', 'review', 'local']);
    expect(buildState(base).codex.rollup).toBe('unknown');
    const s = buildState({ ...base, codex: snap({ issues: [{ number: 10, title: '[Codex Cloud] ping a@b.co', labels: [], state: 'open', htmlUrl: null, createdAt: OLD, body: '' }], comments: { 10: [] }, links: { 10: [] } }) });
    expect(JSON.stringify(s.codex)).not.toMatch(/a@b\.co/);
    expect(s.codex.lanes[0]!.assignments[0]!.title).toContain('[email removed]');
  });

  it('the scene feeds the existing review dock and does not retune ambient motion', () => {
    const scene = readFileSync(join(__dirname, '../../..', 'src/app/admin/orbital/orbital-scene.js'), 'utf8');
    const ambient = readFileSync(join(__dirname, '../../..', 'src/app/admin/orbital/ambient.js'), 'utf8');
    expect(scene).toMatch(/codex = s\.codex/);
    expect(scene).toMatch(/Codex Cloud engineering|lane\.name/);
    expect(scene).toMatch(/G\.docks\.review\.scan\.visible = inReview > 0/);
    expect(scene).toMatch(/AM\.ambientFrame\(S\.state \|\| 'unknown', t, S\.phase, enabled\)/);
    expect(ambient).not.toMatch(/assigned/);
    const src = readFileSync(join(__dirname, 'codex-lanes.ts'), 'utf8') + readFileSync(join(__dirname, 'sources.ts'), 'utf8');
    expect(src).not.toMatch(/ORBITAL_WRITER_TOKEN|api\.openai\.com|chatgpt\.com\/backend-api/);
    expect(src).toMatch(/label:codex-cloud/);
    expect(src).toMatch(/\[Codex Cloud\]/);
    expect(src).toMatch(/Owner: Local Codex/);
    expect(CODEX_GATHER_CAPS).toEqual({ cloudIssues: 5, localIssues: 5, commentThreads: 6, detailPulls: 3, reactionReads: 4, timelines: 3 });
    expect(scene).toMatch(/No active assignment/);
    expect(scene).not.toMatch(/lane\.state === 'idle'/);
  });
});
