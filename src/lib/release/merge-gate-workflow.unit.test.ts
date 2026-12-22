/**
 * The workflow that posts merge-gate must not be able to satisfy the ruleset by its own job,
 * and it must not execute the pull request's copy of the gate. It has no pull_request_target trigger
 * (startup_failure on every run since 2026-12-11); a pull request change reaches it through
 * merge-gate-on-review.yml, which only dispatches the default-branch workflow.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

const root = join(__dirname, '../../..');
const workflow = readFileSync(join(root, '.github/workflows/merge-gate.yml'), 'utf8');
const review = readFileSync(join(root, '.github/workflows/merge-gate-on-review.yml'), 'utf8');
const script = readFileSync(join(root, 'scripts/release/merge-gate-ci.ts'), 'utf8');
const publish = readFileSync(join(root, 'src/lib/release/merge-gate-publish.ts'), 'utf8');
const thread = readFileSync(join(root, 'src/lib/release/codex-thread.ts'), 'utf8');
const code = (text: string) => text.split('\n').filter((line) => !/^\s*#/.test(line)).join('\n');
const train = readFileSync(join(root, 'scripts/release/train.ts'), 'utf8');

describe('merge-gate workflow cannot grade itself', () => {
  it('the Actions job is not named merge-gate, and a failing verdict exits non-zero', () => {
    expect(workflow).toMatch(/name: record-merge-gate/);
    expect(workflow).not.toMatch(/^ {2}merge-gate:\s*$/m);
    expect(workflow).not.toMatch(/^\s+name: merge-gate\s*$/m);
    expect(publish).toMatch(/const code = result\.pass \? 0 : 1/);
    expect(script).toMatch(/return outcome\.code;/);
  });

  it('the Actions token cannot post merge-gate; the GitHub App does, and the ruleset does not accept Actions for that check', () => {
    expect(workflow).not.toMatch(/checks:\s*write/);
    expect(workflow).toMatch(/secrets\.GH_APP_PRIVATE_KEY/);
    expect(script).toMatch(/installationToken\(/);
    expect(script).not.toMatch(/GITHUB_TOKEN/);
    const ruleset = JSON.parse(readFileSync(join(root, 'docs/ops/main-ruleset.json'), 'utf8')) as { enforcement: string; rules: Array<{ type: string; parameters?: { required_status_checks?: Array<{ context: string; integration_id: number }> } }> };
    const gate = ruleset.rules.find((r) => r.type === 'required_status_checks')!.parameters!.required_status_checks!.find((c) => c.context === 'merge-gate')!;
    expect(gate.integration_id).toBe(6203594); // mindy-merge-gate, required since Eric's decision of 2026-12-21
    expect(ruleset.enforcement).toBe('active');
    expect(gate.integration_id).not.toBe(15368);
  });

  it('the App key is an environment secret, and a review only dispatches the trusted workflow', () => {
    expect(workflow).toMatch(/environment:\s*orbital-merge-gate/);
    expect(workflow).not.toMatch(/pull_request_review:/);
    expect(review).toMatch(/pull_request_review:/);
    expect(review).toMatch(/submitted/);
    expect(review).toMatch(/dismissed/);
    expect(review).toMatch(/types: \[submitted, edited, dismissed\]/);
    expect(review).toMatch(/ref=main/);
    expect(review).not.toMatch(/GH_APP_PRIVATE_KEY/);
    expect(review).not.toMatch(/checks:\s*write/);
    expect(script).toMatch(/workflow_dispatch/);
    expect(script).toMatch(/issue_comment/);
    expect(workflow).toMatch(/issue_comment:/);
    expect(workflow).toMatch(/chatgpt-codex-connector\[bot\]/);
    expect(workflow).toMatch(/cursor\[bot\]/);
    expect(workflow).toMatch(/"ecoffie"/);
    expect(workflow).not.toMatch(/pull_request_review:/);
    expect(publish).toMatch(/pull\.merged \|\| pull\.state !== 'open'/);
    expect(script).toMatch(/page=\$\{page\}/);
    expect(script).toMatch(/readCodexThread/);
    expect(thread).toMatch(/codexTimestamps\(created, updated\)/);
    expect(thread).toMatch(/pulls\/\$\{pr\}\/comments/);
  });

  it('serializes evaluations per pull request without cancelling an in-flight run', () => {
    const block = workflow.match(/concurrency:\n(?: {6}.*\n)+/)?.[0] ?? '';
    expect(block).toMatch(/cancel-in-progress: false/);
    expect(block).not.toMatch(/cancel-in-progress: true/);
    for (const key of ['github.event.issue.number', 'inputs.pr', 'workflow_run.pull_requests[0].number', 'check_run.pull_requests[0].number', 'check_suite.pull_requests[0].number', 'workflow_run.head_sha', 'check_run.head_sha', 'check_suite.head_sha']) {
      expect(block).toContain(key);
    }
    expect(block.trimEnd().match(/\|\| github\.run_id \}\}$/m)).not.toBeNull();
    expect(block).not.toContain('github.event.pull_request.number');
    expect(workflow).not.toMatch(/^concurrency:/m);
  });

  it('keeps HIGH releases outside the train even when the merge gate is green', () => {
    expect(train).toMatch(/return newestVerify\(r\.check_runs\)/);
    const trainPolicy = readFileSync(join(root, 'src/lib/release/train.ts'), 'utf8');
    expect(trainPolicy).toContain('reviewer declared HIGH: releases one at a time');
    expect(trainPolicy).not.toContain('mergeGateState');
  });

  it('runs the default-branch workflow and checks out that branch, never the pull request head', () => {
    expect(code(workflow)).not.toMatch(/pull_request_target/);
    expect(workflow).not.toMatch(/^ {2}pull_request:\s*$/m);
    expect(workflow).not.toMatch(/pull_request_review:/);
    expect(workflow).toMatch(/ref: \$\{\{ github\.event\.repository\.default_branch \}\}/);
    expect(workflow).not.toMatch(/pull_request\.head/);
    expect(workflow).toMatch(/persist-credentials: false/);
  });

  it('has no pull_request_target trigger anywhere in the gate, and the script no longer targets one', () => {
    const triggers = code(workflow).match(/^on:\n(?: {2}.*\n| {4}.*\n|\n)+/m)?.[0] ?? '';
    expect(triggers).not.toMatch(/pull_request_target/);
    expect(triggers).toMatch(/workflow_dispatch:/);
    expect(code(script.replace(/^\s*\*.*$/gm, ''))).not.toMatch(/pull_request_target/);
    expect(code(review)).not.toMatch(/pull_request_target/);
  });

  it('a pull request push, label change or edit re-runs the gate through the helper, without secrets or the PR head', () => {
    const triggers = code(review).match(/^on:\n(?: {2}.*\n| {4}.*\n)+/m)?.[0] ?? '';
    expect(triggers).toMatch(/pull_request:\n {4}types: \[opened, synchronize, reopened, labeled, unlabeled, edited, ready_for_review, converted_to_draft\]/);
    expect(triggers).toMatch(/pull_request_review:/);
    expect(review).toMatch(/inputs\[pr\]=\$\{\{ github\.event\.pull_request\.number \}\}/);
    expect(review).toMatch(/workflows\/merge-gate\.yml\/dispatches/);
    expect(review).toMatch(/ref=main/);
    expect(review).toMatch(/head\.repo\.full_name == github\.repository/);
    expect(review).not.toMatch(/actions\/checkout/);
    expect(review).not.toMatch(/secrets\./);
    expect(review).not.toMatch(/checks:\s*write/);
  });

  it('HIGH needs two model families and no owner-approval check; the gate does not read one', () => {
    expect(publish).not.toMatch(/OWNER_APPROVAL_CHECK|owner-approval/);
    expect(publish).toMatch(/authorFamiliesFromCommits/);
    expect(readFileSync(join(root, 'src/lib/release/merge-gate.ts'), 'utf8')).not.toMatch(/ownerApprovalOk/);
    expect(script).toMatch(/commitMessages/);
    expect(script).toMatch(/pulls\/\$\{pr\}\/commits/);
  });
});
