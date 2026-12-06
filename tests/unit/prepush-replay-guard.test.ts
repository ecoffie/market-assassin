/**
 * The pre-push gate's replay-eval mode (GATE_BASE_REF + GATE_REPLAY_EVAL=1) never applies to a real push
 * (Reviewer B on #3011: with GATE_BASE_REF=HEAD the scope and the secret scan went empty and passed).
 * The hook's 0a block runs first and needs nothing else, so this runs the real hook file.
 */
import { describe, expect, it } from 'vitest';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const HOOK = fileURLToPath(new URL('../../.githooks/pre-push', import.meta.url));
const run = (env: Record<string, string>, url: string) =>
  spawnSync('bash', [HOOK, 'origin', url], { env: { ...process.env, ...env }, input: '', encoding: 'utf8', cwd: '/' });

describe('pre-push replay-eval guard', () => {
  it('refuses a real push in replay-eval mode before doing anything else', () => {
    const r = run({ GATE_REPLAY_EVAL: '1', GATE_BASE_REF: 'HEAD' }, 'https://github.com/ecoffie/market-assassin.git');
    expect(r.status).toBe(1);
    expect(r.stdout).toContain('replay-eval mode is for the gate\'s own eval only');
  });
});
