import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { createServer, type Server } from 'node:http';
import { execFile } from 'node:child_process';
import { chmodSync, existsSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { numberFlag, readTokenFile, recordBaselineRefusal, fillEvalEnv } from './cli-args';

/**
 * Eval runner argument checks (found recording the suite A baseline, 2026-12-12):
 *  1. a refused --record-baseline exits 2 BEFORE any paid call (it used to spend the whole budget first);
 *  2. --token-file reads the MI token from an owner-only file and never prints it.
 */
describe('recordBaselineRefusal', () => {
  it('one config, whole suite: allowed', () => {
    expect(recordBaselineRefusal({ configs: 0, only: null, postDeploy: false, postDeployCases: null })).toBeNull();
    expect(recordBaselineRefusal({ configs: 1, only: null, postDeploy: false, postDeployCases: null })).toBeNull();
  });
  it('several configs or --only: refused with the same messages as before', () => {
    expect(recordBaselineRefusal({ configs: 2, only: null, postDeploy: false, postDeployCases: null })).toBe('--record-baseline takes one config');
    expect(recordBaselineRefusal({ configs: 1, only: new Set(['r10:R1']), postDeploy: false, postDeployCases: null })).toBe('--record-baseline records the whole suite: drop --only');
  });
  it('post-deploy recording of the whole declared subset stays allowed', () => {
    expect(recordBaselineRefusal({ configs: 0, only: new Set(['a', 'b']), postDeploy: true, postDeployCases: 2 })).toBeNull();
    expect(recordBaselineRefusal({ configs: 0, only: new Set(['a']), postDeploy: true, postDeployCases: 2 })).not.toBeNull();
  });
});

describe('readTokenFile', () => {
  const dir = mkdtempSync(join(tmpdir(), 'eval-token-'));
  const file = (name: string, body: string, mode: number) => { const p = join(dir, name); writeFileSync(p, body); chmodSync(p, mode); return p; };

  it('reads an owner-only (0600 / 0400) file, trimmed', () => {
    expect(readTokenFile(file('ok', 'a.b.c\n', 0o600))).toEqual({ token: 'a.b.c' });
    expect(readTokenFile(file('ro', 'x.y', 0o400))).toEqual({ token: 'x.y' });
  });
  it('refuses a group- or world-readable file, naming the path and the fix, never the contents', () => {
    for (const mode of [0o640, 0o644, 0o604, 0o660]) {
      const r = readTokenFile(file(`m${mode.toString(8)}`, 'SECRET-TOKEN', mode));
      expect(r).toEqual({ error: expect.stringMatching(/readable or writable by group or others .*chmod 600/) });
      expect(JSON.stringify(r)).not.toContain('SECRET-TOKEN');
    }
  });
  it('refuses a missing or empty file', () => {
    expect(readTokenFile(join(dir, 'nope'))).toEqual({ error: expect.stringMatching(/not found or unreadable/) });
    expect(readTokenFile(file('empty', '  \n', 0o600))).toEqual({ error: expect.stringMatching(/empty/) });
  });
});

/** The real CLI against a local chat host that counts answer requests. */
describe('scripts/eval/run.mts', () => {
  let server: Server;
  let port = 0;
  let requests = 0;
  beforeAll(async () => {
    server = createServer((_req, res) => { requests++; res.writeHead(500).end('{}'); });
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()));
    port = (server.address() as { port: number }).port;
  });
  afterAll(() => new Promise<void>((r) => server.close(() => r())));

  const run = (args: string[]): Promise<{ code: number; out: string }> => new Promise((resolve) => {
    execFile('npx', ['tsx', '--tsconfig', 'tsconfig.json', 'scripts/eval/run.mts', ...args], { timeout: 120_000, env: { ...process.env, MI_AUTH_TOKEN: '' } }, (err, stdout, stderr) => {
      resolve({ code: err ? Number((err as { code?: number }).code ?? 1) : 0, out: `${stdout}${stderr}` });
    });
  });
  const common = (out: string) => ['--suite', 'ask-mindy', '--host', `http://127.0.0.1:${port}`, '--email', 't@example.invalid', '--budget-usd', '1', '--runs', '1', '--no-history', '--out', out];

  it('--record-baseline with --only exits 2 at once and makes ZERO answer calls', async () => {
    requests = 0;
    const r = await run([...common(mkdtempSync(join(tmpdir(), 'eval-out-'))), '--token', 'a.b', '--only', 'r10:R1', '--record-baseline']);
    expect(r.code).toBe(2);
    expect(r.out).toContain('--record-baseline records the whole suite: drop --only');
    expect(requests).toBe(0);
  }, 150_000);

  it('--record-baseline with two configs exits 2 at once and makes ZERO answer calls', async () => {
    requests = 0;
    const r = await run([...common(mkdtempSync(join(tmpdir(), 'eval-out-'))), '--token', 'a.b', '--configs', 'current,luna-low', '--record-baseline']);
    expect(r.code).toBe(2);
    expect(r.out).toContain('--record-baseline takes one config');
    expect(requests).toBe(0);
  }, 150_000);

  it('a run that STOPPED never writes a baseline (exit 3, no file)', async () => {
    requests = 0;
    const cwd = process.cwd();
    const r = await run([...common(mkdtempSync(join(tmpdir(), 'eval-out-'))), '--token', 'a.b', '--record-baseline']);
    expect(r.code).toBe(3);
    expect(r.out).toContain('--record-baseline: not written, the run stopped');
    expect(existsSync(join(cwd, 'evals', 'baselines', 'ask-mindy.json'))).toBe(false);
  }, 150_000);

  it('a group-readable --token-file is refused before any call, and the token is never printed', async () => {
    requests = 0;
    const dir = mkdtempSync(join(tmpdir(), 'eval-token-cli-'));
    const tf = join(dir, 'token');
    writeFileSync(tf, 'SECRET-TOKEN-VALUE');
    chmodSync(tf, 0o644);
    const r = await run([...common(mkdtempSync(join(tmpdir(), 'eval-out-'))), '--token-file', tf, '--only', 'r10:R1']);
    expect(r.code).toBe(2);
    expect(r.out).toMatch(/readable or writable by group or others/);
    expect(r.out).not.toContain('SECRET-TOKEN-VALUE');
    expect(requests).toBe(0);
  }, 150_000);
});

describe('numberFlag (Data Core harness rule 7: no silent defaults)', () => {
  it('absent flag -> the fallback', () => {
    expect(numberFlag(['--suite', 'x'], 'runs')).toEqual({ value: undefined });
    expect(numberFlag([], 'budget-usd', { fallback: 10 })).toEqual({ value: 10 });
  });
  it('a valid value is read', () => {
    expect(numberFlag(['--runs', '3'], 'runs', { integer: true, min: 1 })).toEqual({ value: 3 });
    expect(numberFlag(['--budget-usd', '2.5'], 'budget-usd', { min: 0 })).toEqual({ value: 2.5 });
  });
  it('red check: NaN is an error, never a silent default', () => {
    expect(numberFlag(['--runs', 'abc'], 'runs')).toEqual({ error: '--runs must be a number (got "abc")' });
    expect(numberFlag(['--budget-usd', ''], 'budget-usd')).toEqual({ error: '--budget-usd must be a number (got "")' });
    expect(numberFlag(['--runs', 'Infinity'], 'runs')).toHaveProperty('error');
  });
  it('red check: a flag with no value (or followed by another flag) is an error', () => {
    expect(numberFlag(['--runs'], 'runs')).toEqual({ error: '--runs needs a value' });
    expect(numberFlag(['--runs', '--only', 'a'], 'runs')).toEqual({ error: '--runs needs a value' });
  });
  it('integer and minimum are enforced', () => {
    expect(numberFlag(['--runs', '1.5'], 'runs', { integer: true })).toHaveProperty('error');
    expect(numberFlag(['--runs', '0'], 'runs', { min: 1 })).toEqual({ error: '--runs must be at least 1 (got "0")' });
    expect(numberFlag(['--budget-usd', '-1'], 'budget-usd', { min: 0 })).toHaveProperty('error');
  });
});

describe('fillEvalEnv', () => {
  it('fills only the allowlisted keys that are unset, and never overrides', () => {
    const env: Record<string, string | undefined> = { MI_AUTH_TOKEN: '' };
    const filled = fillEvalEnv([
      'OPENROUTER_API_KEY="sk-or-test" # judge key',
      "export ASK_MINDY_BENCHMARK_JUDGE_MODEL='google/gemini-4-neon'",
      'MI_AUTH_TOKEN=from-file',
      'SUPABASE_SERVICE_ROLE_KEY=never-read',
      '# OPENROUTER_API_KEY=commented',
    ].join('\n'), env);
    expect(filled).toEqual(['OPENROUTER_API_KEY', 'ASK_MINDY_BENCHMARK_JUDGE_MODEL']);
    expect(env).toEqual({ MI_AUTH_TOKEN: '', OPENROUTER_API_KEY: 'sk-or-test', ASK_MINDY_BENCHMARK_JUDGE_MODEL: 'google/gemini-4-neon' });
  });
});
