/**
 * The pre-push screen proof (Eric, 2026-12-22): a push that changes what a customer sees is refused unless the PR body
 * proves someone looked at the signed-in screen on exactly this commit. #3631 is the replayed case: its tests were
 * green while Refresh made a dashboard card vanish. Every way to get past without looking is a test here.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { execFileSync, spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { sanitizedGitEnv } from '../../src/lib/agent-tasks/git-evidence';
import { customerSeen, isScreenFile, parseProof, proofProblems, pushedRefs, seenChanges, writeProofFiles } from '../../scripts/prepush-screen-proof.mjs';

const SCRIPT = fileURLToPath(new URL('../../scripts/prepush-screen-proof.mjs', import.meta.url));
// A hook exports GIT_DIR, which wins over cwd: without this, the fixtures below committed to, re-initialised and
// reconfigured the real repository under `git push` (2026-12-22). docs/agents/release-and-worktrees.md, fixture rules.
const ENV: NodeJS.ProcessEnv = { ...sanitizedGitEnv(), GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_SYSTEM: '/dev/null' };
const GATE = fileURLToPath(new URL('../../scripts/pre-push-proof.sh', import.meta.url));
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

describe('who runs it', () => {
  const WORKFLOW = readFileSync(fileURLToPath(new URL('../../.github/workflows/pre-push-proof.yml', import.meta.url)), 'utf8');

  it('the hook runs it before every other step, stops at once, and offers no way past it', () => {
    const at = HOOK.indexOf('bash scripts/pre-push-proof.sh "$@"');
    expect(at).toBeGreaterThan(0);
    for (const later of ['node_modules/.bin/vitest', 'if ! gate_slot_acquire', 'npx tsc --noEmit', 'npx vitest']) expect(HOOK.indexOf(later), later).toBeGreaterThan(at);
    expect(HOOK.slice(at, at + 420)).toMatch(/push refused[\s\S]*?exit 1/);
    for (const f of [SCRIPT, GATE]) expect(readFileSync(f, 'utf8')).not.toMatch(/process\.env|\$\{?[A-Z]+_[A-Z]|git push --no-verify/);
  });

  it('the hook clears the git variables it inherits before anything runs, so no test can reach the real repository', () => {
    const at = HOOK.search(/^unset GIT_DIR GIT_WORK_TREE GIT_INDEX_FILE /m);
    expect(at).toBeGreaterThan(HOOK.indexOf('cd "$ROOT"'));
    expect(at).toBeLessThan(HOOK.indexOf('bash scripts/pre-push-proof.sh "$@"'));
  });

  it('GitHub runs the same script, from main when main has it, on the head commit, and again when the body is edited', () => {
    expect(WORKFLOW).toMatch(/^ {4}name: pre-push-proof$/m);
    expect(WORKFLOW).toMatch(/types: \[.*\bedited\b.*\]/);
    expect(WORKFLOW).toContain('ref: ${{ github.event.pull_request.head.sha }}');
    expect(WORKFLOW).toContain('git cat-file -e origin/main:scripts/pre-push-proof.sh');
    expect(WORKFLOW).toContain('bash "$check/pre-push-proof.sh" --pr "$PR"');
    expect(WORKFLOW).not.toMatch(/continue-on-error|npm (ci|install|run)|secrets\./);
  });
});

describe('end to end, with a real repository and git\'s own ref list', () => {
  let dir = '';
  const sh = (...a: string[]) => execFileSync('git', a, { cwd: dir, encoding: 'utf8', env: ENV }).trim();
  const push = (body: string | null, over: { sha?: string } = {}) => {
    writeFileSync(path.join(dir, 'pr.json'), JSON.stringify(body === null ? [] : [{ number: 7, body }]));
    return spawnSync(process.execPath, [SCRIPT, 'origin', 'https://github.com/o/r.git'], {
      cwd: dir, encoding: 'utf8', input: `refs/heads/f ${over.sha ?? sh('rev-parse', 'HEAD')} refs/heads/f ${'0'.repeat(40)}\n`,
      env: { ...ENV, PATH: `${dir}/bin${path.delimiter}${process.env.PATH}` },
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

describe('scripts/pre-push-proof.sh', () => {
  let dir = '';
  const sh = (...a: string[]) => execFileSync('git', a, { cwd: dir, encoding: 'utf8', env: ENV }).trim();
  const put = (file: string, text: string) => { mkdirSync(path.dirname(path.join(dir, file)), { recursive: true }); writeFileSync(path.join(dir, file), text); };
  // gh answers "no open PR", so past the local files the only refusal left is the PR body's.
  const gate = (refs?: string) => spawnSync('bash', refs === undefined ? [GATE] : [GATE, 'origin', 'https://github.com/o/r.git'], { input: refs ?? '', cwd: dir, encoding: 'utf8', env: { ...ENV, PATH: `${dir}/bin${path.delimiter}${process.env.PATH}` } });
  beforeAll(() => {
    dir = mkdtempSync(path.join(tmpdir(), 'proof-gate-'));
    sh('init', '-q'); sh('config', 'user.email', 't@example.com'); sh('config', 'user.name', 't'); sh('config', 'commit.gpgsign', 'false'); sh('config', 'core.hooksPath', '/dev/null');
    sh('remote', 'add', 'origin', 'https://github.com/o/r.git');
    put('bin/gh', '#!/bin/sh\necho "[]"\n'); chmodSync(path.join(dir, 'bin/gh'), 0o755);
    put('.gitignore', '/bin/\n/proof/\n/finding.md\n'); sh('add', '.'); sh('commit', '-qm', 'base');
    sh('update-ref', 'refs/remotes/origin/main', 'HEAD');
  });
  afterAll(() => { rmSync(dir, { recursive: true, force: true }); });

  it.each([
    ['The buyer probably left.', 'cause has no file'],
    ['It failed because the job was off.', 'cause has no file'],
    ['Seen on December 22.', 'date has no query'],
    ['Seen on 2026-12-22.', 'date has no query'],
    ['Nobody owns this.', 'absence has no search'],
  ])('refuses a finding that says "%s"', (line, why) => {
    put('finding.md', `${line}\n`);
    const r = gate();
    expect(r.stdout).toContain(why);
    expect(r.status).toBe(1);
  });

  it('passes a finding whose cause, date and absence each carry their evidence', () => {
    put('finding.md', 'It failed because the job was off. file: vercel.json\nSeen 2026-12-22. query: cron_job_runs\nNobody owns it. search: git grep owner\n');
    expect(gate().status).toBe(0);
    rmSync(path.join(dir, 'finding.md'));
  });

  // Grok and Gemini on #3633: the pattern matched names with no customer screen behind them, which could never be proved.
  it('asks for no proof when the names match only files no customer sees, but does for the emails customers get', () => {
    const base = sh('rev-parse', 'HEAD');
    for (const f of ['src/app/api/cron/example/route.ts', 'src/app/api/health/route.ts', 'src/app/api/admin/x/route.ts', 'src/app/admin/dashboard/page.tsx', 'src/lib/alerts/send.unit.test.ts', 'tests/unit/alerts.test.ts', 'docs/dashboard.md', 'scripts/audit-ops-alert-delivery.mjs', 'supabase/migrations/20260101_alert.sql',
      'src/lib/ops/db-health-alert.ts', 'src/lib/billing/revocation-incomplete-alert.ts', 'src/lib/retired-route.ts', 'src/lib/supabase/alerts-schema.sql']) put(f, '1');
    put('src/app/api/cron/db-health-watch/route.ts', "import '@/lib/ops/db-health-alert'");
    put('src/app/api/cron/throughput-digest/route.ts', 'await sendEmail({ to: staff })');
    sh('add', '.'); sh('commit', '-qm', 'unseen');
    const r = gate();
    expect(r.stdout).toContain('no path a customer sees');
    expect(r.status).toBe(0);
    for (const [f, text] of [['src/app/api/cron/daily-alerts/route.ts', "import '@/lib/alerts/copy'; import '@/lib/cron-auth-alert'; await sendEmail({ to: user })"], ['src/lib/alerts/copy.ts', '1']]) {
      put(f, text); sh('add', '.'); sh('commit', '-qm', 'what a customer is sent');
      expect(gate().stdout, f).toContain('no screen proof');
      if (f.includes('/cron/')) sh('update-ref', 'refs/remotes/origin/main', 'HEAD');
    }
    sh('update-ref', 'refs/remotes/origin/main', 'HEAD');
    put('src/lib/cron-auth-alert.ts', '1'); sh('add', '.'); sh('commit', '-qm', 'plumbing the job uses');
    expect(gate().status).toBe(0);
    sh('update-ref', 'refs/remotes/origin/main', base);
    sh('reset', '-q', '--hard', base);
  });

  // Gemini on #3633: it judged the checked-out branch, not what was being pushed.
  it('judges what is pushed: a deletion, a tag or an earlier commit passes while HEAD holds an unproven route', () => {
    const base = sh('rev-parse', 'HEAD'); const zero = '0'.repeat(40);
    put('note.txt', '1'); sh('add', '.'); sh('commit', '-qm', 'unseen'); const unseen = sh('rev-parse', 'HEAD');
    put('src/app/api/app/b/route.ts', '1'); sh('add', '.'); sh('commit', '-qm', 'route'); const route = sh('rev-parse', 'HEAD');
    for (const line of [`(delete) ${zero} refs/heads/old ${unseen}`, `refs/tags/v1 ${route} refs/tags/v1 ${zero}`, `${unseen} ${unseen} refs/heads/f ${zero}`]) expect(gate(`${line}\n`).status, line).toBe(0);
    for (const line of [`refs/heads/f ${route} refs/heads/f ${zero}`, `(delete) ${zero} refs/heads/old ${unseen}\nrefs/heads/f ${route} refs/heads/f ${zero}`]) {
      const r = gate(`${line}\n`);
      expect(r.stdout, line).toContain('no screen proof');
      expect(r.status).toBe(1);
    }
    sh('checkout', '-q', unseen); // HEAD is clean, the pushed branch is not
    expect(gate(`refs/heads/f ${route} refs/heads/f ${zero}\n`).status).toBe(1);
    sh('checkout', '-q', '-'); sh('reset', '-q', '--hard', base);
  });

  it('refuses a route change at each missing piece, even inside a diff large enough to break a pipe', () => {
    put('src/app/api/app/a/route.ts', '1');
    for (let i = 0; i < 3000; i++) put(`src/zz/a-long-name-so-the-list-overflows-a-pipe-buffer-${i}.txt`, '');
    sh('add', '.'); sh('commit', '-qm', 'route');
    const head = sh('rev-parse', 'HEAD');
    const steps: Array<[() => void, string]> = [
      [() => {}, 'no screen proof'],
      [() => put('proof/screen.txt', `sha ${OLD}\nurl https://x\n`), 'proof is not this commit'],
      [() => put('proof/screen.txt', `sha ${head}\n`), 'no preview url'],
      [() => put('proof/screen.txt', `sha ${head}\nurl https://x\n`), 'no screenshot'],
      [() => put('proof/screen.png', 'x'), 'no open PR'],
    ];
    for (const [prepare, why] of steps) {
      prepare();
      const r = gate();
      expect(r.stdout).toContain(why);
      expect(r.status).toBe(1);
    }
  });

  it('refuses when origin/main cannot be read', () => {
    sh('update-ref', '-d', 'refs/remotes/origin/main');
    expect(gate().status).toBe(1);
  });

  it('fills proof/ from the PR body, and leaves out what the body lacks', async () => {
    const out = path.join(dir, 'filled');
    await writeProofFiles('no block', out, world());
    expect(existsSync(out)).toBe(false);
    await writeProofFiles(block({ screenshot: 'https://example.com/a.png' }), out, world());
    expect(readFileSync(path.join(out, 'screen.txt'), 'utf8')).toContain(`sha ${SHA}\nurl ${PREVIEW}\n`);
    expect(existsSync(path.join(out, 'screen.png'))).toBe(false);
    await writeProofFiles(block(), out, world({ type: 'text/html' }));
    expect(existsSync(path.join(out, 'screen.png'))).toBe(false);
    await writeProofFiles(block(), out, world());
    expect(existsSync(path.join(out, 'screen.png'))).toBe(true);
    // A link that fails, or an endless download that names no size, leaves no picture: not even the one from before.
    const endless = new ReadableStream({ pull(c) { c.enqueue(new Uint8Array(8 << 20)); } });
    for (const get of [async () => { throw new Error('offline'); }, async () => new Response(endless, { headers: { 'content-type': 'image/png' } })]) {
      writeFileSync(path.join(out, 'screen.png'), 'old');
      await writeProofFiles(block(), out, get as unknown as typeof fetch);
      expect(existsSync(path.join(out, 'screen.png'))).toBe(false);
    }
  });
});

describe('the findings issue', () => {
  const COMMENT = fileURLToPath(new URL('../../scripts/finding-check-comment.sh', import.meta.url));
  const WORKFLOW = readFileSync(fileURLToPath(new URL('../../.github/workflows/finding-check.yml', import.meta.url)), 'utf8');
  // A stand-in gh: serves the comment and one earlier mark by the check, and records every write.
  const judge = (body: string, earlier: string) => {
    const dir = mkdtempSync(path.join(tmpdir(), 'finding-'));
    writeFileSync(path.join(dir, 'body'), body);
    writeFileSync(path.join(dir, 'gh'), `#!/bin/bash
all="$*"
case "$*" in
  *"-X DELETE"*) echo "delete $4" >> "${dir}/log" ;;
  *"content="*) echo "react \${all##*content=}" >> "${dir}/log" ;;
  *"/reactions?"*) [[ "$*" == *'.content == "${earlier}"'* ]] && echo 55 ;;
  *"body=@"*) echo reply >> "${dir}/log"; cat "\${4#body=@}" >> "${dir}/log" ;;
  *) cat "${dir}/body" ;;
esac
exit 0
`); chmodSync(path.join(dir, 'gh'), 0o755);
    const r = spawnSync('bash', [COMMENT], { encoding: 'utf8', env: { ...process.env, REPO: 'o/r', ISSUE: '9', COMMENT_ID: '7', PATH: `${dir}${path.delimiter}${process.env.PATH}` } });
    const log = existsSync(path.join(dir, 'log')) ? readFileSync(path.join(dir, 'log'), 'utf8') : '';
    rmSync(dir, { recursive: true, force: true });
    return { status: r.status, log };
  };

  it('rejects a bare finding with every reason, and removes an earlier pass', () => {
    const { status, log } = judge('It broke because of a flag.\nSince 2026-12-01.\nNobody saw it.', '+1');
    expect(status).toBe(0);
    expect(log).toMatch(/delete .*\/7\/reactions\/55\nreact -1\nreply/);
    for (const why of ['cause has no file', 'date has no query', 'absence has no search', '#issuecomment-7']) expect(log).toContain(why);
  });

  it('passes a finding with its evidence, removes an earlier rejection, and does not reply', () => {
    const { log } = judge('It broke because of a flag. file: src/a.ts\n', '-1');
    expect(log).toMatch(/delete .*\/7\/reactions\/55\nreact \+1\n$/);
  });

  it('runs only on the labelled issue, from the default branch, and never puts comment text in a command', () => {
    expect(WORKFLOW).toContain("contains(github.event.issue.labels.*.name, 'findings')");
    expect(WORKFLOW).toContain('ref: ${{ github.event.repository.default_branch }}');
    expect(WORKFLOW).not.toContain('comment.body');
  });
});
