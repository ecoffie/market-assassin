import { spawnSync } from 'node:child_process';
import {
  chmodSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, statSync, symlinkSync, writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it, vi } from 'vitest';

const git = vi.hoisted(() => ({ override: null as null | ((args: string[]) => Buffer) }));

vi.mock('node:child_process', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:child_process')>();
  return {
    ...actual,
    execFileSync: (...call: Parameters<typeof actual.execFileSync>) => {
      const [file, args] = call;
      if (git.override && file === 'git') return git.override(args as string[]);
      return actual.execFileSync(...call);
    },
  };
});

import {
  buildExactAwardPlan, loadPrivatePlan, requireMergedScript, writePrivateBackup,
// @ts-expect-error — production CLI module is plain JavaScript
} from '../../../scripts/backfill-recompete-followon-naics.mjs';

const SCRIPT_PATH = fileURLToPath(new URL('../../../scripts/backfill-recompete-followon-naics.mjs', import.meta.url));
const APPROVED_PLAN_HASH = 'ec47d68b61c8a829e8cabcc7bd390008c23659e1e95f381b7a6678394d1b8737';
const ORACLE = 'USAspending award detail';
const BAD_NAICS = '[object Object]';

type Target = { contract_id: string; award_id: string };
type Lookup = Target & { status: string; source: string; code: string | null };

const targets: Target[] = Array.from({ length: 776 }, (_, index) => {
  const awardId = 'P' + String(index).padStart(5, '0');
  return { award_id: awardId, contract_id: `CONT_AWD_${awardId}_9700_-NONE-_-NONE-` };
});
const lookups: Lookup[] = targets.map((target, index) => ({
  ...target,
  status: index < 774 ? 'verified_code' : 'no_usable_match',
  source: ORACLE,
  code: '541611',
}));

const withTarget = (index: number, patch: Record<string, unknown>) =>
  targets.map((target, i) => (i === index ? { ...target, ...patch } : target));
const withLookup = (index: number, patch: Record<string, unknown>) =>
  lookups.map((lookup, i) => (i === index ? { ...lookup, ...patch } : lookup));

const scratch: string[] = [];

function privateDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'naics-backfill-'));
  chmodSync(dir, 0o700);
  scratch.push(dir);
  return dir;
}

function writePlanFiles(dir: string, mode = 0o600) {
  const targetsFile = join(dir, 'targets.json');
  const lookupsFile = join(dir, 'lookups.jsonl');
  writeFileSync(targetsFile, JSON.stringify(targets), { mode });
  writeFileSync(lookupsFile, lookups.map(row => JSON.stringify(row)).join('\n') + '\n', { mode });
  chmodSync(targetsFile, mode);
  chmodSync(lookupsFile, mode);
}

function runCli(args: string[]) {
  const env = { ...process.env };
  delete env.DATABASE_URL;
  const result = spawnSync(process.execPath, [SCRIPT_PATH, ...args], { encoding: 'utf8', env, timeout: 60_000 });
  return { status: result.status, stdout: result.stdout, stderr: result.stderr };
}

afterEach(() => {
  git.override = null;
  vi.useRealTimers();
  for (const dir of scratch.splice(0)) rmSync(dir, { recursive: true, force: true });
});

describe('buildExactAwardPlan input validation', () => {
  it('rejects a contract_id that is not a USAspending CONT_AWD/CONT_IDV key', () => {
    for (const contract_id of ['P00000', 'CONT_XYZ_P00000', 'CONT_AWD_', 'CONT_AWD_bad id', 'CONT_AWD_P0;DROP']) {
      const badTargets = withTarget(0, { contract_id });
      const badLookups = withLookup(0, { contract_id });
      expect(() => buildExactAwardPlan(badTargets, badLookups), contract_id)
        .toThrow('Stored award identity does not match its evidence');
    }
  });

  it('rejects an award_id with characters outside letters, digits and hyphen', () => {
    for (const award_id of ['', 'P 00000', "P'00000", 'P00000;', 'P_00000']) {
      expect(() => buildExactAwardPlan(withTarget(0, { award_id }), withLookup(0, { award_id })), award_id)
        .toThrow('Stored award identity does not match its evidence');
    }
  });

  it('rejects an award_id that the evidence does not repeat exactly', () => {
    expect(() => buildExactAwardPlan(targets, withLookup(0, { award_id: 'P99999' })))
      .toThrow('Stored award identity does not match its evidence');
  });

  it('requires string contract_id and award_id; null and undefined are not the words "null"/"undefined"', () => {
    for (const missing of [null, undefined, 0, {}, ['P00000']]) {
      // The regex alone would coerce null to "null" and accept it as an award id.
      expect(() => buildExactAwardPlan(withTarget(0, { award_id: missing }), withLookup(0, { award_id: missing })))
        .toThrow('Stored award identity does not match its evidence');
      expect(() => buildExactAwardPlan(withTarget(0, { contract_id: missing }), withLookup(0, { contract_id: missing })))
        .toThrow();
    }
  });

  it('rejects a verified_code whose NAICS is not a six-digit code starting 1-9', () => {
    for (const code of ['054161', '54161', '5416111', '54161A', '', ' 541611', 541611, null, undefined, {}]) {
      expect(() => buildExactAwardPlan(targets, withLookup(0, { code })), String(code))
        .toThrow('Unusable or unfinished USAspending evidence');
    }
  });

  it('rejects a verified_code from any source except the award-detail oracle', () => {
    for (const source of ['USAspending subaward', 'SAM.gov', 'usaspending award detail', '', null, undefined]) {
      expect(() => buildExactAwardPlan(targets, withLookup(0, { source })), String(source))
        .toThrow('Unusable or unfinished USAspending evidence');
    }
  });

  it('rejects statuses that are not final', () => {
    for (const status of ['unavailable', 'pending', 'error', '', undefined]) {
      expect(() => buildExactAwardPlan(targets, withLookup(0, { status })), String(status))
        .toThrow('Unusable or unfinished USAspending evidence');
    }
  });

  it('resolves conflicting_code and no_usable_match to a null code, never to a conflicting value', () => {
    const plan = buildExactAwardPlan(targets, withLookup(0, { status: 'conflicting_code', code: '541611', source: 'anything' }));
    const conflicted = plan.rows.find((row: Target) => row.contract_id === targets[0].contract_id);
    expect(conflicted).toEqual({
      contract_id: targets[0].contract_id,
      award_id: targets[0].award_id,
      status: 'conflicting_code',
      code: null,
      source: ORACLE,
    });
    const unmatched = plan.rows.find((row: Target) => row.contract_id === targets[775].contract_id);
    expect(unmatched).toMatchObject({ status: 'no_usable_match', code: null, source: ORACLE });
    expect(plan.rows.filter((row: { code: string | null }) => row.code === null)).toHaveLength(3);
    expect(plan.hash).not.toBe(buildExactAwardPlan(targets, lookups).hash);
  });

  it('requires exactly 776 unique targets and lookups', () => {
    expect(() => buildExactAwardPlan(targets.slice(1), lookups)).toThrow('Expected exactly 776');
    expect(() => buildExactAwardPlan(targets, lookups.slice(1))).toThrow('Expected exactly 776');
    expect(() => buildExactAwardPlan('nope', lookups)).toThrow('Expected exactly 776');
    expect(() => buildExactAwardPlan([...targets.slice(1), targets[1]], lookups)).toThrow('Duplicate repair IDs');
  });
});

describe('loadPrivatePlan', () => {
  it('loads a plan from a private directory outside every worktree', () => {
    const dir = privateDir();
    writePlanFiles(dir);
    const loaded = loadPrivatePlan(dir);
    expect(loaded.dir).toBe(realpathSync(dir));
    expect(loaded.plan.rows).toHaveLength(776);
    expect(loaded.plan.hash).toBe(buildExactAwardPlan(targets, lookups).hash);
  });

  it('requires an absolute directory', () => {
    for (const bad of [undefined, '', 'relative/plan-dir', '.']) {
      expect(() => loadPrivatePlan(bad)).toThrow('Supply an absolute --plan-dir');
    }
  });

  it('refuses a directory inside this repository worktree', () => {
    const inside = join(fileURLToPath(new URL('../../../', import.meta.url)), 'scripts');
    expect(() => loadPrivatePlan(inside)).toThrow('Plan directory must be private and outside repository worktrees');
  });

  it('refuses the repository root itself', () => {
    expect(() => loadPrivatePlan(fileURLToPath(new URL('../../../', import.meta.url))))
      .toThrow('Plan directory must be private and outside repository worktrees');
  });

  it('refuses a directory that is group- or world-accessible', () => {
    for (const mode of [0o750, 0o705, 0o755, 0o770]) {
      const dir = privateDir();
      writePlanFiles(dir);
      chmodSync(dir, mode);
      expect(() => loadPrivatePlan(dir), mode.toString(8))
        .toThrow('Plan directory must be private and outside repository worktrees');
    }
  });

  it('refuses a path that is a file rather than a directory', () => {
    const dir = privateDir();
    const file = join(dir, 'not-a-dir');
    writeFileSync(file, '', { mode: 0o600 });
    expect(() => loadPrivatePlan(file)).toThrow('Plan directory must be private and outside repository worktrees');
  });

  it('refuses a plan directory that does not exist', () => {
    expect(() => loadPrivatePlan(join(privateDir(), 'missing'))).toThrow();
  });

  it('refuses input files that are group- or world-readable', () => {
    for (const mode of [0o640, 0o604, 0o644]) {
      const dir = privateDir();
      writePlanFiles(dir, mode);
      expect(() => loadPrivatePlan(dir), mode.toString(8)).toThrow('Plan inputs must be private regular files');
    }
  });

  it('refuses a symlinked input file even when its target is private', () => {
    const dir = privateDir();
    const elsewhere = privateDir();
    writePlanFiles(elsewhere);
    symlinkSync(join(elsewhere, 'targets.json'), join(dir, 'targets.json'));
    writeFileSync(join(dir, 'lookups.jsonl'), '', { mode: 0o600 });
    expect(() => loadPrivatePlan(dir)).toThrow('Plan inputs must be private regular files');
  });

  it('refuses an input that is a directory', () => {
    const dir = privateDir();
    mkdirSync(join(dir, 'targets.json'), { mode: 0o700 });
    expect(() => loadPrivatePlan(dir)).toThrow('Plan inputs must be private regular files');
  });

  it('refuses a missing input file', () => {
    expect(() => loadPrivatePlan(privateDir())).toThrow();
  });
});

describe('requireMergedScript', () => {
  const onMain = (main: string, shown: Buffer) => {
    const calls: string[][] = [];
    git.override = (args) => {
      calls.push(args);
      if (args[0] === 'ls-remote') return Buffer.from(`${main}\trefs/heads/main\n`);
      if (args[0] === 'show') return shown;
      return Buffer.from('');
    };
    return calls;
  };

  it('accepts a script byte-identical to the one on origin/main', () => {
    const calls = onMain('a'.repeat(40), readFileSync(SCRIPT_PATH));
    expect(() => requireMergedScript()).not.toThrow();
    expect(calls.map(call => call[0])).toEqual(['fetch', 'ls-remote', 'show']);
    expect(calls[2][1]).toBe(`${'a'.repeat(40)}:scripts/backfill-recompete-followon-naics.mjs`);
  });

  it('refuses a script that differs from origin/main', () => {
    onMain('a'.repeat(40), Buffer.concat([readFileSync(SCRIPT_PATH), Buffer.from('\n// edited')]));
    expect(() => requireMergedScript()).toThrow('This exact script must be on current origin/main before apply');
  });

  it('refuses a script that is absent from origin/main', () => {
    git.override = (args) => {
      if (args[0] === 'show') throw new Error('fatal: path does not exist');
      return args[0] === 'ls-remote' ? Buffer.from(`${'b'.repeat(40)}\trefs/heads/main\n`) : Buffer.from('');
    };
    expect(() => requireMergedScript()).toThrow();
  });

  it('refuses when origin/main does not resolve to a full commit SHA', () => {
    for (const reply of ['', 'not-a-sha\trefs/heads/main\n', `${'a'.repeat(39)}\trefs/heads/main\n`]) {
      git.override = (args) => (args[0] === 'ls-remote' ? Buffer.from(reply) : readFileSync(SCRIPT_PATH));
      expect(() => requireMergedScript(), reply).toThrow('This exact script must be on current origin/main before apply');
    }
  });

  it('propagates a failed fetch rather than comparing against a stale ref', () => {
    git.override = (args) => {
      if (args[0] === 'fetch') throw new Error('network down');
      return readFileSync(SCRIPT_PATH);
    };
    expect(() => requireMergedScript()).toThrow('network down');
  });
});

describe('writePrivateBackup', () => {
  const plan = buildExactAwardPlan(targets, lookups);

  it('writes an owner-only file with the plan hash and every prior NAICS literal', () => {
    const dir = privateDir();
    const file = writePrivateBackup(dir, plan);
    expect(file.startsWith(dir)).toBe(true);
    expect(file).toContain(plan.hash.slice(0, 12));
    expect(statSync(file).mode & 0o777).toBe(0o600);
    const saved = JSON.parse(readFileSync(file, 'utf8'));
    expect(saved.plan_hash).toBe(plan.hash);
    expect(saved.rows).toHaveLength(776);
    expect(saved.rows[0]).toMatchObject({ data_source: 'usaspending_followon', prior_naics: BAD_NAICS });
    expect(saved.rows.every((row: { prior_naics: string }) => row.prior_naics === BAD_NAICS)).toBe(true);
    expect(Number.isNaN(Date.parse(saved.created_at))).toBe(false);
  });

  it('never overwrites an existing backup', () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-12-11T12:00:00.000Z'));
    const dir = privateDir();
    const first = writePrivateBackup(dir, plan);
    const before = readFileSync(first, 'utf8');
    expect(() => writePrivateBackup(dir, plan)).toThrow(/EEXIST/);
    expect(readFileSync(first, 'utf8')).toBe(before);
    expect(readdirSync(dir)).toHaveLength(1);
  });
});

describe('CLI gating (subprocess, no database)', () => {
  const dirFiles = (dir: string) => readdirSync(dir).sort();

  it('defaults to a dry run: dry_run summary, no backup, no database access', () => {
    const dir = privateDir();
    writePlanFiles(dir);
    const result = runCli(['--plan-dir', dir]);
    expect(result.stderr).toBe('');
    expect(result.status).toBe(0);
    const lines = result.stdout.trim().split('\n');
    expect(lines).toHaveLength(1);
    const summary = JSON.parse(lines[0]);
    expect(summary).toEqual({
      mode: 'dry_run',
      before: 776,
      verified: 774,
      conflicting: 0,
      no_match: 2,
      plan_hash: buildExactAwardPlan(targets, lookups).hash,
    });
    expect(dirFiles(dir)).toEqual(['lookups.jsonl', 'targets.json']);
    expect(result.stdout).not.toContain('backup');
  });

  it('reports conflicting evidence in the dry-run counts without writing', () => {
    const dir = privateDir();
    writePlanFiles(dir);
    const edited = withLookup(0, { status: 'conflicting_code' });
    writeFileSync(join(dir, 'lookups.jsonl'), edited.map(row => JSON.stringify(row)).join('\n') + '\n', { mode: 0o600 });
    const summary = JSON.parse(runCli(['--plan-dir', dir]).stdout);
    expect(summary).toMatchObject({ mode: 'dry_run', verified: 773, conflicting: 1, no_match: 2 });
    expect(summary.plan_hash).not.toBe(APPROVED_PLAN_HASH);
    expect(dirFiles(dir)).toEqual(['lookups.jsonl', 'targets.json']);
  });

  it('refuses to run without an absolute --plan-dir', () => {
    for (const args of [[], ['--plan-dir', 'relative']]) {
      const result = runCli(args);
      expect(result.status).toBe(1);
      expect(result.stderr).toContain('Supply an absolute --plan-dir');
      expect(result.stdout).toBe('');
    }
  });

  it('refuses --apply without --expect-plan before any git or database step', () => {
    const dir = privateDir();
    writePlanFiles(dir);
    const result = runCli(['--plan-dir', dir, '--apply']);
    expect(result.status).toBe(1);
    expect(result.stderr).toContain('Apply requires the exact reviewed dry-run plan hash');
    expect(result.stdout).toBe('');
    expect(dirFiles(dir)).toEqual(['lookups.jsonl', 'targets.json']);
  });

  it('refuses --apply when --expect-plan is not the approved hash', () => {
    const dir = privateDir();
    writePlanFiles(dir);
    for (const expected of ['0'.repeat(64), APPROVED_PLAN_HASH.toUpperCase(), APPROVED_PLAN_HASH.slice(0, 63), '']) {
      const result = runCli(['--plan-dir', dir, '--apply', '--expect-plan', expected]);
      expect(result.status, expected).toBe(1);
      expect(result.stderr).toContain('Apply requires the exact reviewed dry-run plan hash');
      expect(result.stdout).toBe('');
    }
    expect(dirFiles(dir)).toEqual(['lookups.jsonl', 'targets.json']);
  });

  it('refuses --apply when the approved hash is supplied but the local evidence hashes differently', () => {
    const dir = privateDir();
    writePlanFiles(dir);
    const actual = buildExactAwardPlan(targets, lookups).hash;
    expect(actual).not.toBe(APPROVED_PLAN_HASH);
    const result = runCli(['--plan-dir', dir, '--apply', '--expect-plan', APPROVED_PLAN_HASH]);
    expect(result.status).toBe(1);
    expect(result.stderr).toContain('Apply requires the exact reviewed dry-run plan hash');
    expect(dirFiles(dir)).toEqual(['lookups.jsonl', 'targets.json']);
  });

  it('refuses --apply when --expect-plan matches only the local evidence, not the approved hash', () => {
    const dir = privateDir();
    writePlanFiles(dir);
    const actual = buildExactAwardPlan(targets, lookups).hash;
    const result = runCli(['--plan-dir', dir, '--apply', '--expect-plan', actual]);
    expect(result.status).toBe(1);
    expect(result.stderr).toContain('Apply requires the exact reviewed dry-run plan hash');
    expect(dirFiles(dir)).toEqual(['lookups.jsonl', 'targets.json']);
  });

  it('refuses a plan directory inside the repository before reading any input', () => {
    const repo = fileURLToPath(new URL('../../../', import.meta.url));
    const result = runCli(['--plan-dir', join(repo, 'scripts')]);
    expect(result.status).toBe(1);
    expect(result.stderr).toContain('Plan directory must be private and outside repository worktrees');
  });
});
