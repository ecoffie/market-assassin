import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { execFile } from 'node:child_process';
import { createServer, type Server } from 'node:http';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { AddressInfo } from 'node:net';

/**
 * #3034 item 3 (second half): CLI-level coverage of the run fingerprint for scripts/eval/ask-mindy-eval.mts. The real
 * CLI runs one regression scenario against a LOCAL fake chat route (no network, no model, no credentials) into a temp
 * --out with --no-history, and the test checks what it writes: manifest.json.fingerprints and summary.json.fingerprints
 * carry the same id for the config, and the turn reached the fake route with the staging header.
 */
let server: Server;
let port = 0;
const seen: Array<{ path: string; config: string | undefined }> = [];
const out = mkdtempSync(join(tmpdir(), 'ask-mindy-eval-cli-'));

beforeAll(async () => {
  server = createServer((req, res) => {
    seen.push({ path: req.url ?? '', config: req.headers['x-ask-mindy-staging-config'] as string | undefined });
    req.resume();
    req.on('end', () => {
      res.writeHead(200, { 'content-type': 'text/event-stream' });
      const send = (e: unknown) => res.write(`data: ${JSON.stringify(e)}\n\n`);
      send({ type: 'token', content: 'Fake answer from the local test route.' });
      send({
        type: 'trace_usage',
        planner: null,
        answer: { provider: 'openai', model: 'gpt-4o', usage: { prompt_tokens: 10, completion_tokens: 5 }, fallback: false, finish_reason: 'stop' },
        notices: [`staging_model_config:${String(req.headers['x-ask-mindy-staging-config'] ?? '')}`],
      });
      send({ type: 'done' });
      res.end();
    });
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()));
  port = (server.address() as AddressInfo).port;
});
afterAll(async () => {
  await new Promise<void>((r) => server.close(() => r()));
  rmSync(out, { recursive: true, force: true });
});

describe('scripts/eval/ask-mindy-eval.mts writes the run fingerprint', () => {
  it('manifest.json and summary.json carry the same fingerprint for the config', async () => {
    const tsxCli = createRequire(import.meta.url).resolve('tsx/cli');
    const fixture = JSON.parse(readFileSync('tests/fixtures/ask-mindy-regression.json', 'utf8')) as { scenarios: Array<{ id: string }> };
    const one = fixture.scenarios[0].id;
    await new Promise<void>((resolve) => {
      execFile(process.execPath, [
        tsxCli, 'scripts/eval/ask-mindy-eval.mts',
        '--host', `http://127.0.0.1:${port}`, '--email', 'eval-cli@example.test', '--token', 'fake.test.token',
        '--configs', 'current', '--suites', 'r10', '--only', one, '--budget-usd', '1', '--out', out, '--no-history',
      ], { cwd: process.cwd(), timeout: 40_000, env: { ...process.env, MI_AUTH_TOKEN: '' } }, () => resolve());
    });
    const manifest = JSON.parse(readFileSync(join(out, 'manifest.json'), 'utf8'));
    const summary = JSON.parse(readFileSync(join(out, 'summary.json'), 'utf8'));
    const planned = manifest.fingerprints.current;
    expect(planned.id).toMatch(/^[0-9a-f]{64}$/);
    expect(planned.suite).toBe('ask-mindy-eval:r10');
    expect(planned.settings.host).toBe(`http://127.0.0.1:${port}`);
    expect(summary.fingerprints.current.id).toBe(planned.id);
    // The scenario's turn reached the fake route with the staging config header.
    expect(seen.some((s) => s.path.startsWith('/api/app/chat') && s.config === 'current')).toBe(true);
  });
});
