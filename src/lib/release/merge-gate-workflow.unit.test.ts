/**
 * The workflow that posts merge-gate must not be able to satisfy the ruleset by its own job,
 * and it must not execute the pull request's copy of the gate.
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
    expect(gate.integration_id).toBe(0);
    expect(ruleset.enforcement).toBe('disabled');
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
    for (const key of ['github.event.pull_request.number', 'github.event.issue.number', 'inputs.pr', 'workflow_run.pull_requests[0].number', 'check_run.pull_requests[0].number', 'check_suite.pull_requests[0].number', 'workflow_run.head_sha', 'check_run.head_sha', 'check_suite.head_sha']) {
      expect(block).toContain(key);
    }
    expect(block.trimEnd().match(/\|\| github\.run_id \}\}$/m)).not.toBeNull();
    expect(workflow).not.toMatch(/^concurrency:/m);
  });

  it('keeps HIGH releases outside the train even when the owner gate is green', () => {
    expect(train).toMatch(/return newestVerify\(r\.check_runs\)/);
    const trainPolicy = readFileSync(join(root, 'src/lib/release/train.ts'), 'utf8');
    expect(trainPolicy).toContain('reviewer declared HIGH: releases one at a time');
    expect(trainPolicy).not.toContain('mergeGateState');
  });

  it('runs the default-branch workflow and checks out that branch, never the pull request head', () => {
    expect(workflow).toMatch(/pull_request_target:/);
    expect(workflow).not.toMatch(/^ {2}pull_request:\s*$/m);
    expect(workflow).not.toMatch(/pull_request_review:/);
    expect(workflow).toMatch(/ref: \$\{\{ github\.event\.repository\.default_branch \}\}/);
    expect(workflow).not.toMatch(/pull_request\.head/);
    expect(workflow).toMatch(/persist-credentials: false/);
  });
});
