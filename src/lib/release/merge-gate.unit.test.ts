import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { GITHUB_ACTIONS_APP_ID, GITHUB_ACTIONS_SLUG, actionsCheckRuns, appCheckRuns, evaluateMergeGate, type MergeGateInput, type OwnerCheck, type PullReview } from './merge-gate';
import { newestCheck } from './train';

const HEAD = 'a'.repeat(40);
const OLD = 'b'.repeat(40);
const APP = { appId: '999001', appSlug: 'mindy-orbital' };

function owner(over: Partial<OwnerCheck> = {}): OwnerCheck {
  return { name: 'orbital/owner-approval', sha: HEAD, conclusion: 'success', status: 'completed', appId: APP.appId, appSlug: APP.appSlug, ...over };
}
function review(over: Partial<PullReview> = {}): PullReview {
  return { login: 'codex-reviewer', state: 'APPROVED', commitId: HEAD, submittedAt: '2026-12-01T00:00:00Z', ...over };
}
function gate(over: Partial<MergeGateInput> = {}) {
  return evaluateMergeGate({
    files: ['docs/a.md'],
    headSha: HEAD,
    verify: 'success',
    owner: null,
    reviews: [],
    ...APP,
    codexLogin: 'codex-reviewer',
    ...over,
  });
}

describe('which app a check must come from', () => {
  const actions = { id: 2, name: 'merge-gate', status: 'completed', conclusion: 'success' as const, started_at: '2026-12-01T00:00:00Z', app: { id: GITHUB_ACTIONS_APP_ID, slug: GITHUB_ACTIONS_SLUG } };
  const app = { ...actions, id: 1, app: { id: 999001, slug: 'mindy-orbital' } };
  const otherVerify = { id: 3, name: 'verify', status: 'completed', conclusion: 'success' as const, started_at: '2026-12-01T00:00:00Z', app: { id: 1, slug: 'someone-else' } };
  const actionsVerify = { ...otherVerify, id: 4, app: { id: GITHUB_ACTIONS_APP_ID, slug: GITHUB_ACTIONS_SLUG } };

  it('an Actions merge-gate success is missing, and verify from any other app is missing', () => {
    expect(newestCheck(appCheckRuns([actions], APP), 'merge-gate')).toBe('missing');
    expect(newestCheck(appCheckRuns([app, actions], APP), 'merge-gate')).toBe('success');
    expect(newestCheck(actionsCheckRuns([otherVerify]), 'verify')).toBe('missing');
    expect(newestCheck(actionsCheckRuns([otherVerify, actionsVerify]), 'verify')).toBe('success');
  });
});

describe('merge-gate', () => {
  it('LOW passes on green verify with no owner check and no Codex review', () => {
    expect(gate().pass).toBe(true);
  });

  it('fails when verify is missing, and when changes were requested on this head', () => {
    expect(gate({ verify: 'pending' }).pass).toBe(false);
    expect(gate({ verify: 'pending' }).summary).toMatch(/verify is pending/);
    const blocked = gate({ reviews: [review({ state: 'CHANGES_REQUESTED', login: 'max' })] });
    expect(blocked.pass).toBe(false);
    expect(blocked.summary).toMatch(/changes requested by max/);
  });

  it('a changes-requested review on an older SHA does not block, and a later approval on this SHA clears it', () => {
    expect(gate({ reviews: [review({ state: 'CHANGES_REQUESTED', commitId: OLD })] }).pass).toBe(true);
    expect(gate({
      reviews: [
        review({ state: 'CHANGES_REQUESTED', submittedAt: '2026-12-01T00:00:00Z' }),
        review({ state: 'APPROVED', submittedAt: '2026-12-01T01:00:00Z' }),
      ],
    }).pass).toBe(true);
  });

  it('HIGH fails closed without owner approval, and a check on a stale SHA does not count', () => {
    const high = ['src/lib/api-auth.ts'];
    expect(gate({ files: high, owner: null }).summary).toMatch(/no orbital\/owner-approval/);
    expect(gate({ files: high, owner: owner({ sha: OLD }) }).summary).toMatch(/not a{9}/);
    expect(gate({ files: high, owner: owner() }).summary).toMatch(/no codex-reviewer review/);
  });

  it('HIGH passes only with owner approval from the configured app and a Codex approval on this head', () => {
    const ok = gate({
      files: ['supabase/migrations/x.sql'],
      owner: owner(),
      reviews: [review()],
    });
    expect(ok.pass).toBe(true);
    expect(ok.tier).toBe('HIGH');
  });

  it('a same-named check from Actions or from another app is not owner approval', () => {
    const files = ['src/app/admin/orbital/page.tsx'];
    const reviews = [review()];
    expect(gate({ files, reviews, owner: owner({ appSlug: GITHUB_ACTIONS_SLUG, appId: GITHUB_ACTIONS_APP_ID }) }).summary).toMatch(/not the configured GitHub App/);
    expect(gate({ files, reviews, owner: owner({ appSlug: 'someone-else', appId: '42' }) }).summary).toMatch(/someone-else/);
    expect(gate({ files, reviews, owner: owner(), appId: null, appSlug: null }).summary).toMatch(/GH_APP_ID/);
  });

  it('Codex must approve this head; an approval of an older SHA is missing', () => {
    const files = ['package.json'];
    expect(gate({ files, owner: owner(), reviews: [review({ commitId: OLD })] }).summary).toMatch(/no codex-reviewer review/);
    expect(gate({ files, owner: owner(), reviews: [review()], codexLogin: '' }).summary).toMatch(/CODEX_REVIEWER_LOGIN is not set/);
  });

  it('Eric-only needs owner approval and does not need Codex', () => {
    const missing = gate({ files: ['docs/a.md'], labels: ['eric-only'] });
    expect(missing.tier).toBe('ERIC_ONLY');
    expect(missing.summary).toMatch(/no orbital\/owner-approval/);
    expect(missing.summary).not.toMatch(/codex/i);
    expect(gate({ files: ['docs/strategy/MINDY-OPERATING-THESIS.md'], owner: owner() }).pass).toBe(true);
  });
});

describe('main ruleset', () => {
  const ruleset = JSON.parse(readFileSync(join(__dirname, '../../../docs/ops/main-ruleset.json'), 'utf8'));
  it('requires verify and merge-gate, dismisses stale reviews, and lists no bypass actor', () => {
    expect(ruleset.bypass_actors).toEqual([]);
    expect(ruleset.enforcement).toBe('active');
    const checks = ruleset.rules.find((r: { type: string }) => r.type === 'required_status_checks');
    expect(checks.parameters.strict_required_status_checks_policy).toBe(true);
    expect(checks.parameters.required_status_checks).toEqual([
      { context: 'verify', integration_id: 15368 },
      { context: 'merge-gate', integration_id: 0 },
    ]);
    const gate = checks.parameters.required_status_checks.find((c: { context: string }) => c.context === 'merge-gate');
    expect(gate.integration_id).not.toBe(15368);
    const pr = ruleset.rules.find((r: { type: string }) => r.type === 'pull_request');
    expect(pr.parameters.dismiss_stale_reviews_on_push).toBe(true);
    expect(pr.parameters.required_review_thread_resolution).toBe(true);
    expect(ruleset.rules.map((r: { type: string }) => r.type)).toEqual(expect.arrayContaining(['deletion', 'non_fast_forward', 'pull_request']));
  });
});
