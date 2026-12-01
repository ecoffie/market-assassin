/**
 * The workflow that posts merge-gate must not be able to satisfy the ruleset by its own job,
 * and it must not execute the pull request's copy of the gate.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

const root = join(__dirname, '../../..');
const workflow = readFileSync(join(root, '.github/workflows/merge-gate.yml'), 'utf8');
const script = readFileSync(join(root, 'scripts/release/merge-gate-ci.ts'), 'utf8');

describe('merge-gate workflow cannot grade itself', () => {
  it('the Actions job is not named merge-gate, and a failing verdict exits non-zero', () => {
    expect(workflow).toMatch(/name: record-merge-gate/);
    expect(workflow).not.toMatch(/^ {2}merge-gate:\s*$/m);
    expect(workflow).not.toMatch(/^\s+name: merge-gate\s*$/m);
    expect(script).toMatch(/const code = result\.pass \? 0 : 1/);
    expect(script).toMatch(/return code;/);
  });

  it('the Actions token cannot post merge-gate; the GitHub App does, and the ruleset does not accept Actions for that check', () => {
    expect(workflow).not.toMatch(/checks:\s*write/);
    expect(workflow).toMatch(/secrets\.GH_APP_PRIVATE_KEY/);
    expect(script).toMatch(/installationToken\(/);
    expect(script).not.toMatch(/GITHUB_TOKEN/);
    const ruleset = JSON.parse(readFileSync(join(root, 'docs/ops/main-ruleset.json'), 'utf8')) as { rules: Array<{ type: string; parameters?: { required_status_checks?: Array<{ context: string; integration_id: number }> } }> };
    const gate = ruleset.rules.find((r) => r.type === 'required_status_checks')!.parameters!.required_status_checks!.find((c) => c.context === 'merge-gate')!;
    expect(gate.integration_id).toBe(0);
    expect(gate.integration_id).not.toBe(15368);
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
