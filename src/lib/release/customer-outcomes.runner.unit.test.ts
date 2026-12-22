/**
 * The runner (scripts/release/customer-outcomes.ts) and the workflow step that reads its exit code. Exit 1 opens a
 * "customer-outcome check failing in production" issue, so it must mean one thing: a check ran and returned pass = false.
 * A crash, a dropped connection or a missing module is unknown (2). Both are run for real here, the runner as a child
 * process against a scripted Postgres wire-protocol server on loopback, the workflow step in bash with a stubbed `npx`.
 */
import { afterEach, describe, expect, it } from 'vitest';
import { spawn, spawnSync } from 'node:child_process';
import { chmodSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import net from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const ROOT = process.cwd();
const RUNNER = join(ROOT, 'scripts/release/customer-outcomes.ts');
const TSX = join(ROOT, 'node_modules/.bin/tsx');

const i16 = (n: number) => { const b = Buffer.alloc(2); b.writeInt16BE(n); return b; };
const i32 = (n: number) => { const b = Buffer.alloc(4); b.writeInt32BE(n); return b; };
const cstr = (s: string) => Buffer.from(`${s}\0`);
const msg = (type: string, ...body: Buffer[]) => { const b = Buffer.concat(body); return Buffer.concat([Buffer.from(type), i32(b.length + 4), b]); };
const TEXT = 25, BOOL = 16, JSONB = 3802;

type Reply = { cols: [string, number][]; rows: string[][] } | 'drop';

/** Postgres v3 over plaintext, simple queries only: enough for pg.Client to connect and run the runner's queries. */
function fakePostgres(answer: (sql: string) => Reply) {
  const server = net.createServer((sock) => {
    let started = false;
    let buf = Buffer.alloc(0);
    sock.on('error', () => undefined);
    sock.on('data', (chunk) => {
      buf = Buffer.concat([buf, chunk]);
      if (!started) {
        if (buf.length < 4 || buf.length < buf.readInt32BE(0)) return;
        buf = buf.subarray(buf.readInt32BE(0));
        started = true;
        sock.write(Buffer.concat([msg('R', i32(0)), msg('Z', Buffer.from('I'))]));
      }
      while (buf.length >= 5 && buf.length >= 1 + buf.readInt32BE(1)) {
        const type = String.fromCharCode(buf[0]!);
        const len = buf.readInt32BE(1);
        const body = buf.subarray(5, 1 + len);
        buf = buf.subarray(1 + len);
        if (type === 'X') { sock.end(); return; }
        if (type !== 'Q') continue;
        const reply = answer(body.toString('utf8').replace(/\0$/, ''));
        if (reply === 'drop') { sock.destroy(); return; }
        const fields = Buffer.concat(reply.cols.map(([n, oid]) => Buffer.concat([cstr(n), i32(0), i16(0), i32(oid), i16(-1), i32(-1), i16(0)])));
        const rows = reply.rows.map((r) => msg('D', i16(r.length), ...r.map((v) => Buffer.concat([i32(Buffer.byteLength(v)), Buffer.from(v)]))));
        sock.write(Buffer.concat([msg('T', i16(reply.cols.length), fields), ...rows, msg('C', cstr(`SELECT ${rows.length}`)), msg('Z', Buffer.from('I'))]));
      }
    });
  });
  return server;
}

const servers: net.Server[] = [];
afterEach(() => { for (const s of servers.splice(0)) s.close(); });

async function runRunner(answer: ((sql: string) => Reply) | null, env: Record<string, string> = {}) {
  let url = '';
  if (answer) {
    const server = fakePostgres(answer);
    servers.push(server);
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
    url = `postgres://mindy_verifier:x@127.0.0.1:${(server.address() as net.AddressInfo).port}/db?sslmode=disable`;
  }
  const child = spawn(TSX, [RUNNER], { env: { ...process.env, VERIFIER_DATABASE_URL: url, ...env }, cwd: ROOT });
  let stdout = '';
  let stderr = '';
  child.stdout.on('data', (d) => { stdout += d; });
  child.stderr.on('data', (d) => { stderr += d; });
  const code = await new Promise<number | null>((resolve) => child.on('close', resolve));
  return { code, stdout, stderr };
}

const asUser = (user: string) => (sql: string): Reply | undefined =>
  /current_user/.test(sql) ? { cols: [['u', TEXT]], rows: [[user]] } : undefined;
const listFns = (...names: string[]): Reply => ({ cols: [['proname', TEXT]], rows: names.map((n) => [n]) });
const checkRow = (pass: boolean): Reply => ({ cols: [['check_name', TEXT], ['pass', BOOL], ['detail', JSONB]], rows: [['cron_job_health', pass ? 't' : 'f', '{"failing":["sync-b"]}']] });

describe('customer-outcomes runner exit codes', () => {
  it('a failed check exits 1 and prints a FAIL line; a pass exits 0', async () => {
    const failing = await runRunner((sql) => asUser('mindy_verifier')(sql) ?? (/pg_proc/.test(sql) ? listFns('cron_job_health') : checkRow(false)));
    expect(failing.code).toBe(1);
    expect(failing.stdout).toMatch(/^FAIL cron_job_health /m);
    const passing = await runRunner((sql) => asUser('mindy_verifier')(sql) ?? (/pg_proc/.test(sql) ? listFns('cron_job_health') : checkRow(true)));
    expect(passing.code).toBe(0);
    expect(passing.stdout).toMatch(/^PASS cron_job_health /m);
  }, 60_000);

  it('a connection that drops after it connected is unknown (2), not a crash with exit 1', async () => {
    const r = await runRunner((sql) => asUser('mindy_verifier')(sql) ?? 'drop');
    expect(r.code).toBe(2);
    expect(r.stdout).not.toMatch(/^FAIL /m);
    expect(r.stderr).toMatch(/^UNKNOWN /m);
  }, 60_000);

  it('a connection dropped between checks is unknown, and a check that already failed still counts as a failure', async () => {
    let checks = 0;
    const r = await runRunner((sql) => asUser('mindy_verifier')(sql) ?? (/pg_proc/.test(sql) ? listFns('a_check', 'b_check') : ++checks === 1 ? checkRow(false) : 'drop'));
    expect(r.code).toBe(1);
    expect(r.stdout).toMatch(/^FAIL /m);
  }, 60_000);

  it('a missing URL, the wrong role and an unreachable server are unknown (2)', async () => {
    expect((await runRunner(null)).code).toBe(2);
    expect((await runRunner((sql) => asUser('postgres')(sql) ?? 'drop')).code).toBe(2);
    expect((await runRunner(null, { VERIFIER_DATABASE_URL: 'postgres://mindy_verifier:x@127.0.0.1:1/db?sslmode=disable' })).code).toBe(2);
  }, 60_000);
});

describe('prod-serves-main.yml classifies the runner result', () => {
  const workflow = readFileSync(join(ROOT, '.github/workflows/prod-serves-main.yml'), 'utf8');
  const step = workflow.slice(workflow.indexOf('- id: outcomes'));
  const block = step.slice(step.indexOf('run: |') + 'run: |\n'.length, step.indexOf('\n      - name:'));
  const script = block.split('\n').map((l) => l.replace(/^ {10}/, '')).join('\n');

  function classify(runnerExit: number, runnerOut: string): string {
    const dir = mkdtempSync(join(tmpdir(), 'outcomes-'));
    writeFileSync(join(dir, 'npx'), '#!/bin/bash\nprintf "%s" "$FAKE_OUT"\nexit "$FAKE_EXIT"\n');
    chmodSync(join(dir, 'npx'), 0o755);
    const ghOutput = join(dir, 'github_output');
    writeFileSync(ghOutput, '');
    const r = spawnSync('bash', ['-e', '-c', script], {
      cwd: dir, encoding: 'utf8',
      env: { ...process.env, PATH: `${dir}:${process.env.PATH}`, GITHUB_OUTPUT: ghOutput, FAKE_OUT: runnerOut, FAKE_EXIT: String(runnerExit) },
    });
    expect(r.status).toBe(0);
    return readFileSync(ghOutput, 'utf8').trim();
  }

  it('is fail only when the runner exited 1 AND outcomes.txt carries a FAIL verdict line', () => {
    expect(classify(1, 'PASS a {}\nFAIL cron_job_health {"failing":["x"]}\n')).toBe('result=fail');
    expect(classify(1, 'FAIL data_source_freshness {}\n')).toBe('result=fail');
  });

  it('is unknown for a crash, an install failure or a missing module, which also exit 1 but print no verdict', () => {
    expect(classify(1, '')).toBe('result=unknown');
    expect(classify(1, 'UNKNOWN could not run the checks: connection reset\n')).toBe('result=unknown');
    expect(classify(1, 'Error: Cannot find module pg\n')).toBe('result=unknown');
    expect(classify(1, 'a line that merely mentions FAIL in passing\n')).toBe('result=unknown');
  });

  it('is pass only for exit 0 with a PASS line and no FAIL or UNKNOWN line; anything else is unknown', () => {
    expect(classify(0, 'PASS a {}\nPASS b {}\n')).toBe('result=pass');
    expect(classify(0, '')).toBe('result=unknown');
    expect(classify(0, 'PASS a {}\nUNKNOWN b: x\n')).toBe('result=unknown');
    expect(classify(2, 'UNKNOWN VERIFIER_DATABASE_URL is not set\n')).toBe('result=unknown');
    expect(classify(137, '')).toBe('result=unknown');
  });
});
