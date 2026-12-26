/** scripts/pre-push-proof.sh is only a rule if the hook and GitHub both run it, and neither can skip it. */
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { classifyRisk } from './risk-tier';

const hook = readFileSync('.githooks/pre-push', 'utf8');
const workflow = readFileSync('.github/workflows/pre-push-proof.yml', 'utf8').replace(/^\s*#.*\n/gm, '');
const job = workflow.slice(workflow.indexOf('\n  pre-push-proof:\n'), workflow.indexOf('\n  pre-push-proof-tests:\n'));
const decisionChain = readFileSync('.github/workflows/decision-chain.yml', 'utf8').replace(/^\s*#.*\n/gm, '');
const verifyJob = decisionChain.slice(decisionChain.indexOf('\n  verify:\n'), decisionChain.indexOf('\n  maps-account-prod:\n'));

describe('the proof rule is wired in', () => {
  it('stops the push before the dependency check, the queue and every long check', () => {
    const at = hook.indexOf('\nbash scripts/pre-push-proof.sh --draft\n');
    expect(at).toBeGreaterThan(0);
    for (const later of ['if [ -L node_modules ]', 'gate_slot_acquire;', 'npx tsc --noEmit']) {
      expect(hook.indexOf(later)).toBeGreaterThan(at);
    }
    expect(hook.slice(at)).toMatch(/^\nbash scripts\/pre-push-proof\.sh --draft\nproof_exit=\$\?\nif \[ "\$proof_exit" -ne 0 \]; then\n.*\n {2}exit 1\nfi\n/);
  });

  it('runs on every pull request, with nothing that could skip it', () => {
    expect(workflow).toMatch(/\non:\n {2}pull_request:\n\npermissions:/);
    expect(job).toContain('runs-on: ubuntu-latest');
    expect(job).not.toMatch(/^\s*(- )?(if|continue-on-error|needs):/m);
  });

  it("judges a pull request with main's script and full history", () => {
    expect(job).toContain('fetch-depth: 0\n');
    expect(workflow).not.toContain('--draft');
    expect(job).toMatch(/git show origin\/main:scripts\/pre-push-proof\.sh > "\$RUNNER_TEMP\/pre-push-proof\.sh"\n\s+bash "\$RUNNER_TEMP\/pre-push-proof\.sh"$/m);
  });

  it('treats a change to the script as high risk', () => {
    expect(classifyRisk(['scripts/pre-push-proof.sh']).tier).toBe('HIGH');
  });

  it("runs main's proof script inside the required verify check on every pull request", () => {
    expect(verifyJob).toContain('fetch-depth: 0\n');
    expect(verifyJob).not.toContain('--draft');
    const stepMatch = verifyJob.match(
      /- name: Pre-push proof \(main's scripts\/pre-push-proof\.sh\)\n {8}if: github\.event_name == 'pull_request'\n {8}run: \|\n {10}git show origin\/main:scripts\/pre-push-proof\.sh > "\$RUNNER_TEMP\/pre-push-proof\.sh"\n {10}bash "\$RUNNER_TEMP\/pre-push-proof\.sh"\n/,
    );
    expect(stepMatch).not.toBeNull();
    expect(verifyJob.indexOf(stepMatch![0])).toBeLessThan(verifyJob.indexOf('- run: npm ci'));
    expect(verifyJob).not.toMatch(/^\s*continue-on-error:/m);
  });
});
