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

  it('runs the default-branch workflow and checks out that branch, never the pull request head', () => {
    expect(workflow).toMatch(/pull_request_target:/);
    expect(workflow).not.toMatch(/^ {2}pull_request:\s*$/m);
    expect(workflow).not.toMatch(/pull_request_review:/);
    expect(workflow).toMatch(/ref: \$\{\{ github\.event\.repository\.default_branch \}\}/);
    expect(workflow).not.toMatch(/pull_request\.head/);
    expect(workflow).toMatch(/persist-credentials: false/);
  });
});
