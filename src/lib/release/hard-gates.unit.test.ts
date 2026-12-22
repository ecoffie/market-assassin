/**
 * The hard gates end to end, on the failures that motivated them: #3630 (stale Proof and Self-review, a body claim the
 * file contradicts), #3627 (see undraft-guard.unit.test.ts), a P2 inside PASS WITH NITS (p2-blocks.unit.test.ts) and an
 * ungrounded notice quote. Each one must turn the `merge-gate` check red and make the job exit non-zero.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { evaluateHardGates, type HardGateDeps, type HardGateInput } from './hard-gates';
import { evaluateAndPublish, type GateCheckBody, type GatePublishDeps, type GatePull } from './merge-gate-publish';
import { FIND_OPPORTUNITIES_3630, hardGatesFixtureBody } from './__fixtures__/hard-gates-fixtures';
import { noticePathsFromRegistry } from './notice-gate';
import type { ChangedFile } from './risk-tier';

const ROOT = join(__dirname, '..', '..', '..');
const NOTICE_PATHS = noticePathsFromRegistry(JSON.parse(readFileSync(join(ROOT, 'scripts/ma-skill-registry.json'), 'utf8')));
const FIXTURE_DIR = 'src/lib/chat/eval/notice-verify-fixtures';

const HEAD_3630 = 'd842e16abe95d4aa4cbdc2ac412b44dc59c5e2df';
const FIND = 'src/lib/opportunities/find-opportunities.ts';
const ACTIONS = { id: 15368, slug: 'github-actions' };
const GATE_APP = { id: 999001, slug: 'mindy-orbital' };

/** What #3630 changed, in the shapes the gates read (the patches are the lines each trap scans). */
const FILES_3630: ChangedFile[] = [
  { filename: 'src/lib/mcp/tools/competition-facts.ts', status: 'modified', patch: '@@ -1,0 +1,2 @@\n+const positive = (n: unknown) => (typeof n === \'number\' && n > 0 ? n : null);\n+export const awardRecordFacts = positive;' },
  { filename: 'src/lib/mcp/tools/competition-facts.unit.test.ts', status: 'modified', patch: '@@ -1,0 +1 @@\n+it(\'reads base_and_all_options\', () => {});' },
];

const repo: Record<string, string> = { [FIND]: FIND_OPPORTUNITIES_3630 };
const deps = (extra: Record<string, string> = {}): HardGateDeps => {
  const files = { ...repo, ...extra };
  return {
    readFile: async (p) => files[p] ?? null,
    listDir: async (p) => { const names = Object.keys(files).filter((f) => f.startsWith(`${p}/`)).map((f) => f.slice(p.length + 1)); return names.length ? names : null; },
    changedBetween: async () => null,
  };
};
const input = (over: Partial<HardGateInput> = {}): HardGateInput => ({ prNumber: 3630, headSha: HEAD_3630, body: hardGatesFixtureBody('pr-3630-body.md'), files: FILES_3630, noticePaths: NOTICE_PATHS, noticeFixtureDir: FIXTURE_DIR, ...over });

const compliantBody = (head: string, extra = '') => [
  '## Problem\n\nx\n',
  `## Proof\n\nHead: ${head}\n\n\`\`\`text\n$ npx vitest run src/lib/release\n Test Files  5 passed (5)\n      Tests  120 passed (120)\n# exit 0\n\`\`\`\n`,
  `## Self-review\n\nHead: ${head}\n\nNo known trap matched this diff (docs/agents/known-traps.md).\n`,
  extra,
].join('\n');
const DOC_FILES: ChangedFile[] = [{ filename: 'docs/x.md', status: 'modified', patch: '@@ -1 +1 @@\n-a\n+b' }];

describe('evaluateHardGates on the real #3630 body at its head d842e16ab', () => {
  it('fails Proof (no command output, no stamp), Self-review (no section) and Claims (find-opportunities.ts has an award lookup)', async () => {
    const problems = await evaluateHardGates(input(), deps());
    const text = problems.join('\n');
    expect(text).toMatch(/Proof: .*no `Head: <40-character sha>` stamp/);
    expect(text).toMatch(/Proof: .*no command with its output/);
    expect(text).toMatch(/Self-review: the PR body has no `## Self-review` section/);
    expect(text).toMatch(/Claims: .*asserts an absence about `find-opportunities\.ts`/);
  });

  it('stays failing for a stale stamp: Proof and Self-review copied from the commit before the last push', async () => {
    const older = 'e'.repeat(40);
    const problems = await evaluateHardGates(input({ body: compliantBody(older), files: DOC_FILES }), deps());
    expect(problems.filter((p) => /^Proof: .*stamped eeeeeeeee/.test(p))).toHaveLength(1);
    expect(problems.filter((p) => /^Self-review: .*stamped eeeeeeeee/.test(p))).toHaveLength(1);
  });

  it('passes a compliant body: fresh Proof and Self-review on this head, no unchecked claim', async () => {
    expect(await evaluateHardGates(input({ body: compliantBody(HEAD_3630), files: DOC_FILES }), deps())).toEqual([]);
  });

  it('fails the compliant body once the "no award lookup" sentence returns without a checked claim', async () => {
    const body = compliantBody(HEAD_3630, '`find-opportunities.ts` Coming back (reads the DB only, no award lookup)');
    expect((await evaluateHardGates(input({ body, files: DOC_FILES }), deps())).join('\n')).toMatch(/Claims: .*find-opportunities\.ts/);
  });

  it('fails a body that names a file the head does not have', async () => {
    const body = compliantBody(HEAD_3630, 'See `src/lib/nope/missing.ts`.');
    expect((await evaluateHardGates(input({ body, files: DOC_FILES }), deps())).join('\n')).toMatch(/missing\.ts.*does not exist/);
  });

  it('a gate that cannot run is a problem, never a pass (unknown is never a pass)', async () => {
    const broken: HardGateDeps = { ...deps(), readFile: async () => { throw new Error('GitHub 502'); } };
    const problems = await evaluateHardGates(input({ body: compliantBody(HEAD_3630, '`src/lib/x.ts` mentions `y`'), files: [...DOC_FILES, { filename: 'src/lib/x.ts', status: 'modified' }] }), broken);
    expect(problems.join('\n')).toMatch(/could not be checked \(GitHub 502\); unknown is never a pass/);
  });
});

describe('Principle 11 through the hard gates: an ungrounded notice quote', () => {
  const fixturePath = `${FIXTURE_DIR}/new-case.json`;
  const fixture = (mustQuote: string[]) => JSON.stringify({ id: 'new-case', notice_id: 'n', solicitation: 'S', notice_text: 'The contractor shall mow weekly.', must_quote: mustQuote, must_refuse: ['page limit'] });
  const files: ChangedFile[] = [{ filename: fixturePath, status: 'added', patch: '@@ -0,0 +1 @@\n+{}' }];

  it('fails when a must_quote is not in the notice, passes when it is', async () => {
    const bad = await evaluateHardGates(input({ body: compliantBody(HEAD_3630), files }), deps({ [fixturePath]: fixture(['The contractor shall mow weekly.', 'The contractor shall also plow snow.']) }));
    expect(bad.join('\n')).toMatch(/Notice: .*new-case\.json: must_quote not in notice_text: "The contractor shall also plow snow\."/);
    const good = await evaluateHardGates(input({ body: compliantBody(HEAD_3630), files }), deps({ [fixturePath]: fixture(['The contractor shall mow weekly.']) }));
    expect(good.filter((p) => p.startsWith('Notice:'))).toEqual([]);
  });
});

describe('merge-gate publishes the hard gates as a failed check and a non-zero exit', () => {
  const verify = { id: 1, name: 'verify', status: 'completed', conclusion: 'success', started_at: '2024-12-01T00:00:00Z', head_sha: HEAD_3630, app: ACTIONS };

  function harness(opts: { body: () => string; files?: ChangedFile[]; pulls?: () => GatePull }) {
    const posted: GateCheckBody[] = [];
    let calls = 0;
    const deps2: GatePublishDeps = {
      getPull: async () => opts.pulls?.() ?? ({ state: 'open', merged: false, head: { sha: HEAD_3630 }, labels: [], body: (calls++, opts.body()) }),
      files: async () => opts.files ?? DOC_FILES,
      reviews: async () => [],
      commitMessages: async () => ['docs: x'],
      checkRuns: async () => [verify],
      hardGates: (pr, ctx) => evaluateHardGates({ prNumber: pr, headSha: ctx.headSha, body: ctx.body, files: ctx.files, noticePaths: NOTICE_PATHS, noticeFixtureDir: FIXTURE_DIR }, deps()),
      postCheck: async (b) => { posted.push(b); },
      appId: String(GATE_APP.id),
      appSlug: GATE_APP.slug,
      now: () => new Date('2024-12-01T03:00:00Z'),
    };
    return { deps: deps2, posted };
  }

  it('a LOW docs PR with green verify and no reviewers FAILS on the #3630 body: failure conclusion, exit code 1, the problems in the summary', async () => {
    const h = harness({ body: () => hardGatesFixtureBody('pr-3630-body.md') });
    const outcome = await evaluateAndPublish(3630, h.deps);
    expect(outcome).toMatchObject({ kind: 'posted', conclusion: 'failure', code: 1 });
    expect(h.posted.map((p) => p.conclusion)).toEqual(['failure']);
    expect(h.posted[0]!.output.summary).toMatch(/Proof: /);
    expect(h.posted[0]!.output.summary).toMatch(/Self-review: /);
  });

  it('the same PR passes with a compliant body: success, exit code 0', async () => {
    const h = harness({ body: () => compliantBody(HEAD_3630) });
    expect(await evaluateAndPublish(3630, h.deps)).toMatchObject({ kind: 'posted', conclusion: 'success', code: 0 });
  });

  it('a body edit that lands mid-evaluation is re-evaluated, never published from the old text', async () => {
    let reads = 0;
    const h = harness({ body: () => { reads++; return reads <= 1 ? compliantBody(HEAD_3630) : hardGatesFixtureBody('pr-3630-body.md'); } });
    const outcome = await evaluateAndPublish(3630, h.deps);
    expect(outcome).toMatchObject({ conclusion: 'failure', code: 1 });
    expect(h.posted.map((p) => p.conclusion)).toEqual(['failure']);
  });

  it('a hard-gate dependency that rejects posts nothing and fails the job', async () => {
    const h = harness({ body: () => compliantBody(HEAD_3630) });
    h.deps.hardGates = async () => { throw new Error('GitHub 502'); };
    await expect(evaluateAndPublish(3630, h.deps)).rejects.toThrow(/502/);
    expect(h.posted).toEqual([]);
  });
});

describe('the CI entry point wires the gates in and keeps its secrets rule', () => {
  const ci = readFileSync(join(ROOT, 'scripts/release/merge-gate-ci.ts'), 'utf8');
  it('passes hardGates to evaluateAndPublish and reads the path registry from main\'s checkout', () => {
    expect(ci).toMatch(/hardGates/);
    expect(ci).toMatch(/ma-skill-registry\.json/);
    expect(ci).toMatch(/process\.exit\(/);
  });
});
