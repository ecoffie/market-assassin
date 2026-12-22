import { readFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { chmodSync, mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { requiredChecksFromRuleset, runUndraftGuard, undraftComment, undraftDecision, type RequiredCheck, type UndraftPull, type UndraftRun, type UndraftRunDeps } from './undraft-guard';

const ROOT = join(__dirname, '..', '..', '..');
const read = (p: string) => readFileSync(join(ROOT, p), 'utf8');
const code = (yml: string) => yml.replace(/^\s*#.*$/gm, '');

const REQUIRED = requiredChecksFromRuleset(JSON.parse(read('docs/ops/main-ruleset.json')));
/** #3627's head when it left draft with Codex's P1 open (check runs read from GitHub: merge-gate `failure`, verify green). */
const HEAD_3627 = 'fbb5dd80a1c22458e6594e24b6708481cc1e828e';
const ACTIONS = 15368;
const GATE_APP = 6203594;

let nextId = 1;
const run = (name: string, conclusion: string | null, over: Partial<UndraftRun> = {}): UndraftRun => ({
  id: nextId++, name, status: conclusion === null ? 'in_progress' : 'completed', conclusion,
  started_at: `2024-12-22T10:00:${String(nextId).padStart(2, '0')}Z`, app: { id: name === 'merge-gate' ? GATE_APP : ACTIONS }, ...over,
});

describe('undraft guard: a pull request leaves draft only when every required check is green on its head', () => {
  it('the required checks come from the main ruleset (verify from Actions, merge-gate from the gate app)', () => {
    expect(REQUIRED).toEqual([{ context: 'verify', integration_id: ACTIONS }, { context: 'merge-gate', integration_id: GATE_APP }]);
  });

  it('#3627: left draft at fbb5dd80 with merge-gate red (Codex P1) -> must go back to draft, at once', () => {
    const d = undraftDecision({ isDraft: false, headSha: HEAD_3627, required: REQUIRED, runs: [run('verify', 'success'), run('merge-gate', 'failure')] });
    expect(d).toMatchObject({ action: 'redraft', blocking: 'red' });
    expect(d.reasons).toEqual(['merge-gate is failure']);
  });

  it('green on both required checks stays ready', () => {
    expect(undraftDecision({ isDraft: false, headSha: HEAD_3627, required: REQUIRED, runs: [run('verify', 'success'), run('merge-gate', 'success')] }).action).toBe('none');
  });

  it('every non-success is not green: failure, cancelled, timed_out, action_required, running, never reported', () => {
    for (const conclusion of ['failure', 'cancelled', 'timed_out', 'action_required', 'stale', null]) {
      const d = undraftDecision({ isDraft: false, headSha: HEAD_3627, required: REQUIRED, runs: [run('verify', conclusion), run('merge-gate', 'success')] });
      expect(d.action, String(conclusion)).toBe('redraft');
    }
    expect(undraftDecision({ isDraft: false, headSha: HEAD_3627, required: REQUIRED, runs: [run('verify', 'success')] })).toMatchObject({ action: 'redraft', blocking: 'pending' });
  });

  it('the newest run decides: a green run from before a re-run that is still queued does not count (trap T7)', () => {
    const old = run('verify', 'success', { started_at: '2024-12-22T09:00:00Z' });
    const rerun = run('verify', null, { started_at: '2024-12-22T11:00:00Z', status: 'queued' });
    const d = undraftDecision({ isDraft: false, headSha: HEAD_3627, required: REQUIRED, runs: [old, rerun, run('merge-gate', 'success')] });
    expect(d).toMatchObject({ action: 'redraft', blocking: 'pending' });
  });

  it('Reviewer A on #3635 (P2): a queued re-run with started_at null still beats an older completed success', () => {
    const old = run('verify', 'success', { started_at: '2024-12-22T09:00:00Z' });
    const queued = run('verify', null, { started_at: null, status: 'queued' });
    expect(queued.id).toBeGreaterThan(old.id);
    for (const runs of [[old, queued], [queued, old]]) {
      expect(undraftDecision({ isDraft: false, headSha: HEAD_3627, required: REQUIRED, runs: [...runs, run('merge-gate', 'success')] })).toMatchObject({ action: 'redraft', blocking: 'pending' });
    }
  });

  it('a skipped run from a duplicate trigger is not a verdict, in either direction', () => {
    const real = run('verify', 'success', { started_at: '2024-12-22T09:00:00Z' });
    const skipped = run('verify', 'skipped', { started_at: '2024-12-22T12:00:00Z' });
    expect(undraftDecision({ isDraft: false, headSha: HEAD_3627, required: REQUIRED, runs: [real, skipped, run('merge-gate', 'success')] }).action).toBe('none');
    expect(undraftDecision({ isDraft: false, headSha: HEAD_3627, required: REQUIRED, runs: [skipped, run('merge-gate', 'success')] }).action).toBe('redraft');
  });

  it('a check named like a required one from another app does not count', () => {
    const impostor = run('merge-gate', 'success', { app: { id: ACTIONS, slug: 'github-actions' } });
    expect(undraftDecision({ isDraft: false, headSha: HEAD_3627, required: REQUIRED, runs: [run('verify', 'success'), impostor] }).action).toBe('redraft');
  });

  it('no readable required checks is a redraft, never a pass; a draft is nobody\'s business', () => {
    expect(undraftDecision({ isDraft: false, headSha: HEAD_3627, required: [], runs: [] }).action).toBe('redraft');
    expect(undraftDecision({ isDraft: true, headSha: HEAD_3627, required: REQUIRED, runs: [] }).action).toBe('none');
  });

  it('the comment names the head and why', () => {
    expect(undraftComment(HEAD_3627, ['merge-gate is failure'])).toMatch(new RegExp(`${HEAD_3627}.*merge-gate is failure`));
  });
});

describe('runUndraftGuard: the loop the workflow runs', () => {
  function harness(opts: { pull?: Partial<UndraftPull>; runs: UndraftRun[] | (() => UndraftRun[]); required?: RequiredCheck[]; maxWaitMs?: number; failConvert?: boolean }) {
    const events: string[] = [];
    let clock = 0;
    const pull: UndraftPull = { draft: false, state: 'open', merged: false, head: { sha: HEAD_3627 }, node_id: 'PR_node', ...opts.pull };
    const deps: UndraftRunDeps = {
      getPull: async () => pull,
      checkRuns: async () => (typeof opts.runs === 'function' ? opts.runs() : opts.runs),
      required: opts.required ?? REQUIRED,
      convertToDraft: async (id) => { if (opts.failConvert) throw new Error('HTTP 403'); events.push(`convert:${id}`); },
      comment: async (b) => { events.push(`comment:${b.split('\n')[0]!.slice(0, 40)}`); },
      sleep: async (ms) => { clock += ms; events.push(`sleep:${ms}`); },
      now: () => clock,
      maxWaitMs: opts.maxWaitMs ?? 120_000,
      pollMs: 30_000,
      log: () => undefined,
    };
    return { deps, events };
  }

  it('#3627: converts to draft and comments at once when merge-gate is red, without waiting', async () => {
    const h = harness({ runs: [run('verify', 'success'), run('merge-gate', 'failure')] });
    expect(await runUndraftGuard(h.deps)).toBe('returned_to_draft');
    expect(h.events.filter((e) => e.startsWith('sleep'))).toEqual([]);
    expect(h.events[0]).toBe('convert:PR_node');
    expect(h.events[1]).toMatch(/^comment:Returned to draft/);
  });

  it('green leaves the pull request ready and touches nothing', async () => {
    const h = harness({ runs: [run('verify', 'success'), run('merge-gate', 'success')] });
    expect(await runUndraftGuard(h.deps)).toBe('green');
    expect(h.events).toEqual([]);
  });

  it('a required check still running gets time to finish, then the PR stays ready when it passes', async () => {
    let polls = 0;
    const h = harness({ runs: () => (++polls < 3 ? [run('verify', null), run('merge-gate', 'success')] : [run('verify', 'success'), run('merge-gate', 'success')]) });
    expect(await runUndraftGuard(h.deps)).toBe('green');
    expect(h.events).toEqual(['sleep:30000', 'sleep:30000']);
  });

  it('a check that never finishes sends the pull request back after maxWaitMs', async () => {
    const h = harness({ runs: [run('verify', null), run('merge-gate', 'success')], maxWaitMs: 90_000 });
    expect(await runUndraftGuard(h.deps)).toBe('returned_to_draft');
    expect(h.events.filter((e) => e.startsWith('sleep'))).toHaveLength(3);
    expect(h.events).toContain('convert:PR_node');
  });

  it('a check that turns red while waiting is converted at once', async () => {
    let polls = 0;
    const h = harness({ runs: () => (++polls < 2 ? [run('verify', null), run('merge-gate', 'success')] : [run('verify', 'failure'), run('merge-gate', 'success')]) });
    expect(await runUndraftGuard(h.deps)).toBe('returned_to_draft');
    expect(h.events.filter((e) => e.startsWith('sleep'))).toHaveLength(1);
  });

  it('a draft, a closed or a merged pull request is not this guard\'s business', async () => {
    for (const pull of [{ draft: true }, { state: 'closed' }, { merged: true }]) {
      const h = harness({ pull, runs: [run('merge-gate', 'failure')] });
      expect(await runUndraftGuard(h.deps)).toBe('not_applicable');
      expect(h.events).toEqual([]);
    }
  });

  it('a failure to convert rejects: the job fails, it is never read as a pass', async () => {
    const h = harness({ runs: [run('merge-gate', 'failure')], failConvert: true });
    await expect(runUndraftGuard(h.deps)).rejects.toThrow('HTTP 403');
  });
});

describe('the undraft guard is wired in the hook and the workflows, not in a sentence', () => {
  const onReview = read('.github/workflows/merge-gate-on-review.yml');
  const guard = read('.github/workflows/undraft-guard.yml');

  it('ready_for_review starts undraft-guard.yml on main from the secret-less helper workflow', () => {
    expect(code(onReview)).toMatch(/ready_for_review/);
    expect(code(onReview)).toMatch(/github\.event\.action == 'ready_for_review'/);
    expect(code(onReview)).toMatch(/workflows\/undraft-guard\.yml\/dispatches/);
    expect(code(onReview)).toMatch(/ref=main/);
    expect(code(onReview)).not.toMatch(/actions\/checkout/);
    expect(code(onReview)).not.toMatch(/secrets\./);
  });

  it('a pull request opened or reopened as ready (not a draft) is guarded too, not only ready_for_review (Reviewer B on #3635)', () => {
    expect(code(onReview)).toMatch(/github\.event\.action == 'opened'/);
    expect(code(onReview)).toMatch(/!github\.event\.pull_request\.draft/);
  });

  it('undraft-guard.yml runs main\'s code, never the pull request\'s, with only the permissions it needs', () => {
    const c = code(guard);
    expect(c).toMatch(/workflow_dispatch:/);
    expect(c).not.toMatch(/^\s*pull_request/m);
    expect(c).toMatch(/ref: \$\{\{ github\.event\.repository\.default_branch \}\}/);
    expect(c).toMatch(/pull-requests: write/);
    expect(c).toMatch(/checks: read/);
    expect(c).not.toMatch(/secrets\./);
    expect(c).not.toMatch(/head\.sha|head\.ref|refs\/pull/);
    expect(c).toMatch(/scripts\/release\/undraft-guard\.ts/);
    expect(c).toMatch(/cancel-in-progress: false/);
  });

  it('the main ruleset still requires merge-gate and verify, the checks the guard reads', () => {
    expect(REQUIRED.map((r) => r.context).sort()).toEqual(['merge-gate', 'verify']);
  });

  it('the CLI converts through the GraphQL mutation and exits non-zero when it returned the PR to draft', () => {
    const cli = read('scripts/release/undraft-guard.ts');
    expect(cli).toMatch(/convertPullRequestToDraft/);
    expect(cli).toMatch(/outcome === 'returned_to_draft' \? 1 : 0/);
  });

  describe('the Cursor hook (.cursor/hooks/guard-undraft.sh)', () => {
    const hook = join(ROOT, '.cursor/hooks/guard-undraft.sh');
    it('is registered for beforeShellExecution', () => {
      const hooks = JSON.parse(read('.cursor/hooks.json')) as { hooks: Record<string, Array<{ command: string }>> };
      expect(hooks.hooks.beforeShellExecution?.map((h) => h.command)).toContain('.cursor/hooks/guard-undraft.sh');
    });

    function runHook(command: string, checkExit: number | null) {
      const dir = mkdtempSync(join(tmpdir(), 'undraft-hook-'));
      const bin = join(dir, 'bin');
      mkdirSync(bin);
      const stub = (name: string, script: string) => { writeFileSync(join(bin, name), `#!/bin/bash\n${script}\n`); chmodSync(join(bin, name), 0o755); };
      stub('npx', checkExit === null ? 'echo "npx must not run" >&2; exit 99' : `echo "check $* #3627 must stay in draft at fbb5dd80a: merge-gate is failure"; exit ${checkExit}`);
      stub('gh', 'echo 3627');
      const r = spawnSync('bash', [hook], { input: JSON.stringify({ command, cwd: ROOT }), encoding: 'utf8', env: { ...process.env, PATH: `${bin}:${process.env.PATH}` }, cwd: ROOT });
      return { code: r.status, out: r.stdout.trim() };
    }

    it('denies `gh pr ready` while the check says the head is not green (exit 2, reason shown)', () => {
      const r = runHook('gh pr ready 3627', 10);
      expect(r.code).toBe(2);
      expect(JSON.parse(r.out)).toMatchObject({ permission: 'deny' });
      expect(r.out).toMatch(/merge-gate is failure/);
    });

    it('denies a bare `gh pr ready` the same way (the PR is the current branch\'s)', () => {
      expect(runHook('gh pr ready', 10).code).toBe(2);
      expect(runHook('cd x && gh pr ready --repo a/b 3627', 10).code).toBe(2);
    });

    it('reads the PR from a URL and from --repo options, and judges every `gh pr ready` in a chain (Reviewer A on #3635)', () => {
      const url = runHook('gh pr ready https://github.com/ecoffie/market-assassin/pull/3635', 10);
      expect(url.code).toBe(2);
      expect(url.out).toMatch(/--check 3635/);
      expect(runHook('gh pr ready --repo ecoffie/market-assassin 3635', 10).out).toMatch(/--check 3635/);
      const chained = runHook('gh pr ready 3635 --undo && gh pr ready 3636', 10);
      expect(chained.code).toBe(2);
      expect(chained.out).toMatch(/--check 3636/);
      expect(runHook('gh pr ready 3635 --undo && gh pr ready 3636 --undo', null).code).toBe(0);
      expect(runHook('gh pr ready 3635 --undo; echo done', null).code).toBe(0);
    });

    it('denies a `gh pr ready` whose pull request it cannot identify instead of letting it through', () => {
      const dir = mkdtempSync(join(tmpdir(), 'undraft-hook-'));
      const bin = join(dir, 'bin');
      mkdirSync(bin);
      writeFileSync(join(bin, 'gh'), '#!/bin/bash\nexit 1\n');
      chmodSync(join(bin, 'gh'), 0o755);
      const r = spawnSync('bash', [hook], { input: JSON.stringify({ command: 'gh pr ready' }), encoding: 'utf8', env: { ...process.env, PATH: `${bin}:${process.env.PATH}` }, cwd: ROOT });
      expect(r.status).toBe(2);
      expect(r.stdout).toMatch(/Could not tell which pull request/);
    });

    it('denies undrafting through GraphQL, which would skip the check', () => {
      expect(runHook('gh api graphql -f query="mutation { markPullRequestReadyForReview(input:{pullRequestId:\\"x\\"}) { clientMutationId } }"', null).code).toBe(2);
    });

    it('allows `gh pr ready` when the head is green', () => {
      const r = runHook('gh pr ready 3627', 0);
      expect(r.code).toBe(0);
      expect(JSON.parse(r.out)).toEqual({ permission: 'allow' });
    });

    it('Reviewer A on #3635 (P2): a missing tsx (exit 1 from npx) and a tooling-less checkout fail open, only exit 10 denies', () => {
      expect(runHook('gh pr ready 3627', 1).code).toBe(0);
      expect(runHook('gh pr ready 3627', 10).code).toBe(2);
      const dir = mkdtempSync(join(tmpdir(), 'undraft-nodeps-'));
      spawnSync('git', ['init', '-q', dir]);
      const bin = join(dir, '..', `bin-${Date.now()}`);
      mkdirSync(bin);
      for (const [name, script] of [['npx', 'echo "would deny"; exit 10'], ['gh', 'echo 3627']] as const) { writeFileSync(join(bin, name), `#!/bin/bash\n${script}\n`); chmodSync(join(bin, name), 0o755); }
      // Run from the real repo, but the hook input says the command runs in a checkout with no node_modules: the cwd field decides.
      const r = spawnSync('bash', [hook], { input: JSON.stringify({ command: 'gh pr ready 3627', cwd: dir }), encoding: 'utf8', env: { ...process.env, PATH: `${bin}:${process.env.PATH}` }, cwd: ROOT });
      expect(r.status).toBe(0);
      expect(JSON.parse(r.stdout)).toEqual({ permission: 'allow' });
    });

    it('the CLI exits 10 for "stays in draft", not 1 (which npx uses for a missing module)', () => {
      const src = read('scripts/release/undraft-guard.ts');
      expect(src).toMatch(/const STAYS_IN_DRAFT = 10;/);
      expect(src).toMatch(/return STAYS_IN_DRAFT;/);
    });

    it('fails open on its own errors (exit 3), and never runs the check for other commands or --undo', () => {
      expect(runHook('gh pr ready 3627', 3).code).toBe(0);
      for (const c of ['ls -la', 'git push origin HEAD', 'gh pr view 3627', 'gh pr ready 3627 --undo', 'echo "pr ready"']) {
        const r = runHook(c, null);
        expect(r.code, c).toBe(0);
        expect(JSON.parse(r.out), c).toEqual({ permission: 'allow' });
      }
    });

    it('answers allow for input that is not JSON', () => {
      const r = spawnSync('bash', [hook], { input: 'not json gh pr ready', encoding: 'utf8', cwd: ROOT });
      expect(r.status).toBe(0);
      expect(JSON.parse(r.stdout)).toEqual({ permission: 'allow' });
    });
  });
});
