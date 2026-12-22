/** scripts/proof-gate.sh run for real in throwaway repos, and its place at the front of the pre-push hook. */
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

const GATE = join(process.cwd(), 'scripts/proof-gate.sh');
const env = { ...Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith('GIT_'))), GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_SYSTEM: '/dev/null' };
let dir: string;
const git = (...a: string[]) => execFileSync('git', ['-C', dir, '-c', 'user.name=t', '-c', 'user.email=t@example.com', '-c', 'commit.gpgsign=false', ...a], { env, encoding: 'utf8' }).trim();
const put = (f: string, body: string) => { mkdirSync(dirname(join(dir, f)), { recursive: true }); writeFileSync(join(dir, f), body); };
const commit = (f: string) => { put(f, 'x'); git('add', f); git('commit', '-qm', f); return git('rev-parse', 'HEAD'); };
const gate = () => { const r = spawnSync('bash', [GATE], { cwd: dir, env, encoding: 'utf8' }); return { code: r.status, last: r.stdout.trim().split('\n').at(-1) }; };
const proof = (sha: string, url = 'url https://preview.example.com') => { put('proof/screen.txt', `sha ${sha}\n${url}\n`); put('proof/screen.png', 'png'); };

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'proof-gate-'));
  git('init', '-q'); commit('README.md'); git('update-ref', 'refs/remotes/origin/main', 'HEAD');
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

describe('customer-visible files need a signed-in screen of this commit', () => {
  it.each(['src/app/api/x/route.ts', 'src/lib/dashboard/x.ts', 'src/lib/alerts/x.ts', 'public/insight-card.html', 'src/app/app/signup/page.tsx', 'src/components/app/x.tsx'])('%s without proof fails', (f) => {
    commit(f);
    expect(gate()).toEqual({ code: 1, last: 'no screen proof' });
  });
  it('fails on a stale SHA, a missing URL and a missing screenshot, then passes', () => {
    const old = commit('src/lib/dashboard/x.ts'); proof(old);
    expect(gate().code).toBe(0);
    const head = commit('src/lib/other.ts');
    expect(gate()).toEqual({ code: 1, last: 'proof is not this commit' });
    proof(head, 'url pending');
    expect(gate()).toEqual({ code: 1, last: 'no preview url' });
    proof(head); rmSync(join(dir, 'proof/screen.png'));
    expect(gate()).toEqual({ code: 1, last: 'no screenshot' });
    proof(head);
    expect(gate().code).toBe(0);
  });
  it('a diff that cannot be read fails, it is not "nothing changed"', () => {
    commit('src/components/x.tsx'); git('update-ref', '-d', 'refs/remotes/origin/main');
    expect(gate()).toEqual({ code: 1, last: 'cannot read what changed' });
  });
  it('other files need none', () => { commit('docs/x.md'); expect(gate().code).toBe(0); });
});

describe('finding.md', () => {
  it.each([
    ['cause has no file', 'long lists that they probably chose themselves'],
    ['cause has no file', 'It grew because search adds agencies'],
    ['date has no query', 'everything sent since December 20 was inside the list'],
    ['date has no query', 'fixed on 2026-12-20'],
    ['absence has no search', 'nobody claimed #3624'],
  ])('%s: "%s"', (why, line) => {
    put('finding.md', `ok\n${line}\n`);
    expect(gate()).toEqual({ code: 1, last: why });
  });
  it('the same claims pass with their evidence on the line, and no finding.md passes', () => {
    expect(gate().code).toBe(0);
    put('finding.md', 'It grew because search adds agencies file: src/a.ts:85\nLast leak 2026-12-21 query: select max(d) -> 2026-12-21\nnobody claimed it search: gh api comments | grep claim -> (none)\n');
    expect(gate().code).toBe(0);
  });
});

it('the pre-push hook runs the gate before any other work and stops on failure', () => {
  const hook = readFileSync('.githooks/pre-push', 'utf8');
  const at = hook.indexOf('! bash scripts/proof-gate.sh; then');
  expect(at).toBeGreaterThan(-1);
  expect(hook.slice(at, at + 160)).toMatch(/exit 1/);
  for (const later of ['# 0b) HARD BLOCK', '# 0c) Machine-wide', '# 0d) HARD BLOCK', '# 1) HARD BLOCK']) expect(hook.indexOf(later)).toBeGreaterThan(at);
});

it('proof inputs can never be committed to this public repository', () => {
  for (const f of ['proof/screen.png', 'proof/screen.txt', 'finding.md']) expect(spawnSync('git', ['check-ignore', '-q', f]).status, f).toBe(0);
});
