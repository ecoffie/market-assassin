/**
 * The pre-push screen proof (Eric, 2026-12-22): a push that changes what a customer sees is refused unless the PR body
 * proves someone looked at the signed-in screen on exactly this commit. #3631 is the replayed case: its tests were
 * green while Refresh made a dashboard card vanish. Every way to get past without looking is a test here.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { execFileSync, spawnSync } from 'node:child_process';
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { customerSeen, isScreenFile, parseProof, proofProblems, pushedRefs, seenChanges } from '../../scripts/prepush-screen-proof.mjs';

const SCRIPT = fileURLToPath(new URL('../../scripts/prepush-screen-proof.mjs', import.meta.url));
const HOOK = readFileSync(fileURLToPath(new URL('../../.githooks/pre-push', import.meta.url)), 'utf8');
const SHA = 'a'.repeat(40);
const OLD = 'b'.repeat(40);
const COMMITTED = Date.parse('2020-05-01T12:00:00Z');
const PREVIEW = 'https://market-assassin-git-x-eric-coffies-projects.vercel.app/app';
const SHOT = 'https://github.com/user-attachments/assets/1234';

const block = (o: Record<string, string | null> = {}) => {
  const f: Record<string, string | null> = { sha: SHA, preview: PREVIEW, account: 'support test account', screenshot: SHOT, ...o };
  return `## Proof\n\n\`\`\`screen-proof\n${Object.entries(f).filter(([, v]) => v !== null).map(([k, v]) => `${k}: ${v}`).join('\n')}\n\`\`\`\n`;
};
type World = { stamp?: string; type?: string; uploaded?: string | null; status?: number };
const world = (w: World = {}) => (async (url: string) => {
  if (url.includes('/opportunity-map')) return new Response(`<html><!-- maps-account-build:${w.stamp ?? SHA} --></html>`);
  const headers: Record<string, string> = { 'content-type': w.type ?? 'image/png' };
  if (w.uploaded !== null) headers['last-modified'] = w.uploaded ?? 'Fri, 01 May 2020 12:30:00 GMT';
  return new Response('x', { status: w.status ?? 200, headers });
}) as unknown as typeof fetch;
const check = (body: string, w?: World) => proofProblems({ body, sha: SHA, committedAt: COMMITTED, get: world(w) });

describe('the proof block', () => {
  it('holds when the commit, the preview, the account and the screenshot all check out', async () => {
    expect(await check(block())).toEqual([]);
    expect(await check(block(), { type: 'video/mp4' })).toEqual([]);
  });

  it.each([
    ['no block', 'Tests pass.', undefined, /no screen-proof block/],
    ['two blocks', block() + block(), undefined, /2 screen-proof blocks/],
    ['proof for an older commit', block({ sha: OLD }), undefined, /proof is for bbbbbbbbbbbb/],
    ['a shortened sha', block({ sha: SHA.slice(0, 12) }), undefined, /proof is for/],
    ['no preview', block({ preview: null }), undefined, /"preview" is missing/],
    ['no account', block({ account: '' }), undefined, /"account" is missing/],
    ['no screenshot', block({ screenshot: null }), undefined, /"screenshot" is missing/],
    ['an "unverified" note', block({ account: 'unverified, no access' }), undefined, /no unverified option/],
    ['"not verified" as the screenshot', block({ screenshot: 'not verified' }), undefined, /must be an image or recording/],
    ['production instead of the preview', block({ preview: 'https://getmindy.ai/app' }), undefined, /Vercel preview/],
    ['a look-alike host', block({ preview: 'https://market-assassin-x-eric-coffies-projects.vercel.app.evil.test/' }), undefined, /Vercel preview/],
    ['a preview of another commit', block(), { stamp: OLD }, /preview runs bbbbbbbbbbbb/],
    ['a preview with no commit stamp', block(), { stamp: '' }, /does not say which commit/],
    ['an old screenshot under a new sha', block(), { uploaded: 'Fri, 01 May 2020 11:59:00 GMT' }, /older version/],
    ['a screenshot with no upload date', block(), { uploaded: null }, /no upload date/],
    ['a link that is not a picture', block(), { type: 'text/html' }, /does not open as an image/],
    ['a dead screenshot link', block(), { status: 404 }, /HTTP 404/],
    ['a screenshot hosted elsewhere', block({ screenshot: 'https://example.com/a.png' }), undefined, /uploaded to GitHub/],
    ['an outside email as the account', block({ account: 'pat@customer.example' }), undefined, /never put a customer email/],
  ] as Array<[string, string, World | undefined, RegExp]>)('refuses %s', async (_n, body, w, why) => {
    expect((await check(body, w)).join('\n')).toMatch(why);
  });

  it('refuses when the preview or the screenshot cannot be opened', async () => {
    const down = (async () => { throw new Error('offline'); }) as unknown as typeof fetch;
    expect(await proofProblems({ body: block(), sha: SHA, committedAt: COMMITTED, get: down })).toHaveLength(2);
  });

  it('reads a body saved with Windows line endings', () => {
    expect(parseProof(block().replace(/\n/g, '\r\n'))[0]?.sha).toBe(SHA);
  });
});

describe('which paths a customer sees', () => {
  it('counts pages, components and the APIs screens call; not tests, docs, admin, crons or machine-read files', () => {
    for (const f of ['src/app/app/page.tsx', 'src/app/api/app/dashboard/insight/route.ts', 'src/components/app/MindyInsightCard.tsx', 'src/app/opportunity-map/template.html', 'public/logo.svg', 'src/proxy.ts', 'next.config.ts']) expect(isScreenFile(f), f).toBe(true);
    for (const f of ['src/components/app/X.unit.test.tsx', 'src/app/api/admin/x/route.ts', 'src/app/admin/page.tsx', 'src/app/api/cron/x/route.ts', 'src/app/sitemap.xml/route.ts', 'src/app/robots.ts', 'docs/a.md', '.githooks/pre-push', 'scripts/x.mjs']) expect(isScreenFile(f), f).toBe(false);
  });

  it('follows imports into libraries, including a file the change deletes', () => {
    const before = new Map([['src/app/app/page.tsx', "import { a } from '@/lib/a'"], ['src/lib/a.ts', "export * from './b'"], ['src/lib/b.ts', ''], ['src/lib/cron-only.ts', '']]);
    const after = new Map([['src/app/app/page.tsx', ''], ['src/lib/cron-only.ts', '']]);
    expect([...customerSeen(before)].sort()).toEqual(['src/app/app/page.tsx', 'src/lib/a.ts', 'src/lib/b.ts']);
    expect(seenChanges(['src/lib/b.ts', 'src/lib/cron-only.ts', 'README.md'], before, after)).toEqual(['src/lib/b.ts']);
  });

  it('checks every pushed branch and ignores deletions and tags', () => {
    const zero = '0'.repeat(40);
    expect(pushedRefs(`HEAD ${SHA} refs/heads/feat/x ${zero}\n(delete) ${zero} refs/heads/y ${OLD}\nt ${OLD} refs/tags/t ${zero}\n`, SHA, 'feat/x')).toEqual([{ sha: SHA, branch: 'feat/x' }]);
    expect(pushedRefs(null, SHA, 'z')).toEqual([{ sha: SHA, branch: 'z' }]);
  });
});

describe('the pre-push job', () => {
  it('runs it before the slow steps, stops at once, and offers no way past it', () => {
    const at = HOOK.indexOf('node scripts/prepush-screen-proof.mjs "$@"');
    expect(at).toBeGreaterThan(0);
    for (const later of ['if ! gate_slot_acquire', 'npx tsc --noEmit', 'npx vitest']) expect(HOOK.indexOf(later), later).toBeGreaterThan(at);
    expect(HOOK.slice(at, at + 420)).toMatch(/push refused[\s\S]*?exit 1/);
    expect(readFileSync(SCRIPT, 'utf8')).not.toMatch(/process\.env|--no-verify/);
  });
});

describe('end to end, with a real repository and git\'s own ref list', () => {
  let dir = '';
  const sh = (...a: string[]) => execFileSync('git', a, { cwd: dir, encoding: 'utf8' }).trim();
  const push = (body: string | null, over: { sha?: string } = {}) => {
    writeFileSync(path.join(dir, 'pr.json'), JSON.stringify(body === null ? [] : [{ number: 7, body }]));
    return spawnSync(process.execPath, [SCRIPT, 'origin', 'https://github.com/o/r.git'], {
      cwd: dir, encoding: 'utf8', input: `refs/heads/f ${over.sha ?? sh('rev-parse', 'HEAD')} refs/heads/f ${'0'.repeat(40)}\n`,
      env: { ...process.env, PATH: `${dir}/bin${path.delimiter}${process.env.PATH}` },
    });
  };
  const commit = (file: string, text: string) => {
    mkdirSync(path.dirname(path.join(dir, file)), { recursive: true });
    writeFileSync(path.join(dir, file), text); sh('add', file); sh('commit', '-qm', file);
  };
  beforeAll(() => {
    dir = mkdtempSync(path.join(tmpdir(), 'screen-proof-'));
    sh('init', '-q'); sh('config', 'user.email', 't@example.com'); sh('config', 'user.name', 't'); sh('config', 'commit.gpgsign', 'false'); sh('config', 'core.hooksPath', '/dev/null');
    mkdirSync(path.join(dir, 'bin'));
    writeFileSync(path.join(dir, 'bin/gh'), `#!/bin/sh\ncat "${dir}/pr.json"\n`); chmodSync(path.join(dir, 'bin/gh'), 0o755);
    commit('src/app/app/page.tsx', "import { q } from '@/lib/quote'"); commit('src/lib/quote.ts', 'export const q = 1');
    sh('update-ref', 'refs/remotes/origin/main', 'HEAD');
  });
  afterAll(() => { rmSync(dir, { recursive: true, force: true }); });

  it('lets a change no customer sees through without a PR', () => {
    commit('scripts/tool.mjs', '1');
    const r = push(null);
    expect(r.stdout).toContain('no path a customer sees');
    expect(r.status).toBe(0);
  });

  it('refuses a library change behind a page: no PR, no block, an "unverified" note, or proof of the commit before', () => {
    const before = sh('rev-parse', 'HEAD');
    commit('src/lib/quote.ts', 'export const q = 2');
    for (const [body, why] of [[null, /no open PR/], ['All tests pass.', /no screen-proof block/], ['Screen: unverified', /no screen-proof block/], [block({ sha: before }), /proof is for/]] as Array<[string | null, RegExp]>) {
      const r = push(body);
      expect(r.stdout).toMatch(why);
      expect(r.status).toBe(1);
    }
    expect(push(block(), { sha: before }).status).toBe(0); // the earlier commit changed nothing a customer sees
  });

  it('refuses when it cannot run at all', () => {
    sh('update-ref', '-d', 'refs/remotes/origin/main');
    const r = push(null);
    expect(r.stdout).toContain('could not run');
    expect(r.status).toBe(1);
  });
});
