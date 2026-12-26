import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { DEFAULT_CODEX_LOGIN, GITHUB_ACTIONS_APP_ID, GITHUB_ACTIONS_SLUG, actionsCheckRuns, appCheckRuns, authorFamiliesFromCommits, codexApproved, codexStatus, codexTimestamps, crossFamilyApproval, evaluateMergeGate, reviewBlockers, isCodexReviewRequest, unfinishedReview, modelFamilyOf, reviewerHeaderVerdict, reviewerVerdictsOn, unreadVerdictLine, type MergeGateInput, type PullReview } from './merge-gate';

/** Exact summary comment body from market-assassin#1616 comment 7312548077. */
const NATIVE_SHA = 'e3603c18dc74ef302b879800bf4cc0601f2cffb4';
const NATIVE_SUMMARY = `<!-- codex-pull-request-review-summary -->
<!-- codex-review-state:v1 {"code_review":{"commit_sha":"${NATIVE_SHA}","has_any_findings":false,"has_unresolved_findings":false,"status":"completed"},"security_review":{"commit_sha":null,"has_any_findings":null,"has_unresolved_findings":null,"status":null}} -->

<details>
<summary><strong>Codex Review Summary</strong>: ✅ Completed</summary>

This comment shows the latest Codex review activity on this pull request.

| Review | Status | Commit | Review trigger |
| --- | --- | --- | --- |
| 📝 **Code Review** | ✅ **Completed** <relative-time datetime="2024-12-01T13:24:52.331444Z">2024-12-01T13:24:52.331444Z</relative-time> | \`e3603c1\` | Manual request |



<details> <summary>ℹ️ About Codex in GitHub</summary>
<br/>

[Your team has set up Codex to review pull requests in this repo](https://chatgpt.com/codex/cloud/settings/general). Reviews are triggered when you
- Open a pull request for review
- Mark a draft as ready
- Comment "@codex review" or "@codex security review".

Codex reacts with 👀 while any review is running, comments if it has suggestions, and reacts with 👍 once all reviews finish with no findings.

</details>

</details>`;
const NATIVE_RECEIPT = `<!-- codex-review-receipt:v1 -->

Codex Review: Didn't find any major issues. Keep it up!

**Reviewed commit:** \`e3603c18dc\`

<details> <summary>ℹ️ About Codex in GitHub</summary>
<br/>

[Your team has set up Codex to review pull requests in this repo](https://chatgpt.com/codex/cloud/settings/general). Reviews are triggered when you
- Open a pull request for review
- Mark a draft as ready
- Comment "@codex review".

If Codex has suggestions, it will comment; otherwise it will react with 👍.




Codex can also answer questions or update the PR. Try commenting "@codex address that feedback".

</details>`;

const HEAD = 'a'.repeat(40);
const OLD = 'b'.repeat(40);
const APP = { appId: '999001', appSlug: 'mindy-orbital' };

function review(over: Partial<PullReview> = {}): PullReview {
  return { login: 'max', state: 'APPROVED', commitId: HEAD, submittedAt: '2024-12-01T00:00:00Z', userType: 'User', ...over };
}
function codex(over: Partial<PullReview> = {}): PullReview {
  return {
    login: DEFAULT_CODEX_LOGIN,
    state: 'COMMENTED',
    commitId: HEAD,
    submittedAt: '2024-12-01T00:00:00Z',
    body: `Codex verdict: PASS ${HEAD}`,
    userType: 'Bot',
    appSlug: 'chatgpt-codex-connector',
    ...over,
  };
}
function gate(over: Partial<MergeGateInput> = {}) {
  return evaluateMergeGate({
    files: ['docs/a.md'],
    headSha: HEAD,
    verify: 'success',
    reviews: [],
    codexLogin: DEFAULT_CODEX_LOGIN,
    ...over,
  });
}

describe('which app a check must come from', () => {
  const actions = { id: 2, name: 'merge-gate', status: 'completed', conclusion: 'success' as const, started_at: '2024-12-01T00:00:00Z', app: { id: GITHUB_ACTIONS_APP_ID, slug: GITHUB_ACTIONS_SLUG } };
  const app = { ...actions, id: 1, app: { id: 999001, slug: 'mindy-orbital' } };
  const otherVerify = { id: 3, name: 'verify', status: 'completed', conclusion: 'success' as const, started_at: '2024-12-01T00:00:00Z', app: { id: 1, slug: 'someone-else' } };
  const actionsVerify = { ...otherVerify, id: 4, app: { id: GITHUB_ACTIONS_APP_ID, slug: GITHUB_ACTIONS_SLUG } };

  it('an Actions merge-gate success is missing, and verify from any other app is missing', () => {
    expect(appCheckRuns([actions], APP)).toEqual([]);
    expect(appCheckRuns([app, actions], APP)).toEqual([app]);
    expect(actionsCheckRuns([otherVerify])).toEqual([]);
    expect(actionsCheckRuns([otherVerify, actionsVerify])).toEqual([actionsVerify]);
  });
});

/** A Reviewer A/B comment as the repo actually posts them (PRs #3452, #3457, #3463). */
function reviewer(over: Partial<PullReview> & { text: string }): PullReview {
  const { text, ...rest } = over;
  return { login: 'ecoffie', state: 'COMMENTED', commitId: null, submittedAt: '2024-12-01T01:00:00Z', userType: 'User', body: text, ...rest };
}
/** The first line of Reviewer B's FAIL on #3468 at 442d221a (issuecomment-7702577602). */
const REAL_3468_HEAD = '442d221a921b7154aa1ac2366c4a3864081f48ce';
const REAL_3468_REVIEWER_B = `Reviewer B — model: gemini-4-neon — head: ${REAL_3468_HEAD} — verdict: FAIL`;
const reviewerA = (verdict = 'PASS', over: Partial<PullReview> = {}) => reviewer({ text: `## Reviewer A (Max, Grok) — ${verdict} @${HEAD}\n\nTier: HIGH.`, ...over });
const reviewerB = (verdict = 'PASS', over: Partial<PullReview> = {}) => reviewer({ text: `Reviewer B (gemini-4-neon) review at ${HEAD}: ${verdict}\n\nIndependent read.`, login: 'cursor[bot]', userType: 'Bot', ...over });

describe('merge-gate', () => {
  it('LOW passes on green verify with no Codex review and no reviewer verdicts', () => {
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
        review({ state: 'CHANGES_REQUESTED', submittedAt: '2024-12-01T00:00:00Z' }),
        review({ state: 'APPROVED', submittedAt: '2024-12-01T01:00:00Z' }),
      ],
    }).pass).toBe(true);
  });

  it('MEDIUM and LOW are unchanged: verify green and no CHANGES_REQUESTED, nothing else', () => {
    const medium = gate({ files: ['docs/a.md', 'src/lib/foo/__fixtures__/x.json'] });
    expect(medium.tier).toBe('MEDIUM');
    expect(medium.pass).toBe(true);
    expect(medium.summary).not.toMatch(/famil/);
    expect(gate({ files: ['docs/a.md'], verify: 'failure' }).pass).toBe(false);
  });

  it('the owner-approval check is gone: no summary asks for one, and a green HIGH needs none', () => {
    const files = ['src/lib/api-auth.ts'];
    expect(gate({ files }).summary).not.toMatch(/owner/i);
    const ok = gate({ files, reviews: [reviewerA(), reviewerB()] });
    expect(ok.tier).toBe('HIGH');
    expect(ok.pass).toBe(true);
    expect(ok.summary).not.toMatch(/owner/i);
    const eric = gate({ files: ['docs/strategy/MINDY-OPERATING-THESIS.md'], labels: ['eric-only'] });
    expect(eric.tier).toBe('ERIC_ONLY');
    expect(eric.pass).toBe(true);
  });

  it('HIGH fails with no review, and with one family only', () => {
    const files = ['src/lib/api-auth.ts'];
    expect(gate({ files }).pass).toBe(false);
    expect(gate({ files }).summary).toMatch(/two different model families \(none\)/);
    const one = gate({ files, reviews: [reviewerA()] });
    expect(one.pass).toBe(false);
    expect(one.summary).toMatch(/only grok/);
    const twice = gate({ files, reviews: [reviewerA(), reviewerA('PASS', { submittedAt: '2024-12-01T02:00:00Z', text: `## Reviewer A (Max, Grok) — delta PASS @${HEAD}` })] });
    expect(twice.pass).toBe(false);
  });

  it('HIGH passes with Reviewer A (Grok) and Reviewer B (Gemini) at the exact head', () => {
    const ok = gate({ files: ['supabase/migrations/x.sql'], reviews: [reviewerA(), reviewerB()] });
    expect(ok.pass).toBe(true);
    expect(ok.tier).toBe('HIGH');
    expect(ok.summary).toMatch(/PASS at aaaaaaaaa from gemini \+ grok/);
  });

  it('HIGH fails when either reviewer FAILs or asks for changes, and when a verdict is on an older head', () => {
    const files = ['package.json'];
    expect(gate({ files, reviews: [reviewerA(), reviewerB('FAIL')] }).summary).toMatch(/Reviewer B \(gemini\) FAIL/);
    expect(gate({ files, reviews: [reviewerA('NEEDS CHANGES'), reviewerB()] }).pass).toBe(false);
    const old = reviewer({ text: `## Reviewer B (Gemini 4 Neon) — PASS @${OLD}`, login: 'cursor[bot]', userType: 'Bot' });
    expect(gate({ files, reviews: [reviewerA(), old] }).pass).toBe(false);
  });

  it('a FAIL still blocks when a different reviewer passed, and a later PASS by the same reviewer replaces an earlier FAIL', () => {
    const files = ['package.json'];
    expect(gate({ files, reviews: [reviewerB('FAIL', { submittedAt: '2024-12-01T00:00:00Z' }), reviewerA(), codex()] }).pass).toBe(false);
    const rereviewed = [reviewerB('FAIL', { submittedAt: '2024-12-01T00:00:00Z' }), reviewerB('PASS', { submittedAt: '2024-12-01T03:00:00Z' }), reviewerA()];
    expect(gate({ files, reviews: rereviewed }).pass).toBe(true);
  });

  it('Codex still counts as the GPT family: Codex PASS plus one other family passes, Codex alone does not', () => {
    const files = ['package.json'];
    expect(gate({ files, reviews: [codex()] }).pass).toBe(false);
    expect(gate({ files, reviews: [codex(), reviewerA()] }).pass).toBe(true);
    expect(gate({ files, reviews: [codex(), reviewerB()] }).summary).toMatch(/gemini \+ gpt/);
  });

  it('Codex FAIL or an unresolved Codex P0/P1 on the head blocks even with Reviewer A and B passing', () => {
    const files = ['package.json'];
    const both = [reviewerA(), reviewerB()];
    expect(gate({ files, reviews: [...both, codex({ body: `Codex verdict: FAIL ${HEAD}` })] }).summary).toMatch(/is FAIL/);
    expect(gate({ files, reviews: [...both, codex({ body: 'P1: open finding', commitId: HEAD, threadResolved: false })] }).summary).toMatch(/unresolved P0, P1 or P2/);
    expect(gate({ files, reviews: [...both, codex({ body: 'P1: open finding', commitId: HEAD, threadResolved: true })] }).pass).toBe(true);
    // Eric, 2026-12-22: no PASS WITH NITS over a P1 or P2. An open Codex P2 blocks like a P1; a resolved thread, P3 and a count do not.
    expect(gate({ files, reviews: [...both, codex({ body: 'P2: a finding', commitId: HEAD })] }).summary).toMatch(/unresolved P0, P1 or P2/);
    expect(gate({ files, reviews: [...both, codex({ body: 'P2: a finding', commitId: HEAD, threadResolved: true })] }).pass).toBe(true);
    expect(gate({ files, reviews: [...both, codex({ body: 'P3: a style nit', commitId: HEAD })] }).pass).toBe(true);
  });

  it('a reviewer from the PR author\'s own family does not count, but its FAIL still blocks', () => {
    const files = ['package.json'];
    const claudeB = reviewer({ text: `Reviewer B (Claude Opus) review at ${HEAD}: PASS`, login: 'cursor[bot]', userType: 'Bot' });
    expect(gate({ files, reviews: [reviewerA(), claudeB] }).pass).toBe(true);
    const claudeBuilt = gate({ files, reviews: [reviewerA(), claudeB], authorFamilies: ['claude'] });
    expect(claudeBuilt.pass).toBe(false);
    expect(claudeBuilt.summary).toMatch(/claude wrote the PR/);
    expect(gate({ files, reviews: [reviewerA(), reviewerB()], authorFamilies: ['claude'] }).pass).toBe(true);
    expect(gate({ files, reviews: [reviewerA(), reviewerB()], authorFamilies: ['gemini'] }).pass).toBe(false);
    expect(gate({ files, reviews: [reviewerA(), codex()], authorFamilies: ['gpt'] }).pass).toBe(false);
    const authorFail = reviewer({ text: `Reviewer B (Gemini 4 Neon) review at ${HEAD}: FAIL`, login: 'cursor[bot]', userType: 'Bot' });
    expect(gate({ files, reviews: [reviewerA(), codex(), authorFail], authorFamilies: ['gemini'] }).pass).toBe(false);
  });

  it('Eric-only is verify and no CHANGES_REQUESTED: no owner check, and no family review', () => {
    const labelled = gate({ files: ['docs/a.md'], labels: ['eric-only'] });
    expect(labelled.tier).toBe('ERIC_ONLY');
    expect(labelled.pass).toBe(true);
    expect(labelled.summary).not.toMatch(/owner|codex|famil/i);
    expect(gate({ files: ['docs/strategy/MINDY-OPERATING-THESIS.md'] }).pass).toBe(true);
    expect(gate({ files: ['docs/a.md'], labels: ['eric-only'], verify: 'failure' }).pass).toBe(false);
    const both = gate({ files: ['package.json'], labels: ['eric-only'] });
    expect(both.tier).toBe('HIGH');
    expect(both.pass).toBe(false);
  });
});

describe('Reviewer A/B verdict headers', () => {
  const v = (body: string, sha = HEAD) => reviewerHeaderVerdict(body, sha);

  it('reads the forms posted on #3452, #3457 and #3463', () => {
    expect(v(`## Reviewer A (Max, Grok) — PASS @${HEAD}`)).toMatchObject({ role: 'A', description: 'Max, Grok', verdict: 'PASS' });
    expect(v(`## Reviewer A (Max, Grok) — delta PASS @${HEAD}\n\nDelta from bfc1024a.`)?.verdict).toBe('PASS');
    expect(v(`Reviewer A (Max, Grok) — PASS (delta) @${HEAD}`)?.verdict).toBe('PASS');
    expect(v(`## Reviewer B (Gemini 4 Neon) — PASS @${HEAD}`)).toMatchObject({ role: 'B', description: 'Gemini 4 Neon', verdict: 'PASS' });
    expect(v(`## Reviewer B (Gemini 4 Neon) — NEEDS CHANGES @${HEAD}`)?.verdict).toBe('FAIL');
    expect(v(`Reviewer B (gemini-4-neon) review at ${HEAD}: PASS`)).toMatchObject({ role: 'B', description: 'gemini-4-neon', verdict: 'PASS' });
    expect(v(`Reviewer A (Grok, Max) review at ${HEAD}: FAIL`)).toMatchObject({ role: 'A', description: 'Grok, Max', verdict: 'FAIL' });
    expect(v(`Reviewer A (Grok, Max) review at ${HEAD}: PASS WITH NITS`)?.verdict).toBe('PASS');
  });

  it("reads Max's `Independent Review (Max, Grok)` heading as Reviewer A, PASS and FAIL alike (#3339, #3364)", () => {
    // Real first lines: #3364 (Max, 2026-12-21, head e73d9aa92) and #3339 (head 73c73a2eb).
    const real3364 = 'e73d9aa92c63c7c2d4e74a1f5ab50d55faf243b0';
    expect(v('## Independent Review (Max, Grok) — PASS @e73d9aa9\n\n- **Exact head reviewed:** ...', real3364))
      .toMatchObject({ role: 'A', description: 'Max, Grok', verdict: 'PASS', strict: true });
    const real3339 = '73c73a2eb1e4428f6d2703d31d81ddd309206c32';
    expect(v('## Independent Review (Max, Grok) — PASS @73c73a2e', real3339)?.verdict).toBe('PASS');
    expect(modelFamilyOf('Max, Grok')).toBe('grok');
    // The same heading BLOCKS when it says FAIL, in the strict and in the loose forms.
    expect(v(`## Independent Review (Max, Grok) — FAIL @${HEAD}`)).toMatchObject({ role: 'A', verdict: 'FAIL' });
    expect(v(`## **Independent Review** (Max, Grok) — **NEEDS CHANGES** @${HEAD.slice(0, 9)} — 1 P1`)).toMatchObject({ role: 'A', verdict: 'FAIL' });
    expect(v(`Independent Review (Max, Grok) review at ${HEAD}: FAIL`)).toMatchObject({ role: 'A', verdict: 'FAIL' });
    // Still exact-head only, and only as the FIRST line: a quotation further down, or another head, is nothing.
    expect(v(`## Independent Review (Max, Grok) — PASS @${OLD}`)).toBeNull();
    expect(v(`Routing note\n\n## Independent Review (Max, Grok) — PASS @${HEAD}`)).toBeNull();
    expect(v(`Notes on the Independent Review (Max, Grok) — PASS @${HEAD}`)).toBeNull();
  });

  it("reads Reviewer B's `**Reviewer B (…) — VERDICT** at \`<sha>\` ([agent run](…))` form, PASS and FAIL alike (#3339)", () => {
    // Real first line: Reviewer B on #3339 (2026-12-21, head 73c73a2eb).
    const real3339 = '73c73a2eb1e4428f6d2703d31d81ddd309206c32';
    const line = '**Reviewer B (Gemini 4 Neon) — PASS WITH NITS** at `73c73a2eb1e4428f6d2703d31d81ddd309206c32` ([agent run](https://cursor.com/agents/bc-1a551038-8cf2-50b8-b9c5-254c183f14cf))';
    expect(v(`${line}\n\n0 P1, 0 P2, 3 non-blocking P3 nits:`, real3339)).toMatchObject({ role: 'B', description: 'Gemini 4 Neon', verdict: 'PASS', strict: true });
    expect(v(`**Reviewer B (Gemini 4 Neon) — PASS** at ${HEAD}`)?.verdict).toBe('PASS');
    // The same form's FAIL blocks (real first line: Reviewer B on #3364 at e73d9aa92).
    expect(v('**Reviewer B (Gemini 4 Neon) — FAIL** at `e73d9aa92c63c7c2d4e74a1f5ab50d55faf243b0` ([agent run](https://cursor.com/agents/bc-5d4919af))', 'e73d9aa92c63c7c2d4e74a1f5ab50d55faf243b0'))
      .toMatchObject({ role: 'B', verdict: 'FAIL' });
    // A PASS is never read when anything but the one agent-run link follows the sha, or for another head.
    expect(v(`**Reviewer B (Gemini 4 Neon) — PASS** at \`${HEAD}\` — but see the P1 below`)?.verdict).not.toBe('PASS');
    expect(v(`**Reviewer B (Gemini 4 Neon) — PASS** at \`${HEAD}\` ([agent run](https://x.test/a)) and more`)?.verdict).not.toBe('PASS');
    expect(v(`**Reviewer B (Gemini 4 Neon) — PASS** at \`${OLD}\``)).toBeNull();
    // Only the literal `agent run` label may ride along: a qualification hidden in a link label is never a PASS (Codex P2).
    expect(v(`**Reviewer B (Gemini 4 Neon) — PASS** at \`${HEAD}\` ([but see the P1 below; do not merge](https://example.com))`)?.verdict).not.toBe('PASS');
    expect(v(`**Reviewer B (Gemini 4 Neon) — PASS** at \`${HEAD}\` ([agent run](https://cursor.com/agents/bc-1))`)?.verdict).toBe('PASS');
  });

  it('reads the agent-run link only when it targets an http(s) URL (#3579 Reviewer B nit)', () => {
    const at = `**Reviewer B (Gemini 4 Neon) — PASS** at \`${HEAD}\``;
    expect(v(`${at} ([agent run]())`)?.verdict).not.toBe('PASS');
    expect(v(`${at} ([agent run](not-a-url))`)?.verdict).not.toBe('PASS');
    // A paren-free non-http(s) scheme isolates the scheme rule (an inner `)` already failed before it; #3592 Reviewer B).
    expect(v(`${at} ([agent run](ftp://example.com))`)?.verdict).not.toBe('PASS');
    expect(v(`${at} ([agent run](javascript:void0))`)?.verdict).not.toBe('PASS');
    expect(v(`${at} ([agent run](https://))`)?.verdict).not.toBe('PASS');
    expect(v(`${at} ([agent run](http://x.test/a))`)?.verdict).toBe('PASS');
    expect(v(`${at}([agent run](https://x.test/a))`)?.verdict).toBe('PASS');
    // The bold may close after the sha or after the link, and the short `at` sha still needs 7+ hex prefixing the head.
    expect(v(`**Reviewer B (Gemini 4 Neon) — PASS at \`${HEAD.slice(0, 7)}\` ([agent run](https://x.test/a))**`)?.verdict).toBe('PASS');
    expect(v(`**Reviewer B (Gemini 4 Neon) — PASS** at \`${HEAD.slice(0, 6)}\``)?.verdict).not.toBe('PASS');
  });

  it('parses a header with a long run of whitespace in linear time, PASS or not (#3579 Reviewer B nit)', () => {
    const ws = ' '.repeat(20_000);
    const lines = [
      `**Reviewer B (Gemini 4 Neon) — PASS** at \`${HEAD}\`${ws}x`,
      `**Reviewer B (Gemini 4 Neon) — PASS** at \`${HEAD}\`${ws}([agent run](`,
      `**Reviewer B (Gemini 4 Neon) — PASS** at \`${HEAD}\`${ws}**x`,
      `**Reviewer B (Gemini 4 Neon) — PASS${ws}**${ws}at \`${HEAD}\` x`,
      `**Reviewer B (Gemini 4 Neon) — PASS${ws}at${ws}x`,
    ];
    // Before the fix, 1,600 spaces took over a second (cubic); 20,000 would take hours.
    const started = performance.now();
    for (const line of lines) expect(v(line)?.verdict).not.toBe('PASS');
    expect(v(`**Reviewer B (Gemini 4 Neon) — PASS** at \`${HEAD}\`${ws}([agent run](https://x.test/a))${ws}`)?.verdict).toBe('PASS');
    expect(performance.now() - started).toBeLessThan(500);
  });

  it('parses the other strict headers in linear time on long whitespace, and still reads them (#3592 Reviewer B nit)', () => {
    const ws = ' '.repeat(20_000);
    const lines = [
      `## Reviewer A (Grok) — PASS @${HEAD}${ws}x`,
      `## Reviewer A (Grok) — PASS @${HEAD}${ws}**${ws}x`,
      `Reviewer B (gemini) review at ${HEAD}: PASS${ws}x`,
      `Reviewer B (gemini) review at ${HEAD}: PASS${ws}.${ws}**${ws}x`,
      `Reviewer B — model: gemini — head: ${HEAD} — verdict: PASS${ws}x`,
      `Reviewer B — model: ${ws}x`,
      `Reviewer B — model: gemini${ws}x — head: ${HEAD} — verdict: PASS x`,
    ];
    // Before the fix, 4,000 spaces took 16-45 s on the review-at and model/head forms (cubic).
    const started = performance.now();
    for (const line of lines) expect(v(line)?.verdict).not.toBe('PASS');
    expect(v(`## Reviewer A (Grok) — PASS @${HEAD}${ws}**${ws}`)?.verdict).toBe('PASS');
    expect(v(`Reviewer B (gemini) review at ${HEAD}: PASS${ws}.${ws}**${ws}`)?.verdict).toBe('PASS');
    expect(v(`Reviewer B — model: gemini 4 neon${ws}— head: ${HEAD} — verdict: PASS${ws}`)).toMatchObject({ description: 'gemini 4 neon', verdict: 'PASS' });
    expect(performance.now() - started).toBeLessThan(500);
  });

  it('parses the FAIL-blocking loose forms in linear time on long whitespace, and still reads a FAIL', () => {
    const ws = ' '.repeat(20_000);
    const lines = [
      `Reviewer B${ws}x`, // LOOSE_FORMS[0]: wrapper, optional separator and wrapper side by side (cubic)
      `#${ws}x`, // `(?:#{1,6}\s*)?` then a wrapper, in every loose form, the block heading and the alias (quadratic)
      `#${ws}Reviewer B verdict${ws}x`, // LOOSE_FORMS[1]: and the wrapper/separator/wrapper after `verdict`
      `#${ws}Reviewer B (gemini)${ws}review at ${HEAD}${ws}x`, // LOOSE_FORMS[2]
      `#${ws}Independent${ws}x`, // INDEPENDENT_REVIEW_ALIAS
      `## Reviewer A (Max)\n\n**Verdict:** PASS${ws}x\n**Reviewed SHA:** \`${HEAD}\``, // BLOCK_PASS_TAIL (cubic)
      `Reviewer B ${'-'.repeat(20_000)}\u2028x`, // blockVerdict heading: `[:—–-]+.*` then `$` re-split the dashes (quadratic)
    ];
    // Before the fix, `Reviewer B` + 2,000 spaces + `x` took seconds (cubic) and the `#`-led lines grew quadratically;
    // 20,000 would take hours.
    const started = performance.now();
    for (const line of lines) expect(v(line)).toBeNull();
    // A FAIL is still read through the same whitespace, and the model description after `model:` (cubic before).
    expect(v(`#${ws}Reviewer B${ws}(Gemini)${ws}—${ws}verdict${ws}:${ws}NEEDS CHANGES @${HEAD}`)).toMatchObject({ role: 'B', description: 'Gemini', verdict: 'FAIL' });
    expect(v(`#${ws}Independent Review${ws}—${ws}FAIL @${HEAD}`)).toMatchObject({ role: 'A', verdict: 'FAIL' });
    expect(v(`Reviewer A verdict: FAIL ${HEAD} model: a${ws}x`)).toMatchObject({ role: 'A', description: `a${ws}x`, verdict: 'FAIL' });
    expect(v(`## Reviewer A (Max)\n\n**Verdict:** NEEDS WORK${ws}x\n**Reviewed SHA:** \`${HEAD}\``)).toMatchObject({ role: 'A', verdict: 'FAIL', blockForm: true });
    expect(performance.now() - started).toBeLessThan(500);
  });

  it('names a loose FAIL by its `model:` text exactly as the old pattern did, in each of its three outcomes', () => {
    const fail = `Reviewer A verdict: FAIL ${HEAD} `;
    // Values read from the old `/model:\s*([^,—–]+?)\s*(?:,|\s+[—–-]+\s|$)/i`, odd ones included.
    const table: Array<[string, string]> = [
      ['model: gemini, x', 'gemini'], // 1: text up to a comma
      ['model: gemini 4 neon — head', 'gemini 4 neon'], // 1: text up to ` — `
      ['model: ,', ' '], // 2: the last space before a comma
      ['model:\t\t— x', '\t'], // 3: the second-to-last space before dashes and a space
      ['model:', ''], // no match: empty description
    ];
    for (const [tail, description] of table) expect(v(fail + tail)).toMatchObject({ role: 'A', verdict: 'FAIL', description });
  });

  it('reads the live model/head/verdict form, using the real #3468 Reviewer B comment as the fixture', () => {
    const real = `${REAL_3468_REVIEWER_B}\n\n### Findings\n\n- **P1 — \`src/lib/release/merge-gate.ts:261-274\`: \`codexStatus()\` fails open.**`;
    const fail = reviewerHeaderVerdict(real, REAL_3468_HEAD);
    expect(fail).toMatchObject({ role: 'B', description: 'gemini-4-neon', verdict: 'FAIL' });
    expect(reviewerHeaderVerdict(real, HEAD)).toBeNull();
    const pass = real.replace('verdict: FAIL', 'verdict: PASS');
    expect(reviewerHeaderVerdict(pass, REAL_3468_HEAD)?.verdict).toBe('PASS');
    expect(reviewerHeaderVerdict(pass.replace('verdict: PASS', 'verdict: NEEDS CHANGES'), REAL_3468_HEAD)?.verdict).toBe('FAIL');
    expect(reviewerHeaderVerdict(`## Reviewer A — model: Grok (Max) — head: ${HEAD} — verdict: PASS`, HEAD)).toMatchObject({ role: 'A', description: 'Grok (Max)', verdict: 'PASS' });
    expect(reviewerHeaderVerdict(`Reviewer A — model: grok — head: ${HEAD.slice(0, 12)} — verdict: PASS`, HEAD)).toBeNull();
  });

  it('counts and blocks in the live form: a PASS pair passes, and a FAIL in that form blocks', () => {
    const live = (role: string, model: string, verdict: string, over: Partial<PullReview> = {}) =>
      reviewer({ text: `Reviewer ${role} — model: ${model} — head: ${HEAD} — verdict: ${verdict}\n\nbody`, ...over });
    const a = live('A', 'grok', 'PASS');
    const b = live('B', 'gemini-4-neon', 'PASS', { login: 'cursor[bot]', userType: 'Bot' });
    expect(gate({ files: ['package.json'], reviews: [a, b] }).pass).toBe(true);
    const bFail = live('B', 'gemini-4-neon', 'FAIL', { login: 'cursor[bot]', userType: 'Bot', submittedAt: '2024-12-01T02:00:00Z' });
    const blocked = gate({ files: ['package.json'], reviews: [a, b, bFail, codex()] });
    expect(blocked.pass).toBe(false);
    expect(blocked.summary).toMatch(/Reviewer B \(gemini\) FAIL/);
  });

  it('accepts a short sha only when it prefixes the head', () => {
    expect(v(`## Reviewer A (Max, Grok) — PASS @${HEAD.slice(0, 9)}`)?.verdict).toBe('PASS');
    expect(v(`## Reviewer A (Max, Grok) — PASS @${OLD.slice(0, 9)}`)).toBeNull();
    expect(v(`## Reviewer A (Max, Grok) — PASS @${HEAD.slice(0, 6)}`)).toBeNull();
    expect(v(`Reviewer B (gemini-4-neon) review at ${HEAD.slice(0, 12)}: PASS`)).toBeNull();
  });

  it('is not fooled by notes, routing comments, Shipping reports, or a verdict quoted below the first line', () => {
    expect(v(`## Reviewer A (Max, Grok) — note on Codex P2s @${HEAD}`)).toBeNull();
    expect(v(`**Routing (Max, release controller) — @${HEAD}**\n\nReviewer A (Max, Grok) review at ${HEAD}: PASS`)).toBeNull();
    expect(v(`## poteto Shipping (Claude Sonnet 5.5) — PASS @${HEAD}`)).toBeNull();
    expect(v(`## Reviewer C (Max, Grok) — PASS @${HEAD}`)).toBeNull();
    expect(v('')).toBeNull();
  });

  it('places a model family from the header, and drops Chinese-developed families', () => {
    expect(modelFamilyOf('Max, Grok')).toBe('grok');
    expect(modelFamilyOf('Grok, Max')).toBe('grok');
    expect(modelFamilyOf('Gemini 4 Neon')).toBe('gemini');
    expect(modelFamilyOf('gemini-4-neon')).toBe('gemini');
    expect(modelFamilyOf('Codex')).toBe('gpt');
    expect(modelFamilyOf('Claude Opus 5.5')).toBe('claude');
    for (const name of ['Kimi K3', 'GLM-5', 'DeepSeek V4', 'MiniMax M3']) expect(modelFamilyOf(name)).toBe('excluded');
    expect(modelFamilyOf('Max')).toBe('unknown');
    expect(modelFamilyOf('Grok and Gemini')).toBe('unknown');
  });

  it('counts only ecoffie (User) and cursor[bot] (Bot), only on the head, and never an edited PASS', () => {
    const files = ['package.json'];
    const stranger = reviewerA('PASS', { login: 'mallory', userType: 'User' });
    const wrongType = reviewerA('PASS', { userType: 'Bot' });
    expect(reviewerVerdictsOn([stranger, wrongType, reviewerB('PASS', { userType: 'User' })], HEAD).verdicts).toEqual([]);
    expect(gate({ files, reviews: [stranger, reviewerB()] }).pass).toBe(false);
    const edited = reviewerA('PASS', { lastEditedAt: '2024-12-01T02:00:00Z' });
    expect(gate({ files, reviews: [edited, reviewerB()] }).pass).toBe(false);
    expect(gate({ files, reviews: [reviewerA('PASS', { editUnchecked: true }), reviewerB()] }).pass).toBe(false);
    expect(gate({ files, reviews: [reviewerA('FAIL', { lastEditedAt: '2024-12-01T02:00:00Z' }), reviewerB(), codex()] }).pass).toBe(false);
  });

  it('ignores verdicts from excluded families (for or against) and reports one it cannot place', () => {
    const files = ['package.json'];
    const kimi = reviewer({ text: `Reviewer B (Kimi K3) review at ${HEAD}: PASS`, login: 'cursor[bot]', userType: 'Bot' });
    const kimiFail = reviewer({ text: `Reviewer B (Kimi K3) review at ${HEAD}: FAIL`, login: 'cursor[bot]', userType: 'Bot' });
    expect(gate({ files, reviews: [reviewerA(), kimi] }).pass).toBe(false);
    expect(gate({ files, reviews: [reviewerA(), kimiFail, codex()] }).pass).toBe(true);
    const unplaced = reviewer({ text: `Reviewer B (Max) review at ${HEAD}: PASS`, login: 'cursor[bot]', userType: 'Bot' });
    expect(gate({ files, reviews: [reviewerA(), unplaced] }).summary).toMatch(/Reviewer B \(Max\) names no single model family/);
  });

  it('a FAIL from an accepted reviewer whose family cannot be placed still blocks; only a PASS needs a known family', () => {
    const files = ['package.json'];
    const both = [reviewerA(), reviewerB()];
    const unknownFail = reviewer({ text: `## Reviewer B (Max) — FAIL @${HEAD}`, login: 'cursor[bot]', userType: 'Bot', submittedAt: '2024-12-01T02:00:00Z' });
    const blocked = gate({ files, reviews: [...both, unknownFail] });
    expect(blocked.pass).toBe(false);
    expect(blocked.summary).toMatch(/Reviewer B \(Max\) FAIL/);
    const needs = reviewer({ text: `Reviewer A — model: some-new-model — head: ${HEAD} — verdict: NEEDS CHANGES`, submittedAt: '2024-12-01T02:00:00Z' });
    expect(gate({ files, reviews: [reviewerB(), codex(), needs] }).pass).toBe(false);
    const unknownPass = reviewer({ text: `## Reviewer B (Max) — PASS @${HEAD}`, login: 'cursor[bot]', userType: 'Bot' });
    expect(gate({ files, reviews: [reviewerA(), unknownPass] }).pass).toBe(false);
    const edited = { ...unknownFail, lastEditedAt: '2024-12-01T03:00:00Z' };
    expect(gate({ files, reviews: [...both, edited] }).pass).toBe(false);
  });

  it('a FAIL with trailing text, markdown, a backticked or short sha still blocks (asymmetric parsing)', () => {
    const files = ['package.json'];
    const both = [reviewerA(), reviewerB()];
    const SHORT = HEAD.slice(0, 9);
    const lines = [
      `Reviewer B — model: gemini-4-neon — head: ${HEAD} — verdict: FAIL — 2 P1s`,
      `Reviewer B — model: gemini-4-neon — head: ${HEAD} — verdict: FAIL (see below)`,
      `## Reviewer B (Gemini 4 Neon) — FAIL @${HEAD} — fail-open P1`,
      `Reviewer B (gemini-4-neon) review at ${HEAD}: FAIL — see P1`,
      `Reviewer B — model: gemini-4-neon — head: ${HEAD} — verdict: **FAIL**`,
      `Reviewer B — model: gemini-4-neon — head: \`${HEAD}\` — verdict: FAIL`,
      `Reviewer B — model: gemini-4-neon — head: ${SHORT} — verdict: FAIL`,
      `## Reviewer B (Gemini 4 Neon) — **NEEDS CHANGES** @\`${SHORT}\``,
      `Reviewer B — model: gemini-4-neon — head: ${HEAD} — verdict: fail, see below`,
    ];
    for (const text of lines) {
      const posted = reviewer({ text, login: 'cursor[bot]', userType: 'Bot', submittedAt: '2024-12-01T02:00:00Z' });
      expect(reviewerHeaderVerdict(text, HEAD), text).toMatchObject({ role: 'B', verdict: 'FAIL' });
      const result = gate({ files, reviews: [...both, posted, codex()] });
      expect(result.pass, text).toBe(false);
      expect(result.summary, text).toMatch(/Reviewer B \(gemini\) FAIL/);
    }
  });

  it('Reviewer A on #3468: a FAIL written with a colon, no separator, bold before the dash, or a label still blocks', () => {
    const files = ['package.json'];
    const both = [reviewerA(), reviewerB()];
    const lines = [
      // colon separator
      `Reviewer B: FAIL @${HEAD}`,
      `Reviewer B (Gemini 4 Neon): FAIL @${HEAD}`,
      // no separator
      `Reviewer B FAIL @${HEAD}`,
      `Reviewer B (Gemini 4 Neon) FAIL @${HEAD}`,
      // bold closes before the dash
      `**Reviewer B (Gemini 4 Neon)** — FAIL @${HEAD}`,
      `**Reviewer B** FAIL @${HEAD}`,
      // labelled
      `Reviewer B — verdict: FAIL @${HEAD}`,
      `Reviewer B — verdict — FAIL @${HEAD}`,
      `Reviewer B — model: gemini-4-neon — head: ${HEAD} — verdict — FAIL`,
      `Reviewer B — model: gemini-4-neon — head: ${HEAD} — **verdict:** FAIL`,
      `Reviewer B — review: FAIL @${HEAD}`,
      `Reviewer B — re-review FAIL @${HEAD}`,
      `Reviewer B — result: FAIL @${HEAD}`,
    ];
    for (const text of lines) {
      expect(reviewerHeaderVerdict(text, HEAD), text).toMatchObject({ role: 'B', verdict: 'FAIL' });
      const posted = reviewer({ text, login: 'cursor[bot]', userType: 'Bot', submittedAt: '2024-12-01T02:00:00Z' });
      expect(gate({ files, reviews: [...both, posted, codex()] }).pass, text).toBe(false);
    }
    // Still not a block: the token after the header is not the verdict, or the verdict is PASS.
    for (const text of [
      `Reviewer B: note on fail-open fix @${HEAD}`,
      `Reviewer B — verdict: PASS — re-review FAIL fixed @${HEAD}`,
      `Reviewer B failure analysis @${HEAD}`,
      `**Reviewer B** — PASS @${HEAD} — fail-closed`,
    ]) {
      expect(reviewerHeaderVerdict(text, HEAD)?.verdict, text).not.toBe('FAIL');
    }
  });

  it('the loose FAIL read needs a reviewer header and a sha that prefixes the head, and never counts a PASS', () => {
    expect(reviewerHeaderVerdict(`Reviewer B — model: gemini — head: ${OLD} — verdict: FAIL — 2 P1s`, HEAD)).toBeNull();
    expect(reviewerHeaderVerdict(`Reviewer B — model: gemini — head: ${HEAD.slice(0, 6)} — verdict: FAIL — 2 P1s`, HEAD)).toBeNull();
    expect(reviewerHeaderVerdict(`Routing note: Reviewer B FAIL at ${HEAD}`, HEAD)).toBeNull();
    expect(reviewerHeaderVerdict(`Reviewer B — model: gemini — head: ${HEAD} — verdict: needs changes`, HEAD)?.verdict).toBe('FAIL');
  });

  it('fail inside a note, a hyphenated word or a PASS line never blocks', () => {
    const files = ['package.json'];
    const both = [reviewerA(), reviewerB()];
    for (const text of [
      `Reviewer B — model: gemini-4-neon — head: ${HEAD} — verdict: PASS (no fail-open)`,
      `Reviewer B — model: gemini-4-neon — head: ${HEAD} — verdict: PASS — fixes the prior FAIL`,
      `## Reviewer A (Max, Grok) — note on fail-open fix @${HEAD}`,
      `## Reviewer A (Max, Grok) — PASS @${HEAD} — fail-closed now`,
      `Reviewer B (gemini-4-neon) review at ${HEAD}: PASS — still fail-closed`,
      `Reviewer B (gemini-4-neon) review at ${HEAD}: PASS (the earlier FAIL is fixed)`,
      `## Reviewer B (Gemini 4 Neon) — failure analysis @${HEAD}`,
      `Reviewer B — model: gemini-4-neon — head: ${HEAD} — verdict: FAIL-OPEN`,
    ]) {
      expect(reviewerHeaderVerdict(text, HEAD)?.verdict, text).not.toBe('FAIL');
      const posted = reviewer({ text, login: 'cursor[bot]', userType: 'Bot', submittedAt: '2024-12-01T02:00:00Z' });
      expect(gate({ files, reviews: [...both, posted] }).pass, text).toBe(true);
    }
    const note = reviewer({ text: `## Reviewer A (Max, Grok) — note on fail-open fix @${HEAD}`, submittedAt: '2024-12-01T03:00:00Z' });
    expect(gate({ files, reviews: [...both, note] }).pass).toBe(true);
    expect(reviewerHeaderVerdict(`## Reviewer A (Max, Grok) — FAIL @${HEAD} — fail-open`, HEAD)?.verdict).toBe('FAIL');
  });

  it('reads the description from bold roles and comma-delimited fields, so the key matches the later strict verdict and Chinese models are excluded', () => {
    const files = ['package.json'];
    const bold = `**Reviewer B** (Gemini 4 Neon) — FAIL @${HEAD}`;
    const comma = `Reviewer B — model: gemini-4-neon, head: ${HEAD}, verdict: FAIL`;
    expect(reviewerHeaderVerdict(bold, HEAD)).toMatchObject({ role: 'B', description: 'Gemini 4 Neon', verdict: 'FAIL', strict: false });
    expect(reviewerHeaderVerdict(comma, HEAD)).toMatchObject({ role: 'B', description: 'gemini-4-neon', verdict: 'FAIL' });
    for (const text of [bold, comma]) {
      const fail = reviewer({ text, login: 'cursor[bot]', userType: 'Bot', submittedAt: '2024-12-01T01:00:00Z' });
      const blocked = gate({ files, reviews: [reviewerA(), fail] });
      expect(blocked.pass).toBe(false);
      expect(blocked.summary).toMatch(/Reviewer B \(gemini\) FAIL/);
      expect(gate({ files, reviews: [reviewerA(), fail, reviewerB('PASS', { submittedAt: '2024-12-01T03:00:00Z' })] }).pass).toBe(true);
    }
    for (const text of [`**Reviewer B** (Kimi K3) — FAIL @${HEAD}`, `Reviewer B — model: deepseek-v4, head: ${HEAD}, verdict: FAIL`]) {
      const ignored = reviewer({ text, login: 'cursor[bot]', userType: 'Bot', submittedAt: '2024-12-01T02:00:00Z' });
      expect(gate({ files, reviews: [reviewerA(), reviewerB(), ignored] }).pass, text).toBe(true);
    }
    expect(reviewerHeaderVerdict(`**Reviewer B** (Gemini 4 Neon) — FAIL`, HEAD)).toBeNull();
  });

  it('a PASS with trailing text still needs the strict form to count', () => {
    const files = ['package.json'];
    const strictA = reviewerA();
    for (const text of [
      `Reviewer B — model: gemini-4-neon — head: ${HEAD} — verdict: PASS — no P1s`,
      `Reviewer B — model: gemini-4-neon — head: ${HEAD} — verdict: **PASS**`,
      `## Reviewer B (Gemini 4 Neon) — PASS @${HEAD} — clean`,
      `Reviewer B (gemini-4-neon) review at ${HEAD}: PASS — see notes`,
      `Reviewer B — model: gemini-4-neon — head: ${HEAD.slice(0, 9)} — verdict: PASS`,
    ]) {
      expect(reviewerHeaderVerdict(text, HEAD), text).toBeNull();
      const posted = reviewer({ text, login: 'cursor[bot]', userType: 'Bot' });
      expect(gate({ files, reviews: [strictA, posted] }).pass, text).toBe(false);
    }
    expect(gate({ files, reviews: [strictA, reviewerB()] }).pass).toBe(true);
  });

  it('a later fresh verdict from the same reviewer replaces a loose FAIL', () => {
    const files = ['package.json'];
    const loose = reviewer({ text: `Reviewer B (Gemini 4 Neon) — FAIL @${HEAD} — see P1`, login: 'cursor[bot]', userType: 'Bot', submittedAt: '2024-12-01T01:00:00Z' });
    expect(gate({ files, reviews: [reviewerA(), loose] }).pass).toBe(false);
    expect(gate({ files, reviews: [reviewerA(), loose, reviewerB('PASS', { submittedAt: '2024-12-01T03:00:00Z' })] }).pass).toBe(true);
  });

  it('a FAIL edited into a PASS blocks until the reviewer posts a fresh verdict', () => {
    const files = ['package.json'];
    const editedPass = reviewerB('PASS', { lastEditedAt: '2024-12-01T02:00:00Z', submittedAt: '2024-12-01T01:00:00Z' });
    const blocked = gate({ files, reviews: [reviewerA(), editedPass] });
    expect(blocked.pass).toBe(false);
    expect(blocked.summary).toMatch(/PASS was edited after posting/);
    expect(gate({ files, reviews: [reviewerA(), reviewerB('PASS', { editUnchecked: true })] }).pass).toBe(false);
    const fresh = reviewerB('PASS', { submittedAt: '2024-12-01T04:00:00Z' });
    expect(gate({ files, reviews: [reviewerA(), editedPass, fresh] }).pass).toBe(true);
  });

  // Codex on #3468 (P2): a fresh PASS posted BEFORE an old comment was edited cleared the edited blocker,
  // because the edited comment kept its first-posted time. The fresh verdict must postdate the edit.
  it('an edit made after the reviewer\'s newest verdict still blocks until a verdict newer than the edit', () => {
    const files = ['package.json'];
    const editedLater = reviewerB('PASS', { submittedAt: '2024-12-01T01:00:00Z', lastEditedAt: '2024-12-01T03:00:00Z' });
    const freshBeforeEdit = reviewerB('PASS', { submittedAt: '2024-12-01T02:00:00Z' });
    const blocked = gate({ files, reviews: [reviewerA(), editedLater, freshBeforeEdit] });
    expect(blocked.pass).toBe(false);
    expect(blocked.summary).toMatch(/PASS was edited after posting/);
    const freshAfterEdit = reviewerB('PASS', { submittedAt: '2024-12-01T04:00:00Z' });
    expect(gate({ files, reviews: [reviewerA(), editedLater, freshBeforeEdit, freshAfterEdit] }).pass).toBe(true);
  });

  // Reviewer B on #3572 (P2 x3): the per-reviewer "newest wins" fold failed open in three edge cases.
  it('an edited blocker and a fresh PASS in the same second fail closed, whatever the array order', () => {
    const files = ['package.json'];
    const editedPass = reviewerB('PASS', { submittedAt: '2024-12-01T01:00:00Z', lastEditedAt: '2024-12-01T03:00:00Z' });
    const sameSecond = reviewerB('PASS', { submittedAt: '2024-12-01T03:00:00Z' });
    for (const reviews of [[reviewerA(), editedPass, sameSecond], [reviewerA(), sameSecond, editedPass]]) {
      const blocked = gate({ files, reviews });
      expect(blocked.pass).toBe(false);
      expect(blocked.summary).toMatch(/PASS was edited after posting/);
    }
    const fail = reviewerB('FAIL', { submittedAt: '2024-12-01T02:00:00Z' });
    const pass = reviewerB('PASS', { submittedAt: '2024-12-01T02:00:00Z' });
    expect(gate({ files, reviews: [reviewerA(), fail, pass] }).pass).toBe(false);
    expect(gate({ files, reviews: [reviewerA(), pass, fail] }).pass).toBe(false);
  });

  it('a verdict whose edit history could not be read is never cleared by an earlier or a later PASS', () => {
    const files = ['package.json'];
    const unchecked = reviewerB('PASS', { submittedAt: '2024-12-01T02:00:00Z', editUnchecked: true });
    const earlier = reviewerB('PASS', { submittedAt: '2024-12-01T01:00:00Z' });
    const later = reviewerB('PASS', { submittedAt: '2024-12-01T04:00:00Z' });
    for (const reviews of [[unchecked, earlier], [unchecked, later], [later, unchecked], [earlier, unchecked, later]]) {
      const blocked = gate({ files, reviews: [reviewerA(), ...reviews] });
      expect(blocked.pass).toBe(false);
      expect(blocked.summary).toMatch(/Reviewer B \(gemini\)/);
    }
    const uncheckedFail = reviewerB('FAIL', { submittedAt: '2024-12-01T02:00:00Z', editUnchecked: true });
    expect(gate({ files, reviews: [reviewerA(), uncheckedFail, later] }).pass).toBe(false);
  });

  it('an old comment edited into a FAIL after a fresh PASS is dated by its edit, so the older PASS does not clear it', () => {
    const files = ['package.json'];
    const editedToFail = reviewerB('FAIL', { submittedAt: '2024-12-01T01:00:00Z', lastEditedAt: '2024-12-01T03:00:00Z' });
    const freshPass = reviewerB('PASS', { submittedAt: '2024-12-01T02:00:00Z' });
    const blocked = gate({ files, reviews: [reviewerA(), editedToFail, freshPass] });
    expect(blocked.pass).toBe(false);
    expect(blocked.summary).toMatch(/Reviewer B \(gemini\) FAIL/);
    const afterEdit = reviewerB('PASS', { submittedAt: '2024-12-01T04:00:00Z' });
    expect(gate({ files, reviews: [reviewerA(), editedToFail, freshPass, afterEdit] }).pass).toBe(true);
  });

  it('names an unplaced reviewer once, however many unplaced PASSes it posted', () => {
    const maxPass = (submittedAt: string) => reviewer({ text: `## Reviewer B (Max) — PASS @${HEAD}`, login: 'cursor[bot]', userType: 'Bot', submittedAt });
    const { summary } = gate({ files: ['package.json'], reviews: [reviewerA(), maxPass('2024-12-01T01:00:00Z'), maxPass('2024-12-01T02:00:00Z')] });
    expect(summary.match(/Reviewer B \(Max\)/g)).toHaveLength(1);
  });

  // Codex on #3468 (P2): an unplaced reviewer's fresh PASS was dropped, so its own earlier FAIL kept blocking
  // even after two known families passed. The PASS replaces that reviewer's FAIL but still earns no family credit.
  it('an unplaced reviewer\'s fresh PASS replaces its own earlier FAIL without counting as a family', () => {
    const files = ['package.json'];
    const maxFail = reviewer({ text: `## Reviewer B (Max) — FAIL @${HEAD}`, login: 'cursor[bot]', userType: 'Bot', submittedAt: '2024-12-01T01:00:00Z' });
    const maxPass = reviewer({ text: `## Reviewer B (Max) — PASS @${HEAD}`, login: 'cursor[bot]', userType: 'Bot', submittedAt: '2024-12-01T02:00:00Z' });
    expect(gate({ files, reviews: [reviewerA(), codex(), maxFail] }).pass).toBe(false);
    expect(gate({ files, reviews: [reviewerA(), codex(), maxFail, maxPass] }).pass).toBe(true);
    // Still no credit: one known family plus the unplaced PASS is not two families.
    const alone = gate({ files, reviews: [reviewerA(), maxFail, maxPass] });
    expect(alone.pass).toBe(false);
    expect(alone.summary).toMatch(/Reviewer B \(Max\) names no single model family/);
    // A FAIL after the PASS blocks again.
    const maxFailAgain = { ...maxFail, submittedAt: '2024-12-01T03:00:00Z' };
    expect(gate({ files, reviews: [reviewerA(), codex(), maxFail, maxPass, maxFailAgain] }).pass).toBe(false);
  });

  it('a Claude Shipping report from cursor[bot] is not a reviewer verdict', () => {
    const shipping = reviewer({ text: `## poteto Shipping (Claude Sonnet 5.5) — PASS @${HEAD}`, login: 'cursor[bot]', userType: 'Bot' });
    expect(gate({ files: ['package.json'], reviews: [reviewerA(), shipping] }).pass).toBe(false);
  });

  it('reads the author family from Co-Authored-By trailers', () => {
    expect(authorFamiliesFromCommits(['fix\n\nCo-Authored-By: Claude Opus 4.8 (1M context) <noreply@anthropic.com>\nCo-authored-by: ecoffie <ecoffie@users.noreply.github.com>'])).toEqual(['claude']);
    expect(authorFamiliesFromCommits(['plain commit', 'Co-authored-by: ecoffie <e@x.com>'])).toEqual([]);
    expect(authorFamiliesFromCommits(['a\n\nCo-Authored-By: Gemini 4 <x@google.com>', 'b\n\nCo-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>']).sort()).toEqual(['claude', 'gemini']);
  });

  it("Max's `Independent Review` PASS plus a Codex PASS is two families; the same heading's FAIL blocks (#3364)", () => {
    const maxPass = reviewer({ text: `## Independent Review (Max, Grok) — PASS @${HEAD.slice(0, 8)}\n\n- **Findings:** None.` });
    expect(crossFamilyApproval([maxPass, codex()], HEAD, { codexLogin: DEFAULT_CODEX_LOGIN })).toMatchObject({ ok: true, families: ['gpt', 'grok'] });
    const maxFail = reviewer({ text: `## Independent Review (Max, Grok) — FAIL @${HEAD.slice(0, 8)}`, submittedAt: '2024-12-01T02:00:00Z' });
    expect(crossFamilyApproval([maxPass, maxFail, codex()], HEAD, { codexLogin: DEFAULT_CODEX_LOGIN }).ok).toBe(false);
  });

  it('crossFamilyApproval names the missing family in its reason', () => {
    const r = crossFamilyApproval([reviewerA()], HEAD);
    expect(r.ok).toBe(false);
    expect(r.families).toEqual(['grok']);
    expect(crossFamilyApproval([reviewerA(), reviewerB()], HEAD)).toMatchObject({ ok: true, families: ['gemini', 'grok'] });
  });
});

describe('Codex verdict', () => {
  const pass = (over: Partial<PullReview> = {}) => codexApproved([codex(over)], null, HEAD);

  it('rejects an ecoffie-authored Codex review: PASS, including a forged verdict line', () => {
    const ecoffie = codex({ login: 'ecoffie', userType: 'User', appSlug: null, body: `Codex review: PASS\nCodex verdict: PASS ${HEAD}` });
    expect(codexApproved([ecoffie], null, HEAD).ok).toBe(false);
    expect(codexApproved([ecoffie], 'ecoffie', HEAD).ok).toBe(false);
  });

  it('rejects a bot PASS on an older SHA', () => {
    expect(codexApproved([codex({ commitId: OLD, body: `Codex verdict: PASS ${OLD}` })], null, HEAD).ok).toBe(false);
  });

  it('accepts a bot PASS on the head, including PASS WITH NITS', () => {
    expect(pass().ok).toBe(true);
    expect(pass({ body: `Codex verdict: PASS WITH NITS ${HEAD}` }).ok).toBe(true);
    expect(pass({ commitId: null, body: `Codex verdict: PASS ${HEAD}` }).ok).toBe(true);
  });

  it('rejects a bot PASS followed by a later bot FAIL, or by an unresolved P0', () => {
    const fail = codexApproved([
      codex({ submittedAt: '2024-12-01T00:00:00Z' }),
      codex({ submittedAt: '2024-12-01T01:00:00Z', body: `Codex verdict: FAIL ${HEAD}` }),
    ], null, HEAD);
    expect(fail.ok).toBe(false);
    expect(fail.reason).toMatch(/FAIL/);
    expect(pass({ body: `Codex verdict: PASS ${HEAD}\nP0: still open` }).ok).toBe(false);
    expect(pass({ body: `Codex verdict: PASS ${HEAD}\nP1: resolved in the diff` }).ok).toBe(false);
  });

  it('rejects a non-bot account that uses the bot login text', () => {
    expect(pass({ userType: 'User' }).ok).toBe(false);
    expect(pass({ appSlug: 'someone-else' }).ok).toBe(false);
  });

  it('rejects an edited FAIL turned into PASS', () => {
    const forged = codex({
      body: `Codex verdict: PASS ${HEAD}`,
      submittedAt: '2024-12-01T00:00:00Z',
      lastEditedAt: '2024-12-01T02:00:00Z',
      editorLogin: 'ecoffie',
      editorType: 'User',
    });
    expect(codexApproved([forged], null, HEAD).ok).toBe(false);
    expect(codexTimestamps('2024-12-01T00:00:00Z', '2024-12-01T02:00:00Z')).toEqual({ submittedAt: '2024-12-01T00:00:00Z', lastEditedAt: '2024-12-01T02:00:00Z' });
  });

  it('accepts an unedited PASS', () => {
    expect(pass({ lastEditedAt: null, editorLogin: null, editorType: null }).ok).toBe(true);
    expect(codexTimestamps('2024-12-01T00:00:00Z', '2024-12-01T00:00:00Z').lastEditedAt).toBeNull();
  });

  it('rejects a PASS edited by a non-bot, and accepts one edited by the bot', () => {
    expect(pass({ lastEditedAt: '2024-12-01T02:00:00Z', editorLogin: 'ecoffie', editorType: 'User' }).ok).toBe(false);
    expect(pass({ lastEditedAt: '2024-12-01T02:00:00Z', editorLogin: null, editorType: null }).ok).toBe(false);
    expect(pass({ lastEditedAt: '2024-12-01T02:00:00Z', editorLogin: DEFAULT_CODEX_LOGIN, editorType: 'Bot' }).ok).toBe(true);
  });

  it('a later bot P0 or P1 without a verdict line cancels an earlier PASS', () => {
    const later = codexApproved([
      codex({ submittedAt: '2024-12-01T00:00:00Z' }),
      codex({ submittedAt: '2024-12-01T01:00:00Z', body: 'P1 badge still open', commitId: HEAD }),
    ], null, HEAD);
    expect(later.ok).toBe(false);
    expect(later.reason).toMatch(/P0, P1 or P2/);
    expect(codexApproved([
      codex({ submittedAt: '2024-12-01T00:00:00Z' }),
      codex({ submittedAt: '2024-12-01T01:00:00Z', body: 'P2: a finding', commitId: HEAD }),
    ], null, HEAD).ok).toBe(false);
    expect(codexApproved([
      codex({ submittedAt: '2024-12-01T00:00:00Z' }),
      codex({ submittedAt: '2024-12-01T01:00:00Z', body: 'P3: a style nit', commitId: HEAD }),
    ], null, HEAD).ok).toBe(true);
    expect(codexApproved([
      codex({ submittedAt: '2024-12-01T00:00:00Z' }),
      codex({ submittedAt: '2024-12-01T01:00:00Z', body: 'P1 on an older commit', commitId: OLD }),
    ], null, HEAD).ok).toBe(true);
    expect(codexApproved([
      codex({ submittedAt: '2024-12-01T00:00:00Z', body: 'P1 not resolved', commitId: HEAD }),
      codex({ submittedAt: '2024-12-01T01:00:00Z' }),
    ], null, HEAD).ok).toBe(false);
    expect(pass({ body: `Codex verdict: PASS ${HEAD}\nP1 unresolved` }).ok).toBe(false);
  });

  it('untrusted evidence at the same instant as the PASS does not leave the PASS standing', () => {
    const result = codexApproved([
      codex({ submittedAt: '2024-12-01T00:00:00Z' }),
      codex({
        submittedAt: '2024-12-01T00:00:00Z',
        body: `Codex verdict: FAIL ${HEAD}`,
        lastEditedAt: '2024-12-01T02:00:00Z',
        editorLogin: 'ecoffie',
        editorType: 'User',
      }),
    ], null, HEAD);
    expect(result.ok).toBe(false);
  });

  it('a human-edited FAIL after a PASS does not leave the PASS standing', () => {
    const result = codexApproved([
      codex({ submittedAt: '2024-12-01T00:00:00Z' }),
      codex({
        submittedAt: '2024-12-01T01:00:00Z',
        body: `Codex verdict: FAIL ${HEAD}`,
        lastEditedAt: '2024-12-01T02:00:00Z',
        editorLogin: 'ecoffie',
        editorType: 'User',
      }),
    ], null, HEAD);
    expect(result.ok).toBe(false);
  });

  it('a FAIL review with unreadable edit metadata after a PASS does not leave the PASS standing', () => {
    const result = codexApproved([
      codex({ submittedAt: '2024-12-01T00:00:00Z', commitId: null }),
      codex({
        submittedAt: '2024-12-01T01:00:00Z',
        commitId: HEAD,
        body: `Codex verdict: FAIL ${HEAD}`,
        editUnchecked: true,
      }),
    ], null, HEAD);
    expect(result.ok).toBe(false);
  });

  it('a P1 comment edited by a human before the PASS still blocks', () => {
    const result = codexApproved([
      codex({
        submittedAt: '2024-12-01T00:00:00Z',
        body: 'P1: open finding',
        commitId: HEAD,
        threadResolved: false,
        lastEditedAt: '2024-12-01T00:30:00Z',
        editorLogin: 'ecoffie',
        editorType: 'User',
      }),
      codex({ submittedAt: '2024-12-01T01:00:00Z' }),
    ], null, HEAD);
    expect(result.ok).toBe(false);
  });

  it('a pre-PASS P1 review whose edit history was unreadable (editUnchecked) still blocks', () => {
    const result = codexApproved([
      codex({ submittedAt: '2024-12-01T00:00:00Z', body: 'P1: open finding', commitId: HEAD, threadResolved: false, editUnchecked: true }),
      codex({ submittedAt: '2024-12-01T01:00:00Z' }),
    ], null, HEAD);
    expect(result.ok).toBe(false);
    const nullThread = codexApproved([
      codex({ submittedAt: '2024-12-01T00:00:00Z', body: 'P0: open finding', commitId: HEAD, threadResolved: null, editUnchecked: true }),
      codex({ submittedAt: '2024-12-01T01:00:00Z' }),
    ], null, HEAD);
    expect(nullThread.ok).toBe(false);
  });

  it('a lowercase FAIL verdict line after a PASS overrides the PASS', () => {
    const result = codexApproved([
      codex({ submittedAt: '2024-12-01T00:00:00Z' }),
      codex({ submittedAt: '2024-12-01T01:00:00Z', body: `Codex verdict: fail ${HEAD}` }),
    ], null, HEAD);
    expect(result.ok).toBe(false);
    expect(result.reason).toMatch(/FAIL/);
    expect(pass({ body: `Codex verdict: pass ${HEAD}` }).ok).toBe(true);
  });

  it('an unresolved [P1] titled Preserve resolved tenant permissions blocks', () => {
    const titled = codex({ body: '[P1] Preserve resolved tenant permissions', submittedAt: '2024-12-01T01:00:00Z', threadResolved: false });
    expect(codexApproved([codex(), titled], null, HEAD).ok).toBe(false);
    expect(codexApproved([codex(), { ...titled, threadResolved: null }], null, HEAD).ok).toBe(false);
    expect(codexApproved([codex(), { ...titled, threadResolved: true }], null, HEAD).ok).toBe(true);
  });

  it('refuses any reviewer login other than the Codex bot', () => {
    expect(pass().ok).toBe(true);
    expect(codexApproved([codex()], 'github-actions[bot]', HEAD).ok).toBe(false);
  });
});

describe('codexStatus', () => {
  it('distinguishes no verdict (neutral) from a blocking item', () => {
    expect(codexStatus([], null, HEAD).state).toBe('none');
    expect(codexStatus([codex({ body: 'looks fine' })], null, HEAD).state).toBe('none');
    expect(codexStatus([codex()], null, HEAD).state).toBe('pass');
    expect(codexStatus([codex({ body: `Codex verdict: FAIL ${HEAD}` })], null, HEAD).state).toBe('fail');
    expect(codexStatus([codex({ body: 'P0: open', commitId: HEAD, threadResolved: false })], null, HEAD).state).toBe('fail');
    expect(codexStatus([codex({ body: 'P0: open', commitId: OLD, threadResolved: false })], null, HEAD).state).toBe('none');
    expect(codexStatus([codex()], 'someone-else', HEAD).state).toBe('fail');
  });
});

describe('codexStatus fails closed when no trusted verdict exists', () => {
  const edited = { lastEditedAt: '2024-12-01T02:00:00Z', editorLogin: 'ecoffie', editorType: 'User' };

  it('a native FAIL summary that is untrusted because GraphQL failed blocks (state fail, not none)', () => {
    const failing = NATIVE_SUMMARY.replace('"has_unresolved_findings":false', '"has_unresolved_findings":true');
    const unread = codex({ commitId: null, body: failing, submittedAt: '2024-12-01T13:23:42Z', lastEditedAt: '2024-12-01T13:24:53Z', editorLogin: null, editorType: null });
    const status = codexStatus([unread], null, NATIVE_SHA);
    expect(status.state).toBe('fail');
    expect(status.reason).toMatch(/FAIL/);
    expect(codexApproved([unread], null, NATIVE_SHA).ok).toBe(false);
  });

  it('an edited or unchecked Codex FAIL still blocks, and an edited body can never yield a PASS', () => {
    expect(codexStatus([codex({ body: `Codex verdict: FAIL ${HEAD}`, ...edited })], null, HEAD).state).toBe('fail');
    expect(codexStatus([codex({ body: `Codex verdict: FAIL ${HEAD}`, commitId: HEAD, editUnchecked: true })], null, HEAD).state).toBe('fail');
    const forgedPass = codex({ body: `Codex verdict: PASS ${HEAD}`, ...edited });
    expect(codexStatus([forgedPass], null, HEAD).state).toBe('fail');
    expect(codexApproved([forgedPass], null, HEAD).ok).toBe(false);
    expect(codexStatus([codex({ body: `Codex verdict: FAIL ${HEAD}`, commitId: null, ...edited }), codex({ submittedAt: '2024-12-01T03:00:00Z' })], null, HEAD).state).toBe('pass');
    expect(codexStatus([codex({ body: `Codex verdict: FAIL ${HEAD}`, commitId: HEAD, ...edited }), codex({ submittedAt: '2024-12-01T03:00:00Z' })], null, HEAD).state).toBe('fail');
    expect(codexStatus([codex({ body: `Codex verdict: FAIL ${HEAD}`, commitId: null, submittedAt: '2024-12-01T00:00:00Z' }), codex({ submittedAt: '2024-12-01T03:00:00Z' })], null, HEAD).state).toBe('pass');
  });

  it('an unresolved inline Codex comment on the head blocks with no summary, even after its text was edited', () => {
    const inline = (over: Partial<PullReview> = {}) => codex({ commitId: HEAD, body: 'looks off', threadResolved: false, ...over });
    expect(codexStatus([inline({ ...edited })], null, HEAD).state).toBe('fail');
    expect(codexStatus([inline({ editUnchecked: true, threadResolved: null })], null, HEAD).state).toBe('fail');
    expect(codexStatus([inline({ body: 'P1: open' })], null, HEAD).state).toBe('fail');
    expect(codexStatus([inline({ ...edited, threadResolved: true })], null, HEAD).state).toBe('fail');
    expect(codexStatus([inline({ threadResolved: true, body: 'resolved nit' })], null, HEAD).state).toBe('none');
    expect(codexStatus([inline({ commitId: OLD, ...edited })], null, HEAD).state).toBe('none');
  });

  it('an edited, untrusted Codex conversation comment fails closed even when it no longer holds a parseable verdict', () => {
    const wiped = codex({ commitId: null, body: 'Codex Review Summary', ...edited });
    expect(codexStatus([wiped], null, HEAD).state).toBe('fail');
    expect(codexStatus([wiped, codex({ submittedAt: '2024-12-01T01:30:00Z' })], null, HEAD).state).toBe('fail');
    expect(codexStatus([codex({ commitId: null, body: 'Codex Review Summary', lastEditedAt: '2024-12-01T02:00:00Z', editorLogin: DEFAULT_CODEX_LOGIN, editorType: 'Bot' })], null, HEAD).state).toBe('none');
    expect(codexStatus([codex({ commitId: null, body: 'Codex Review Summary', lastEditedAt: '2024-12-01T02:00:00Z', editorLogin: null, editorType: null })], null, HEAD).state).toBe('fail');
    const files = ['package.json'];
    expect(gate({ files, reviews: [reviewerA(), reviewerB(), wiped] }).pass).toBe(false);
  });

  it('an old head never wedges a new one: an old-head summary that went untrusted, or an old edited comment, is not about this head', () => {
    const failing = NATIVE_SUMMARY.replace('"has_unresolved_findings":false', '"has_unresolved_findings":true');
    const blip = (body: string) => codex({ commitId: null, body, submittedAt: '2024-12-01T13:23:42Z', lastEditedAt: '2024-12-01T13:24:53Z', editorLogin: null, editorType: null });
    // Native summary for NATIVE_SHA, GraphQL blip leaves it untrusted, but the head is HEAD.
    expect(codexStatus([blip(NATIVE_SUMMARY)], null, HEAD).state).toBe('none');
    expect(codexStatus([blip(failing)], null, HEAD).state).toBe('none');
    expect(codexStatus([blip(failing)], null, NATIVE_SHA).state).toBe('fail');
    expect(codexStatus([blip(`Codex verdict: PASS ${OLD}`)], null, HEAD).state).toBe('none');
    const humanEdited = codex({ commitId: null, body: `Codex verdict: FAIL ${OLD}`, submittedAt: '2024-12-01T00:00:00Z', ...edited });
    expect(codexStatus([humanEdited], null, HEAD).state).toBe('none');
    const files = ['package.json'];
    expect(gate({ files, reviews: [reviewerA(), reviewerB(), blip(NATIVE_SUMMARY), humanEdited, codex()] }).pass).toBe(true);
  });

  it('Reviewer A on #3468: only a FULL 40-hex sha counts as naming another commit; short hex, ids and dates do not', () => {
    const blip = (body: string) => codex({ commitId: null, body, submittedAt: '2024-12-01T13:23:42Z', lastEditedAt: '2024-12-01T13:24:53Z', editorLogin: null, editorType: null });
    // A head's own comment whose only hex is short (an abbreviated sha, a comment id, a date) is NOT "about another head": it still blocks.
    for (const body of [
      `Codex verdict: FAIL ${OLD.slice(0, 9)}`,
      'Codex verdict: FAIL see https://github.com/o/r/pull/1#issuecomment-7702978077',
      'Codex verdict: FAIL (2026-12-14, 20261214)',
      `Codex verdict: FAIL ${HEAD.slice(0, 12)}`,
    ]) {
      expect(codexStatus([blip(body)], null, HEAD).state, body).toBe('fail');
    }
    // A full sha of another commit still marks it as about that commit.
    expect(codexStatus([blip(`Codex verdict: FAIL ${OLD}`)], null, HEAD).state).toBe('none');
    // A full head sha among other full shas is about this head.
    expect(codexStatus([blip(`Codex verdict: FAIL ${OLD} ${HEAD}`)], null, HEAD).state).toBe('fail');
  });

  it('Reviewer A on #3468: an untrusted comment whose edit could not be checked is never superseded by a later PASS', () => {
    const unchecked = codex({ commitId: null, body: 'Codex Review Summary', submittedAt: '2024-12-01T00:00:00Z', editUnchecked: true });
    expect(codexStatus([unchecked, codex({ submittedAt: '2024-12-01T03:00:00Z' })], null, HEAD).state).toBe('fail');
  });

  it('an old edited comment that names no sha is superseded only by a trusted PASS on this head strictly after it', () => {
    const wiped = codex({ commitId: null, body: 'Codex Review Summary', submittedAt: '2024-12-01T00:00:00Z', ...edited });
    const passAt = (at: string) => codex({ submittedAt: at });
    expect(codexStatus([wiped, passAt('2024-12-01T03:00:00Z')], null, HEAD)).toMatchObject({ state: 'pass' });
    expect(codexStatus([wiped, passAt('2024-12-01T02:00:00Z')], null, HEAD).state).toBe('fail');
    expect(codexStatus([wiped, passAt('2024-12-01T01:00:00Z')], null, HEAD).state).toBe('fail');
    expect(codexStatus([wiped], null, HEAD).state).toBe('fail');
  });

  it('an untrusted item on the current head still blocks, even next to a later PASS', () => {
    const pass = codex({ submittedAt: '2024-12-01T05:00:00Z' });
    expect(codexStatus([codex({ commitId: HEAD, body: 'Codex Review', threadResolved: true, ...edited }), pass], null, HEAD).state).toBe('fail');
    expect(codexStatus([codex({ commitId: HEAD, body: 'Codex Review', threadResolved: true, editUnchecked: true }), pass], null, HEAD).state).toBe('fail');
    expect(codexStatus([codex({ commitId: null, body: `Codex verdict: FAIL ${HEAD}`, ...edited }), pass], null, HEAD).state).toBe('pass');
    expect(codexStatus([codex({ commitId: null, body: `see ${HEAD.slice(0, 8)} for the head`, ...edited })], null, HEAD).state).toBe('fail');
  });

  it('Codex on #3582 (P2): evaluateMergeGate stays green when an old edited conversation comment is superseded by a later trusted PASS', () => {
    const wiped = codex({ commitId: null, body: 'Codex Review Summary', submittedAt: '2024-12-01T00:00:00Z', ...edited });
    const pass = (at: string) => codex({ submittedAt: at });
    for (const files of [['docs/a.md'], ['package.json']]) {
      const both = files[0] === 'package.json' ? [reviewerA(), reviewerB()] : [];
      expect(codexStatus([wiped, pass('2024-12-01T03:00:00Z')], null, HEAD).state).toBe('pass');
      expect(gate({ files, reviews: [...both, wiped, pass('2024-12-01T03:00:00Z')] }).pass, files[0]).toBe(true);
      // Not strictly after the edit: still blocked.
      expect(gate({ files, reviews: [...both, wiped, pass('2024-12-01T02:00:00Z')] }).pass, files[0]).toBe(false);
      expect(gate({ files, reviews: [...both, wiped, pass('2024-12-01T01:00:00Z')] }).pass, files[0]).toBe(false);
      expect(gate({ files, reviews: [...both, wiped] }).pass, files[0]).toBe(false);
    }
  });

  it('Reviewer A on #3635 (P2): an old conversation comment naming a P2 on another SHA does not wedge a later head after a PASS on it', () => {
    const old = codex({ commitId: null, submittedAt: '2024-12-01T00:00:00Z', body: `P2: a finding on ${OLD}\nCodex verdict: FAIL ${OLD}` });
    const pass = codex({ submittedAt: '2024-12-01T03:00:00Z' });
    expect(codexStatus([old, pass], null, HEAD).state).toBe('pass');
    expect(gate({ reviews: [old, pass] }).pass).toBe(true);
    // A P2 in the same comment as the head's own PASS, or in a comment about this head, still blocks.
    const own = codex({ commitId: null, submittedAt: '2024-12-01T03:00:00Z', body: `P2: bad thing on ${HEAD}\nCodex verdict: PASS ${HEAD}` });
    expect(codexStatus([own], null, HEAD).state).toBe('fail');
    const aboutHead = codex({ commitId: null, submittedAt: '2024-12-01T04:00:00Z', body: `P2: bad thing on ${HEAD}` });
    expect(codexStatus([pass, aboutHead], null, HEAD).state).toBe('fail');
  });

  it('the superseded edited comment never lets an untrusted item tied to the head, or an unchecked edit, through', () => {
    const files = ['package.json'];
    const both = [reviewerA(), reviewerB()];
    const pass = codex({ submittedAt: '2024-12-01T05:00:00Z' });
    const unfinishedAt = (reviews: PullReview[]) => unfinishedReview(reviews, HEAD, null);
    // Edited by someone else, tied to the head by commit id: blocks every tier.
    const tiedToHead = codex({ commitId: HEAD, body: 'Codex Review', threadResolved: true, ...edited });
    expect(gate({ files, reviews: [...both, tiedToHead, pass] }).pass).toBe(false);
    expect(gate({ reviews: [tiedToHead, pass] }).pass).toBe(false);
    expect(unfinishedAt([tiedToHead, pass])).toMatch(/edited by someone else/);
    // An edit that could not be read has no trustworthy time, so nothing supersedes it.
    const unchecked = codex({ commitId: null, body: 'Codex Review Summary', submittedAt: '2024-12-01T00:00:00Z', editUnchecked: true });
    expect(gate({ files, reviews: [...both, unchecked, pass] }).pass).toBe(false);
    expect(unfinishedAt([unchecked, pass])).toMatch(/edited by someone else/);
    // A later item that is itself untrusted, or a later FAIL, is not a trusted PASS.
    const wiped = codex({ commitId: null, body: 'Codex Review Summary', submittedAt: '2024-12-01T00:00:00Z', ...edited });
    const editedPass = codex({ submittedAt: '2024-12-01T05:00:00Z', ...edited });
    const trustedFail = codex({ submittedAt: '2024-12-01T05:00:00Z', body: `Codex verdict: FAIL ${HEAD}` });
    expect(gate({ files, reviews: [...both, wiped, editedPass] }).pass).toBe(false);
    expect(gate({ files, reviews: [...both, wiped, trustedFail] }).pass).toBe(false);
    expect(unfinishedAt([wiped, trustedFail])).toMatch(/edited by someone else/);
    // An old edited comment that is a running summary does not outlive a later trusted PASS, but blocks without one.
    const running = codex({ commitId: null, submittedAt: '2024-12-01T00:00:00Z', body: `<!-- codex-pull-request-review-summary -->\n<!-- codex-review-state:v1 {"code_review":{"commit_sha":"${HEAD}","status":"in_progress"}} -->`, ...edited });
    expect(unfinishedAt([running])).toMatch(/edited by someone else/);
    expect(unfinishedAt([running, pass])).toBeNull();
  });

  it('with Reviewer A and B passing, each of the three paths still blocks HIGH', () => {
    const files = ['package.json'];
    const both = [reviewerA(), reviewerB()];
    const failing = NATIVE_SUMMARY.replace('"has_unresolved_findings":false', '"has_unresolved_findings":true');
    const unreadSummary = codex({ commitId: null, body: failing, submittedAt: '2024-12-01T13:23:42Z', lastEditedAt: '2024-12-01T13:24:53Z', editorLogin: null, editorType: null });
    const gateAt = (reviews: PullReview[], headSha: string) => evaluateMergeGate({ files, headSha, verify: 'success', reviews });
    const nativeBoth = [
      reviewer({ text: `## Reviewer A (Max, Grok) — PASS @${NATIVE_SHA}` }),
      reviewer({ text: `Reviewer B (gemini-4-neon) review at ${NATIVE_SHA}: PASS`, login: 'cursor[bot]', userType: 'Bot' }),
    ];
    expect(gateAt([...nativeBoth, unreadSummary], NATIVE_SHA).pass).toBe(false);
    expect(gateAt(nativeBoth, NATIVE_SHA).pass).toBe(true);
    expect(gate({ files, reviews: [...both, codex({ body: `Codex verdict: FAIL ${HEAD}`, ...edited })] }).pass).toBe(false);
    expect(gate({ files, reviews: [...both, codex({ commitId: HEAD, body: 'edited text', threadResolved: false, ...edited })] }).pass).toBe(false);
    expect(gate({ files, reviews: both }).pass).toBe(true);
  });
});

describe('native Codex summary from #1616', () => {
  const summary = (body: string, over: Partial<PullReview> = {}): PullReview => ({
    login: DEFAULT_CODEX_LOGIN,
    state: 'COMMENTED',
    commitId: null,
    submittedAt: '2024-12-01T13:23:42Z',
    body,
    userType: 'Bot',
    appSlug: 'chatgpt-codex-connector',
    lastEditedAt: '2024-12-01T13:24:53Z',
    editorLogin: 'chatgpt-codex-connector',
    editorType: 'Bot',
    ...over,
  });

  it('accepts the exact summary on its SHA, including the bot editing Running to Completed', () => {
    const result = codexApproved([summary(NATIVE_SUMMARY)], null, NATIVE_SHA);
    expect(result.ok).toBe(true);
    expect(result.reason).toMatch(/PASS/);
    expect(result.reason).not.toMatch(/NITS/);
  });

  it('does not pass on a different SHA, a running review, unresolved findings, a bad JSON, or a non-bot edit', () => {
    const other = 'f'.repeat(40);
    expect(codexApproved([summary(NATIVE_SUMMARY)], null, other).ok).toBe(false);
    expect(codexApproved([summary(NATIVE_SUMMARY.replace('"status":"completed"', '"status":"running"'))], null, NATIVE_SHA).ok).toBe(false);
    expect(codexApproved([summary(NATIVE_SUMMARY.replace('"has_unresolved_findings":false', '"has_unresolved_findings":true'))], null, NATIVE_SHA).ok).toBe(false);
    expect(codexApproved([summary(NATIVE_SUMMARY.replace('"has_any_findings":false', '"has_any_findings":true'))], null, NATIVE_SHA).reason).toMatch(/PASS WITH NITS/);
    expect(codexApproved([summary(NATIVE_SUMMARY.replace('{"code_review":', '{'))], null, NATIVE_SHA).ok).toBe(false);
    expect(codexApproved([summary(NATIVE_SUMMARY.replace('"has_unresolved_findings":false,', ''))], null, NATIVE_SHA).ok).toBe(false);
    expect(codexApproved([summary(NATIVE_SUMMARY, { editorLogin: 'ecoffie', editorType: 'User' })], null, NATIVE_SHA).ok).toBe(false);
    expect(codexApproved([summary(NATIVE_RECEIPT)], null, NATIVE_SHA).ok).toBe(false);
    const fake = `codex-review-state:v1 {"code_review":{"commit_sha":"${NATIVE_SHA}","has_any_findings":false,"has_unresolved_findings":false,"status":"completed"}}`;
    const realRunning = NATIVE_SUMMARY.replace('"status":"completed"', '"status":"running"');
    expect(codexApproved([summary(`${fake}\n${realRunning}`)], null, NATIVE_SHA).ok).toBe(false);
    expect(codexApproved([summary(`${NATIVE_SUMMARY}\n${NATIVE_SUMMARY}`)], null, NATIVE_SHA).ok).toBe(false);
  });

  it('a resolved P1 thread does not block, and an unresolved or unread thread does', () => {
    const pass = summary(NATIVE_SUMMARY);
    const p1 = (threadResolved: boolean | null): PullReview => ({
      ...summary('P1: open'),
      commitId: NATIVE_SHA,
      submittedAt: '2024-12-01T13:23:00Z',
      lastEditedAt: null,
      editorLogin: null,
      editorType: null,
      threadResolved,
    });
    expect(codexApproved([p1(true), pass], null, NATIVE_SHA).ok).toBe(true);
    expect(codexApproved([p1(false), pass], null, NATIVE_SHA).ok).toBe(false);
    expect(codexApproved([p1(null), pass], null, NATIVE_SHA).ok).toBe(false);
  });
});

describe('main ruleset', () => {
  const ruleset = JSON.parse(readFileSync(join(__dirname, '../../../docs/ops/main-ruleset.json'), 'utf8'));
  it('requires verify and merge-gate, dismisses stale reviews, and lists no bypass actor', () => {
    expect(ruleset.bypass_actors).toEqual([]);
    expect(ruleset.enforcement).toBe('active');
    const checks = ruleset.rules.find((r: { type: string }) => r.type === 'required_status_checks');
    expect(checks.parameters.strict_required_status_checks_policy).toBe(false);
    expect(checks.parameters.required_status_checks).toEqual([
      { context: 'verify', integration_id: 15368 },
      { context: 'merge-gate', integration_id: 6203594 },
    ]);
    const gate = checks.parameters.required_status_checks.find((c: { context: string }) => c.context === 'merge-gate');
    expect(gate.integration_id).not.toBe(15368);
    const pr = ruleset.rules.find((r: { type: string }) => r.type === 'pull_request');
    expect(pr.parameters.dismiss_stale_reviews_on_push).toBe(true);
    expect(pr.parameters.required_review_thread_resolution).toBe(false);
    expect(ruleset.rules.map((r: { type: string }) => r.type)).toEqual(expect.arrayContaining(['deletion', 'non_fast_forward', 'pull_request']));
  });
});

describe('unfinished requested reviews block at every tier (#3553 on 2026-12-21)', () => {
  const ask = (at: string, text = '@codex review') => reviewer({ text: `New head \`${HEAD}\`.\n\n${text}`, submittedAt: at });
  const summary = (status: string, at: string, over: Partial<PullReview> = {}) => codex({
    commitId: null,
    submittedAt: at,
    body: `<!-- codex-pull-request-review-summary -->\n<!-- codex-review-state:v1 {"code_review":{"commit_sha":"${HEAD}","has_any_findings":false,"has_unresolved_findings":false,"status":"${status}"},"security_review":{"commit_sha":null}} -->`,
    ...over,
  });
  const receipt = (at: string) => codex({ commitId: null, submittedAt: at, body: `<!-- codex-review-receipt:v1 -->\n\nCodex Review: Didn't find any major issues.\n\n**Reviewed commit:** \`${HEAD.slice(0, 10)}\`` });
  const HIGH_FILES = ['src/lib/release/merge-gate.ts'];

  it('HIGH with Grok and Gemini PASS still waits for a Codex review someone asked for', () => {
    const reviews = [ask('2025-06-21T14:43:00Z'), reviewerA('PASS', { submittedAt: '2025-06-21T15:08:00Z' }), reviewerB('PASS', { submittedAt: '2025-06-21T15:04:00Z' })];
    const r = gate({ files: HIGH_FILES, reviews });
    expect(r.pass).toBe(false);
    expect(r.summary).toMatch(/requested at 2025-06-21T14:43:00Z has not finished/);
  });

  it('the same PR passes once Codex finishes clean after the request', () => {
    const reviews = [ask('2025-06-21T14:43:00Z'), reviewerA('PASS', { submittedAt: '2025-06-21T15:08:00Z' }), reviewerB('PASS', { submittedAt: '2025-06-21T15:04:00Z' }), summary('completed', '2025-06-21T15:22:06Z')];
    expect(gate({ files: HIGH_FILES, reviews }).pass).toBe(true);
  });

  it('LOW waits too: a docs PR with an unanswered request fails, and passes after the receipt', () => {
    expect(gate({ reviews: [ask('2025-06-21T10:00:00Z')] }).pass).toBe(false);
    expect(gate({ reviews: [ask('2025-06-21T10:00:00Z'), receipt('2025-06-21T10:02:00Z')] }).pass).toBe(true);
  });

  it('#3553 shape: Codex started on ready-for-review with no request comment; its running summary blocks', () => {
    const r = gate({ reviews: [summary('in_progress', '2025-06-21T10:00:00Z')] });
    expect(r.pass).toBe(false);
    expect(r.summary).toMatch(/still running \(status in_progress\)/);
  });

  it('a result posted before the newest request does not answer it', () => {
    expect(unfinishedReview([receipt('2025-06-21T09:00:00Z'), ask('2025-06-21T10:00:00Z')], HEAD, null)).toMatch(/has not finished/);
  });

  it('a summary Codex rewrote in place after the request answers it; one rewritten by someone else does not', () => {
    const byCodex = summary('completed', '2025-06-21T09:00:00Z', { lastEditedAt: '2025-06-21T10:05:00Z', editorLogin: DEFAULT_CODEX_LOGIN, editorType: 'Bot' });
    const byOther = summary('completed', '2025-06-21T09:00:00Z', { lastEditedAt: '2025-06-21T10:05:00Z', editorLogin: 'ecoffie', editorType: 'User' });
    expect(unfinishedReview([ask('2025-06-21T10:00:00Z'), byCodex], HEAD, null)).toBeNull();
    expect(unfinishedReview([ask('2025-06-21T10:00:00Z'), byOther], HEAD, null)).toMatch(/edited by someone else/);
    // Gemini at fa1118f8: a running summary whose marker someone else removed still blocks.
    expect(unfinishedReview([codex({ commitId: null, submittedAt: '2025-06-21T10:00:05Z', lastEditedAt: '2025-06-21T10:00:10Z', editorLogin: 'ecoffie', editorType: 'User', body: 'edited' })], HEAD, null)).toMatch(/edited by someone else/);
  });

  it('a summary whose state cannot be read is not a finished review', () => {
    const broken = codex({ commitId: null, submittedAt: '2025-06-21T10:05:00Z', body: '<!-- codex-pull-request-review-summary -->\n<!-- codex-review-state:v1 {not json} -->' });
    expect(unfinishedReview([ask('2025-06-21T10:00:00Z'), broken], HEAD, null)).toMatch(/cannot be read/);
    expect(unfinishedReview([broken], HEAD, null)).toMatch(/cannot be read/);
  });

  it('only a real request counts: quoted in backticks or an email address is not one', () => {
    expect(isCodexReviewRequest('@codex review')).toBe(true);
    expect(isCodexReviewRequest('Thanks.\n\n@Codex Review please')).toBe(true);
    expect(isCodexReviewRequest('run `@codex review` once the head settles')).toBe(false);
    expect(isCodexReviewRequest('mail bot@codex review-team')).toBe(false);
    expect(unfinishedReview([ask('2025-06-21T10:00:00Z', 'Next: post `@codex review`.')], HEAD, null)).toBeNull();
  });

  // Gemini 4 Neon review of #3582 at ad6e2d9c: each input below was graded wrongly there.
  it('an edit by someone else never turns a running summary into a finished one, with or without a request', () => {
    const tampered = summary('completed', '2025-06-21T10:00:05Z', { lastEditedAt: '2025-06-21T10:00:10Z', editorLogin: 'ecoffie', editorType: 'User' });
    expect(gate({ reviews: [tampered] }).pass).toBe(false);
    expect(gate({ reviews: [ask('2025-06-21T10:00:00Z'), tampered] }).pass).toBe(false);
  });

  it('quoted or split mentions are not requests: fenced blocks, double-backtick spans, a line break', () => {
    expect(isCodexReviewRequest('Example:\n```\n@codex review\n```')).toBe(false);
    expect(isCodexReviewRequest('Example:\n~~~md\n@codex review\n~~~')).toBe(false);
    expect(isCodexReviewRequest('Comment ``@codex review`` when ready.')).toBe(false);
    expect(isCodexReviewRequest('Pinged @codex\n\nReview of the diff looks clean.')).toBe(false);
    expect(isCodexReviewRequest('```\nquoted\n```\n\n@codex review')).toBe(true);
    // Gemini at fa1118f8: nested spans, an unclosed backtick, a longer closing fence.
    expect(isCodexReviewRequest('Document ``run `foo` then @codex review`` in README')).toBe(false);
    expect(isCodexReviewRequest('Fixed `foo` in `abc1234.\n\n@codex review\n\nAlso check `bar`.')).toBe(true);
    expect(isCodexReviewRequest('~~~\n@codex review\n~~~~\n\nthanks')).toBe(false);
    // Gemini at b31a12cd: CRLF from the web form, an inline ```span```, and a fence between two paragraphs.
    expect(isCodexReviewRequest('Fixed `foo` in `abc1234.\r\n\r\n@codex review\r\n\r\nAlso check `bar`.')).toBe(true);
    expect(isCodexReviewRequest('```foo```\n\n@codex review')).toBe(true);
    expect(isCodexReviewRequest('Fixed `abc1234.\n```\ncode\n```\n@codex review\nAlso check `bar`.')).toBe(true);
  });

  it('a Codex PR review with findings on the head finishes the requested review', () => {
    const findings = codex({ state: 'COMMENTED', commitId: HEAD, submittedAt: '2025-06-21T10:02:00Z', body: '### 💡 Codex Review\n\nHere are some automated review suggestions for this pull request.' });
    expect(unfinishedReview([ask('2025-06-21T10:00:00Z'), findings], HEAD, null)).toBeNull();
    expect(unfinishedReview([ask('2025-06-21T10:00:00Z'), { ...findings, commitId: OLD }], HEAD, null)).toMatch(/has not finished/);
  });

  it('a result for an older commit, even one Codex finished after the request, does not answer it for the head', () => {
    const oldSummary = codex({
      commitId: null,
      submittedAt: '2025-06-21T10:00:00Z',
      lastEditedAt: '2025-06-21T10:05:12Z',
      editorLogin: DEFAULT_CODEX_LOGIN,
      editorType: 'Bot',
      body: `<!-- codex-pull-request-review-summary -->\n<!-- codex-review-state:v1 {"code_review":{"commit_sha":"${OLD}","has_any_findings":false,"has_unresolved_findings":false,"status":"completed"}} -->`,
    });
    expect(unfinishedReview([ask('2025-06-21T10:05:05Z'), oldSummary], HEAD, null)).toMatch(/has not finished/);
    const oldReceipt = codex({ commitId: null, submittedAt: '2025-06-21T10:06:00Z', body: `**Reviewed commit:** \`${OLD.slice(0, 10)}\`` });
    expect(unfinishedReview([ask('2025-06-21T10:05:05Z'), oldReceipt], HEAD, null)).toMatch(/has not finished/);
  });

  it('a summary still running for an older commit does not wedge a new head', () => {
    const oldRunning = codex({ commitId: null, body: `<!-- codex-pull-request-review-summary -->\n<!-- codex-review-state:v1 {"code_review":{"commit_sha":"${OLD}","has_any_findings":false,"has_unresolved_findings":false,"status":"in_progress"}} -->` });
    expect(unfinishedReview([oldRunning], HEAD, null)).toBeNull();
    expect(unfinishedReview([oldRunning], OLD, null)).toMatch(/still running/);
  });

  it('a security review still running blocks even when the code review completed', () => {
    const body = `<!-- codex-pull-request-review-summary -->\n<!-- codex-review-state:v1 {"code_review":{"commit_sha":"${HEAD}","has_any_findings":false,"has_unresolved_findings":false,"status":"completed"},"security_review":{"commit_sha":"${HEAD}","status":"in_progress"}} -->`;
    expect(unfinishedReview([codex({ commitId: null, body })], HEAD, null)).toMatch(/security review is still running/);
  });

  it('a security review still running on an older commit does not wedge a head whose code review finished', () => {
    const body = `<!-- codex-pull-request-review-summary -->\n<!-- codex-review-state:v1 {"code_review":{"commit_sha":"${HEAD}","has_any_findings":false,"has_unresolved_findings":false,"status":"completed"},"security_review":{"commit_sha":"${OLD}","status":"in_progress"}} -->`;
    const done = codex({ commitId: null, submittedAt: '2025-06-21T10:02:00Z', body });
    expect(unfinishedReview([done], HEAD, null)).toBeNull();
    expect(unfinishedReview([ask('2025-06-21T10:00:00Z'), done], HEAD, null)).toBeNull();
  });

  it('a code review still running on an older commit does not wedge a head whose security review finished', () => {
    const body = `<!-- codex-pull-request-review-summary -->\n<!-- codex-review-state:v1 {"code_review":{"commit_sha":"${OLD}","status":"in_progress"},"security_review":{"commit_sha":"${HEAD}","status":"completed"}} -->`;
    expect(unfinishedReview([codex({ commitId: null, submittedAt: '2025-06-21T10:02:00Z', body })], HEAD, null)).toBeNull();
  });

  it("Codex's own comments never count as a request", () => {
    expect(unfinishedReview([codex({ commitId: null, body: 'To review again, comment @codex review.' })], HEAD, null)).toBeNull();
  });
});

describe('a negative reviewer verdict blocks at every tier (#3537, #3577)', () => {
  // The first lines of Max's real comments, verbatim (trailing double spaces included).
  const H3537 = 'e83a7d4fcf39874756e45027e0ed6cd0c3db6b4e';
  const MAX_3537 = `## Independent review (Max)\n\n**Verdict:** NEEDS WORK  \n**Reviewed SHA:** \`${H3537}\`  \n**Merge authority tier:** MAX MERGES (docs/research only under \`docs/research/forecast-clock/\`; LOW risk, no production app/DB/billing/secret changes)\n\n### What checked out\n- Every count matches.`;
  const H3577 = 'ebfb1ebeb694db87edf346dab99a1ba14d0f4f9f';
  const MAX_3577 = `## Independent review (Max)\n\n**Verdict:** NEEDS WORK (\`${H3577}\`)\n**Tier:** MAX MERGES (documentation, LOW risk — eligible once the finding below is resolved and CI is green)\n\n### What's good\n- Cleanly removes the false claim.`;
  const maxSays = (body: string, at: string) => reviewer({ text: body, submittedAt: at });
  const docs = ['docs/research/x.md'];

  it('#3537: the gate fails on LOW/MEDIUM at the reviewed head', () => {
    const r = gate({ files: docs, headSha: H3537, reviews: [maxSays(MAX_3537, '2025-06-20T15:17:32Z')] });
    expect(r.pass).toBe(false);
    expect(r.summary).toMatch(/Reviewer A \(Max\) FAIL on e83a7d4fc/);
  });

  it('#3577: the gate fails at the reviewed head', () => {
    expect(gate({ files: docs, headSha: H3577, reviews: [maxSays(MAX_3577, '2025-06-21T19:50:31Z')] }).pass).toBe(false);
  });

  it('a later PASS from the same reviewer at the same head clears it; a new head clears it', () => {
    const pass = `## Independent review (Max)\n\n**Verdict:** PASS (\`${H3577}\`)\n\n### Notes`;
    expect(gate({ files: docs, headSha: H3577, reviews: [maxSays(MAX_3577, '2025-06-21T19:50:31Z'), maxSays(pass, '2025-06-21T20:30:00Z')] }).pass).toBe(true);
    expect(gate({ files: docs, headSha: H3577, reviews: [maxSays(pass, '2025-06-21T19:40:00Z'), maxSays(MAX_3577, '2025-06-21T19:50:31Z')] }).pass).toBe(false);
    expect(gate({ files: docs, headSha: HEAD, reviews: [maxSays(MAX_3577, '2025-06-21T19:50:31Z')] }).pass).toBe(true);
  });

  it('a verdict naming another sha, or a sha outside the header block, does not block', () => {
    const elsewhere = `## Independent review (Max)\n\n**Verdict:** NEEDS WORK\n\n### Detail\nSee \`${H3577}\` for context.`;
    expect(gate({ files: docs, headSha: H3577, reviews: [maxSays(MAX_3537, '2025-06-21T19:50:31Z')] }).pass).toBe(true);
    expect(gate({ files: docs, headSha: H3577, reviews: [maxSays(elsewhere, '2025-06-21T19:50:31Z')] }).pass).toBe(true);
  });

  it('a quoted verdict lower in a routing comment never blocks: only a reviewer heading opens a block', () => {
    const routing = `New head: \`${H3577}\`\n\n**Verdict:** NEEDS WORK was fixed in the next commit.`;
    expect(gate({ files: docs, headSha: H3577, reviews: [maxSays(routing, '2025-06-21T19:50:31Z')] }).pass).toBe(true);
  });

  // Gemini 4 Neon on #3589 at 8d706977: plausible layouts that were missed or misread.
  it('bulleted lines, commit labels, a heading with trailing context and a ### verdict heading all block', () => {
    const at = (body: string) => gate({ files: docs, headSha: H3577, reviews: [maxSays(body, '2025-06-21T19:50:31Z')] }).pass;
    expect(at(`## Independent review (Max)\n\n- **Verdict:** NEEDS WORK\n- **Reviewed SHA:** \`${H3577}\``)).toBe(false);
    expect(at(`## Independent review (Max)\n\n**Verdict:** NEEDS WORK\n**Reviewed commit:** \`${H3577}\``)).toBe(false);
    expect(at(`## Independent review (Max)\n\n**Verdict:** NEEDS WORK\n**Commit SHA:** \`${H3577}\``)).toBe(false);
    expect(at(`## Independent review (Max) — re-review\n\n**Verdict:** NEEDS WORK\n**Reviewed SHA:** \`${H3577}\``)).toBe(false);
    expect(at(`## Independent review (Max)\n\n### Verdict: NEEDS WORK\n**Reviewed SHA:** \`${H3577}\``)).toBe(false);
  });

  it('only the reviewed sha ties a verdict to the head, not a note naming the head', () => {
    const at = (body: string) => gate({ files: docs, headSha: H3577, reviews: [maxSays(body, '2025-06-21T19:50:31Z')] }).pass;
    expect(at(`## Independent review (Max)\n\n**Verdict:** NEEDS WORK (\`1111111\`)\n**Reviewed SHA:** \`1111111\` (note: head moved to \`${H3577.slice(0, 7)}\` while reviewing)`)).toBe(true);
    expect(at(`## Independent review (Max)\n\n**Verdict:** NEEDS WORK\n**Reviewed SHA:** \`1111111\`\n**Head SHA:** \`${H3577.slice(0, 7)}\` (not yet reviewed)`)).toBe(true);
    expect(at(`## Independent review (Max)\n\n**Verdict:** NEEDS WORK\n**Head SHA:** \`${H3577.slice(0, 7)}\``)).toBe(false);
  });

  // Gemini 4 Neon on #3589 at 8261f3fd.
  it('a word that starts with hex is not a sha, and an explicit Reviewed SHA beats an older sha cited on the verdict line', () => {
    const at = (body: string) => gate({ files: docs, headSha: H3577, reviews: [maxSays(body, '2025-06-21T19:50:31Z')] }).pass;
    expect(at(`## Independent review (Max)\n\n**Verdict:** NEEDS WORK — see feedback below\n**Reviewed SHA:** \`${H3577}\``)).toBe(false);
    expect(at(`## Independent review (Max)\n\n**Verdict:** NEEDS WORK — see feedback below (\`${H3577.slice(0, 7)}\`)`)).toBe(false);
    expect(at(`## Independent review (Max) — re-review\n\n**Verdict:** NEEDS WORK — P1 from \`1111111\` is still unresolved\n**Reviewed SHA:** \`${H3577}\``)).toBe(false);
  });

  // Gemini 4 Neon on #3589 at 64d42a4b.
  it('a colon after the reviewer heading is trailing context, not the end of the heading', () => {
    const at = (body: string) => gate({ files: docs, headSha: H3577, reviews: [maxSays(body, '2025-06-21T19:50:31Z')] }).pass;
    for (const v of ['CHANGES REQUESTED', 'NEEDS WORK']) {
      expect(at(`## Independent review (Reviewer B): HIGH second read\n\n**Verdict:** ${v}\n**Reviewed SHA:** \`${H3577}\``), v).toBe(false);
      expect(at(`## Reviewer B (Gemini 4 Neon): second read\n\n**Verdict:** ${v}\n**Reviewed SHA:** \`${H3577}\``), v).toBe(false);
    }
  });

  it('one negative Verdict line among several in the header block blocks, in either order', () => {
    const at = (verdicts: string, extra = '') => gate({ files: docs, headSha: H3577, reviews: [maxSays(`## Independent review (Max)\n\n${verdicts}\n**Reviewed SHA:** \`${H3577}\`${extra}`, '2025-06-21T19:50:31Z')] }).pass;
    expect(at('**Verdict:** PASS\n**Verdict:** FAIL')).toBe(false);
    expect(at('**Verdict:** FAIL\n**Verdict:** PASS')).toBe(false);
    expect(at('**Verdict:** PASS (docs)\n**Verdict:** NEEDS WORK (tests)')).toBe(false);
    expect(at('**Verdict:** PASS WITH NITS\n- **Verdict:** CHANGES REQUESTED')).toBe(false);
    const negative = maxSays(MAX_3577, '2025-06-21T19:50:31Z');
    const body = `## Independent review (Max)\n\n**Verdict:** PASS\n**Verdict:** FAIL\n**Reviewed SHA:** \`${H3577}\``;
    expect(reviewerHeaderVerdict(body, H3577)).toMatchObject({ verdict: 'FAIL', blockForm: true });
    expect(gate({ files: docs, headSha: H3577, reviews: [negative, maxSays(body, '2025-06-21T20:30:00Z')] }).pass).toBe(false);
    expect(reviewerHeaderVerdict(`## Independent review (Max)\n\n**Verdict:** PASS\n**Verdict:** PASS WITH NITS\n**Reviewed SHA:** \`${H3577}\``, H3577)).toMatchObject({ verdict: 'PASS', blockForm: true });
    expect(reviewerHeaderVerdict(`## Independent review (Max)\n\n**Verdict:** PASS\n**Verdict:** PASS once the P1 is fixed\n**Reviewed SHA:** \`${H3577}\``, H3577)).toBeNull();
  });

  it('every negative word blocks in the one-line forms too', () => {
    for (const v of ['NEEDS WORK', 'CHANGES REQUESTED', 'ISSUES FOUND', 'FAIL', 'NEEDS CHANGES']) {
      expect(gate({ files: docs, reviews: [reviewer({ text: `## Reviewer A (Max, Grok) — ${v} @${HEAD}` })] }).pass, v).toBe(false);
    }
  });

  it('a conditional or withheld block-form PASS never supersedes an earlier negative verdict (Codex P2 on #3589)', () => {
    const negative = maxSays(MAX_3577, '2025-06-21T19:50:31Z');
    const later = (line: string) => maxSays(`## Independent review (Max)\n\n**Verdict:** ${line} (\`${H3577}\`)\n\n### Notes`, '2025-06-21T20:30:00Z');
    for (const line of [
      'PASS after the blocking P1 is fixed; do not merge yet',
      'PASS once the P1 is fixed',
      'PASS with conditions',
      'PASS WITH NITS, but do not merge yet',
      'PASS - pending the fix',
      'PASS (do not merge)',
      'PASS, however a P1 remains',
    ]) {
      const body = `## Independent review (Max)\n\n**Verdict:** ${line}\n**Reviewed SHA:** \`${H3577}\`\n`;
      expect(reviewerHeaderVerdict(body, H3577), line).toBeNull();
      expect(gate({ files: docs, headSha: H3577, reviews: [negative, maxSays(body, '2025-06-21T20:30:00Z')] }).pass, line).toBe(false);
      expect(gate({ files: docs, headSha: H3577, reviews: [negative, later(line)] }).pass, `${line} (sha on the verdict line)`).toBe(false);
    }
  });

  it('an unqualified block-form PASS / PASS WITH NITS still supersedes, with formatting and sha suffixes', () => {
    const negative = maxSays(MAX_3577, '2025-06-21T19:50:31Z');
    for (const line of [
      'PASS', 'PASS WITH NITS', '**PASS**', '`PASS`', 'PASS.', 'PASS  ',
      `PASS @${H3577}`, `PASS at ${H3577}`, `PASS (${H3577})`, `PASS (\`${H3577}\`)`, `**PASS** at \`${H3577}\``, `PASS WITH NITS @${H3577.slice(0, 9)}`,
    ]) {
      const body = `## Independent review (Max)\n\n**Verdict:** ${line}\n**Reviewed SHA:** \`${H3577}\`\n`;
      expect(reviewerHeaderVerdict(body, H3577), line).toMatchObject({ verdict: 'PASS', blockForm: true });
      expect(gate({ files: docs, headSha: H3577, reviews: [negative, maxSays(body, '2025-06-21T20:30:00Z')] }).pass, line).toBe(true);
    }
  });

  it('a block-form PASS never earns family credit at HIGH', () => {
    const blockPass = reviewer({ text: `## Reviewer B (Gemini 4 Neon)\n\n**Verdict:** PASS\n**Head SHA:** \`${HEAD}\`` });
    expect(gate({ files: ['package.json'], reviews: [reviewerA(), blockPass] }).pass).toBe(false);
    expect(gate({ files: ['package.json'], reviews: [reviewerA(), reviewerB()] }).pass).toBe(true);
  });

  it('LOW/MEDIUM also block on an unresolved Codex P1 on the head, and on a Codex FAIL', () => {
    const p1 = codex({ commitId: HEAD, body: '**P1** Count is wrong.', threadResolved: false });
    expect(gate({ files: docs, reviews: [p1] }).pass).toBe(false);
    expect(gate({ files: docs, reviews: [{ ...p1, threadResolved: true }] }).pass).toBe(true);
    expect(gate({ files: docs, reviews: [codex({ body: `Codex verdict: FAIL ${HEAD}` })] }).pass).toBe(false);
    expect(reviewBlockers([], HEAD, null)).toBeNull();
  });
});

describe('a verdict the gate cannot read is named, never credited (#3590, 2026-12-21)', () => {
  // Real first lines from #3590 at head 524bef6b3: two real PASS reviews the gate could not read, so its summary said
  // only "only gpt" and nobody saw why until the owner noticed.
  const H3590 = '524bef6b34f0529c836fd4d98978dc654428eba8';
  const grok = `PASS WITH NITS @${H3590}\n\nIndependent review (Max / Grok 4.7) — PASS WITH NITS @${H3590}`;
  const neon = 'PASS WITH NITS 524bef6b3 — Independent review (Gemini 4 Neon / Antigravity) at exact head `524bef6b34f0529c836fd4d98978dc654428eba8`';
  const comment = (body: string): PullReview => ({ login: 'ecoffie', state: 'COMMENTED', commitId: null, submittedAt: '2024-12-01T00:00:00Z', userType: 'User', body });
  const pass3590 = codex({ commitId: H3590, body: `Codex verdict: PASS ${H3590}` });

  it('names both unread comments in the HIGH summary and still gives them no credit', () => {
    const r = evaluateMergeGate({ files: ['package.json'], headSha: H3590, verify: 'success', reviews: [pass3590, comment(grok), comment(neon)], codexLogin: DEFAULT_CODEX_LOGIN });
    expect(r.pass).toBe(false);
    expect(r.summary).toContain('only gpt');
    expect(r.summary).toContain(`a comment starting \`PASS WITH NITS @${H3590}\` names this head but its first line is not`);
    expect(r.summary).toContain('so it does not count');
    expect(r.summary).toContain('a comment starting `PASS WITH NITS 524bef6b3 — Independent review (Gemini 4 Neon / Antigravity)');
    expect(reviewerVerdictsOn([comment(grok), comment(neon)], H3590).verdicts).toEqual([]);
  });

  it('the reposted headers on #3590 count, and nothing is reported once they do', () => {
    const a = comment(`Independent Review (Max, Grok) — PASS WITH NITS @524bef6b\n\nReposting.`);
    const b = comment(`Reviewer B (Gemini 4 Neon) — PASS WITH NITS @${H3590}\n\nReposting.`);
    const r = evaluateMergeGate({ files: ['package.json'], headSha: H3590, verify: 'success', reviews: [pass3590, comment(grok), comment(neon), a, b], codexLogin: DEFAULT_CODEX_LOGIN });
    expect(r).toMatchObject({ pass: true });
    expect(r.summary).toContain('gemini + gpt + grok');
  });

  it('reports only a first line that names THIS head and a verdict word, and never from an unaccepted poster', () => {
    const { unread } = reviewerVerdictsOn([
      comment(`Routing note\n\nPASS @${H3590}`), // not the first line
      comment(`PASS @${OLD}`), // another head
      comment(`Looks good at ${H3590}`), // no verdict word
      { ...comment(`PASS @${H3590}`), login: 'stranger' },
    ], H3590);
    expect(unread).toEqual([]);
  });

  // Grok on #3599 at 539fdad29 (2026-12-22): a quoted line could break the Markdown summary, and builder status
  // comments read as verdicts.
  it('quotes a line safely: no backtick or double quote survives, and the cut keeps whole code points', () => {
    // The sha is outside code (a sha only inside backticks is not read); the unclosed backtick is what used to break the summary.
    const tick = `PASS WITH NITS @${H3590} — Independent review (Gemini 4 Neon) at exact head \`${H3590.slice(0, 20)}`;
    const quoted = `PASS "with nits" @${H3590}`;
    const { unread } = reviewerVerdictsOn([comment(tick), comment(quoted)], H3590);
    expect(unread).toHaveLength(2);
    for (const line of unread) expect(line).not.toMatch(/[`"]/);
    const r = evaluateMergeGate({ files: ['package.json'], headSha: H3590, verify: 'success', reviews: [pass3590, comment(tick), comment(quoted)], codexLogin: DEFAULT_CODEX_LOGIN });
    expect((r.summary.match(/`/g) ?? []).length % 2).toBe(0);
    expect(r.summary).toContain('`Reviewer A|B (<model>) — PASS|FAIL @<sha>`');
    const emoji = unreadVerdictLine(`PASS @${H3590} ${'x'.repeat(20)}${'😀'.repeat(40)}`, H3590)!;
    expect(emoji.endsWith('...')).toBe(true);
    expect(emoji).not.toMatch(/[\uD800-\uDBFF](?![\uDC00-\uDFFF])/);
  });

  it('any first line stays literal in the Markdown summary: HTML, emphasis, links and backslashes cannot escape its code span', () => {
    const nasty = [
      `PASS @${H3590} <details><summary>x`,
      `FAIL @${H3590} **bold _and_ [link](https://x.test) \\`,
      `PASS @${H3590} \`\`\` fence and " quote ${'😀'.repeat(50)}`,
    ];
    const r = evaluateMergeGate({ files: ['package.json'], headSha: H3590, verify: 'success', reviews: [pass3590, ...nasty.map(comment)], codexLogin: DEFAULT_CODEX_LOGIN });
    const ticks = (r.summary.match(/`/g) ?? []).length;
    expect(ticks % 2).toBe(0);
    // Every quoted line and every template sits in its own code span: split on backticks, odd segments are code.
    const code = r.summary.split('`').filter((_, i) => i % 2 === 1);
    expect(code.filter((c) => c === 'Reviewer A|B (<model>) — PASS|FAIL @<sha>')).toHaveLength(3);
    expect(code.filter((c) => c.startsWith('PASS @') || c.startsWith('FAIL @'))).toHaveLength(3);
  });

  it('builder status comments are not verdicts: prose pass, fail-open, code spans, and a word that looks like hex', () => {
    // Real first line of this PR's own status comment (7931918462), which Grok showed was reported.
    const real = 'Merged `origin/main` (#3592 had touched all three files) into the head. The head is now `539fdad29`. 383/383 release tests pass and self-check passes.';
    const h = '539fdad29719881e7c385ab209605631d239e4e9';
    expect(unreadVerdictLine(real, h)).toBeNull();
    expect(unreadVerdictLine('Pushed 539fdad29: fixed fail-open bug', h)).toBeNull();
    expect(unreadVerdictLine('Rebased to 539fdad29, all 383 tests pass now', h)).toBeNull();
    expect(unreadVerdictLine('Hint now says `PASS|FAIL` at 539fdad29', h)).toBeNull();
    expect(unreadVerdictLine('Addressed feedback, PASS', 'feedbac' + '0'.repeat(33))).toBeNull();
    // Real first line of this PR's status comment 7932363016 at b825e5fd3: the head sha is only in backticks.
    expect(unreadVerdictLine("Grok's FAIL at 539fdad29 is addressed in `b825e5fd3541c7ae17ede831f60a7a5ad847845f`:", 'b825e5fd3541c7ae17ede831f60a7a5ad847845f')).toBeNull();
    // #3589's other negative words are verdicts too.
    expect(unreadVerdictLine('NEEDS WORK @539fdad29', h)).toBe('NEEDS WORK @539fdad29');
    expect(unreadVerdictLine('CHANGES REQUESTED at 539fdad29', h)).toBe('CHANGES REQUESTED at 539fdad29');
  });

  it('a bare CR ends the first line, so no CR reaches the quoted code span (Neon P3 on #3599)', () => {
    const h = '539fdad29719881e7c385ab209605631d239e4e9';
    expect(unreadVerdictLine('PASS @539fdad29\r\r<details><summary>boom</summary></details>', h)).toBe('PASS @539fdad29');
    // The verdict is on the second line once CR splits, so this is not a first-line verdict.
    expect(unreadVerdictLine('Routing note\rPASS @539fdad29', h)).toBeNull();
  });
});
