#!/usr/bin/env node
/**
 * Pre-push screen proof (Eric, 2026-12-22). A push that changes what a customer sees is refused unless the PR body
 * holds proof, for exactly the commit being pushed, that someone looked at the signed-in screen. There is no
 * "unverified" option: no proof, no push.
 *
 * Why: #3631 passed 28,178 tests while Refresh made a dashboard card disappear. Looking at the card found it.
 *
 * The proof block, in the PR body:
 *   ```screen-proof
 *   sha: <the full 40-character HEAD sha>
 *   preview: https://market-assassin-<...>-eric-coffies-projects.vercel.app/app
 *   account: <which test account was signed in>
 *   screenshot: <link to the image or recording uploaded to GitHub>
 *   ```
 *
 * What is checked, all fail-closed:
 *   1. exactly one block, every field filled, sha == the pushed commit == HEAD
 *   2. the preview itself says it runs that commit (the `maps-account-build` stamp on its /opportunity-map page)
 *   3. the screenshot link opens, is an image or video, and was uploaded AFTER that commit was made
 * What it cannot check: that the picture shows the right screen with real records. A person has to look.
 *
 * Run by scripts/pre-push-proof.sh, which passes on the hook's arguments and ref list, or `--pr <N>` on GitHub.
 *   --seen [args]   print the pushed files a customer sees, and check nothing (what counts has one definition: here)
 *   --from-pr <N>   copy that PR's proof block into proof/screen.txt and proof/screen.png, and check nothing
 */
import { execFileSync } from 'node:child_process';
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const PREVIEW_HOST = /^market-assassin-[a-z0-9-]+-eric-coffies-projects\.vercel\.app$/;
const PROOF_HOSTS = /^(github\.com|user-images\.githubusercontent\.com|private-user-images\.githubusercontent\.com)$/;
const OUR_EMAIL = /@(getmindy\.ai|govcongiants\.(com|org))$/i;
const NOT_PROOF = /\b(un-?verified|not verified|not checked|n\/a|none|tbd|todo|pending|skipped|waived)\b|[<>]/i;

// ── which paths a customer sees ───────────────────────────────────────────────────────────────────────────────────

const NOT_SHIPPED = /\.(unit\.|live\.)?(test|spec)\.[cm]?[jt]sx?$|(^|\/)(__tests__|__fixtures__|__snapshots__)\/|\.d\.ts$|\.md$/;
/** API folders no signed-in screen calls: operators, schedulers, provider callbacks, the MCP server, uptime. */
const NOT_A_SCREEN_API = /^src\/app\/api\/(admin|cron|webhooks|stripe-webhook|mcp|health)\//;
/** Machine-read endpoints under src/app: the MCP transport, sitemaps, robots, llms.txt. */
const MACHINE_READ = /^src\/app\/mcp\/\[transport\]\/|^src\/app\/(.*\/)?(sitemap|robots|llms)[^/]*(\/|$)|^public\/.*\.(txt|xml)$/;
const SCREEN = /^(src\/app\/(?!admin\/)|src\/components\/(?!admin\/)|public\/|src\/(proxy|middleware)\.ts$|(next|tailwind|postcss)\.config\.)/;

/** A page, a component, or an API a screen calls. */
export function isScreenFile(f) {
  return SCREEN.test(f) && !NOT_SHIPPED.test(f) && !NOT_A_SCREEN_API.test(f) && !MACHINE_READ.test(f);
}

/** A scheduled job that emails customers: they see the email. The throughput digest goes to staff. */
function emailsCustomers(f, text) {
  return /^src\/app\/api\/cron\/(?!throughput-digest\/).*route\.ts$/.test(f) && /\bsendEmail\(/.test(text);
}
/** What such a job uses counts only where its words and choices live; the rest is plumbing (sign-in, send limits). */
const EMAIL_CONTENT = /^src\/lib\/(alerts|briefings|saved-searches|mindy)\//;

const IMPORT = /(?:\bfrom\s*|\bimport\s*\(?\s*|\brequire\(\s*)['"]([^'"]+)['"]/g;
const SUFFIXES = ['', '.ts', '.tsx', '.mts', '.js', '.jsx', '.mjs', '.json', '/index.ts', '/index.tsx'];

function reach(roots, sources) {
  const seen = new Set(roots);
  const queue = [...seen];
  while (queue.length) {
    const file = queue.pop();
    for (const m of (sources.get(file) ?? '').matchAll(IMPORT)) {
      const base = m[1].startsWith('@/') ? `src/${m[1].slice(2)}`
        : m[1].startsWith('.') ? path.posix.join(path.posix.dirname(file), m[1]) : null;
      const hit = base && SUFFIXES.map((s) => base + s).find((p) => sources.has(p));
      if (hit && !seen.has(hit) && !NOT_SHIPPED.test(hit)) { seen.add(hit); queue.push(hit); }
    }
  }
  return seen;
}

/** Screen files and all they import, plus the jobs that email customers and their content. `sources`: path -> text. */
export function customerSeen(sources) {
  const files = [...sources.keys()];
  const jobs = files.filter((f) => !NOT_SHIPPED.test(f) && emailsCustomers(f, sources.get(f)));
  const emails = [...reach(jobs, sources)].filter((f) => jobs.includes(f) || EMAIL_CONTENT.test(f));
  return new Set([...reach(files.filter(isScreenFile), sources), ...emails]);
}

/** The changed files a customer sees, judged on both trees so a deleted file counts too. */
export function seenChanges(changed, before, after) {
  const seen = new Set([...customerSeen(before), ...customerSeen(after)]);
  return changed.filter((f) => seen.has(f));
}

// ── the proof block ───────────────────────────────────────────────────────────────────────────────────────────────

export function parseProof(body) {
  return [...String(body ?? '').replace(/\r/g, '').matchAll(/^```screen-proof[ \t]*\n([\s\S]*?)^```[ \t]*$/gm)].map((m) =>
    Object.fromEntries(m[1].split('\n').map((l) => /^\s*([a-z]+)\s*:\s*(.*?)\s*$/.exec(l)).filter(Boolean).map((x) => [x[1], x[2]])));
}

const urlOf = (s) => { try { const u = new URL(s); return u.protocol === 'https:' ? u : null; } catch { return null; } };

/** Reasons to refuse; an empty list means the proof holds. `get` is fetch, injected in tests. */
export async function proofProblems({ body, sha, committedAt, get = fetch }) {
  const blocks = parseProof(body);
  if (blocks.length !== 1) return [blocks.length ? `the PR body has ${blocks.length} screen-proof blocks; keep only the one for this commit` : 'the PR body has no screen-proof block'];
  const p = blocks[0];
  const out = [];
  for (const k of ['sha', 'preview', 'account', 'screenshot']) {
    if (!p[k]) out.push(`"${k}" is missing`);
  }
  if (p.account && NOT_PROOF.test(p.account)) out.push(`"account: ${p.account}" is not proof; there is no unverified option`);
  if (out.length) return out;
  if (p.sha !== sha) return [`the proof is for ${p.sha.slice(0, 12)}, but this push is ${sha.slice(0, 12)}. Look at the screen again on this commit`];
  if (p.account.includes('@') && !OUR_EMAIL.test(p.account)) out.push('"account" must be one of our test accounts; never put a customer email in a public PR');

  const preview = urlOf(p.preview);
  if (!preview || !PREVIEW_HOST.test(preview.hostname)) out.push('"preview" must be an https link to a market-assassin Vercel preview');
  else {
    try {
      const res = await get(`${preview.origin}/opportunity-map`, { signal: AbortSignal.timeout(30_000) });
      const stamp = /<!-- maps-account-build:\s*([0-9a-f]*)/i.exec(await res.text())?.[1] ?? '';
      if (stamp !== sha) out.push(stamp ? `the preview runs ${stamp.slice(0, 12)}, not ${sha.slice(0, 12)}` : `the preview does not say which commit it runs (HTTP ${res.status})`);
    } catch (e) { out.push(`the preview could not be opened (${e.message})`); }
  }

  const shot = urlOf(p.screenshot);
  if (!shot || !PROOF_HOSTS.test(shot.hostname)) out.push('"screenshot" must be an image or recording uploaded to GitHub');
  else {
    try {
      const res = await get(shot.href, { signal: AbortSignal.timeout(30_000) });
      const type = res.headers.get('content-type') ?? '';
      const uploaded = Date.parse(res.headers.get('last-modified') ?? '');
      await res.body?.cancel?.();
      if (!res.ok || !/^(image|video)\//.test(type)) out.push(`the screenshot link does not open as an image or video (HTTP ${res.status}, ${type || 'no type'})`);
      else if (Number.isNaN(uploaded)) out.push('the screenshot has no upload date, so it cannot be tied to this commit');
      else if (uploaded < committedAt) out.push('the screenshot was uploaded before this commit was made, so it shows an older version');
    } catch (e) { out.push(`the screenshot could not be opened (${e.message})`); }
  }
  return out;
}

// ── git and GitHub ────────────────────────────────────────────────────────────────────────────────────────────────

const git = (args, opts = {}) => execFileSync('git', args, { encoding: 'utf8', maxBuffer: 1 << 30, stdio: ['pipe', 'pipe', 'pipe'], ...opts });

/** path -> text of every source file in a commit (read from git, never from the working tree). */
export function readSources(ref, cwd = process.cwd()) {
  const rows = git(['ls-tree', '-r', '-z', ref], { cwd }).split('\0').map((l) => /^\d+ blob ([0-9a-f]+)\t(.*)$/s.exec(l)).filter(Boolean).filter((m) => m[2].startsWith('src/') || isScreenFile(m[2]));
  const code = rows.filter((m) => /\.[cm]?[jt]sx?$/.test(m[2]));
  const out = new Map(rows.map((m) => [m[2], '']));
  const buf = execFileSync('git', ['cat-file', '--batch'], { cwd, input: code.map((m) => m[1]).join('\n') + '\n', maxBuffer: 1 << 30 });
  let at = 0;
  for (const m of code) {
    const nl = buf.indexOf(10, at);
    const size = Number(buf.subarray(at, nl).toString().split(' ')[2]);
    out.set(m[2], buf.subarray(nl + 1, nl + 1 + size).toString());
    at = nl + 1 + size + 1;
  }
  return out;
}

/** The branches being pushed: git's ref list on stdin, or HEAD when run by hand. Deletions and tags carry no code. */
export function pushedRefs(stdin, head, branch) {
  if (stdin === null) return [{ sha: head, branch }];
  return stdin.split('\n').map((l) => l.trim().split(/\s+/)).filter((f) => f.length === 4)
    .filter(([, sha, ref]) => !/^0+$/.test(sha) && ref.startsWith('refs/heads/'))
    .map(([, sha, ref]) => ({ sha, branch: ref.slice('refs/heads/'.length) }));
}

const ghJson = (route) => JSON.parse(execFileSync('gh', ['api', route], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }));

function repoOf(remoteUrl) {
  const m = /github\.com[:/]([^/]+)\/([^/]+?)(?:\.git)?\/?$/.exec(remoteUrl);
  if (!m) throw new Error(`cannot tell the GitHub repository from ${remoteUrl.replace(/\/\/[^@/]*@/, '//')}`);
  return { owner: m[1], repo: m[2] };
}

function openPr(remoteUrl, branch) {
  const { owner, repo } = repoOf(remoteUrl);
  const prs = ghJson(`repos/${owner}/${repo}/pulls?state=open&head=${encodeURIComponent(`${owner}:${branch}`)}`);
  return prs.length === 1 ? prs[0] : null;
}

/** The PR body's proof, as the files scripts/pre-push-proof.sh reads. Judges nothing: missing parts stay missing. */
export async function writeProofFiles(body, dir, get = fetch) {
  const blocks = parseProof(body);
  if (blocks.length !== 1) return;
  const [p] = blocks;
  mkdirSync(dir, { recursive: true });
  writeFileSync(path.join(dir, 'screen.txt'), `sha ${p.sha ?? ''}\nurl ${p.preview ?? ''}\naccount ${p.account ?? ''}\n`);
  const file = path.join(dir, 'screen.png');
  rmSync(file, { force: true });
  const shot = urlOf(p.screenshot);
  if (!shot || !PROOF_HOSTS.test(shot.hostname)) return;
  try {
    const res = await get(shot.href, { signal: AbortSignal.timeout(60_000) });
    // Read into memory only what can be proof: an image or video within GitHub's own 100 MB upload limit.
    if (!res.ok || !/^(image|video)\//.test(res.headers.get('content-type') ?? '')) { await res.body?.cancel(); return; }
    const parts = [];
    let size = 0;
    for await (const part of res.body) {
      size += part.length;
      if (size > 100 * 2 ** 20) return; // leaving the loop cancels the download
      parts.push(part);
    }
    writeFileSync(file, Buffer.concat(parts));
  } catch (e) { console.log(`the screenshot could not be opened (${e.message})`); }
}

async function main() {
  const list = process.argv[2] === '--seen';
  const args = process.argv.slice(list ? 3 : 2);
  const [flag, number] = args;
  const byNumber = flag === '--pr' || flag === '--from-pr';
  if (byNumber && !/^\d+$/.test(number ?? '')) throw new Error(`${flag} needs a PR number`);
  const fromGit = !byNumber && args.length > 0;
  const url = (fromGit && args[1]) || git(['remote', 'get-url', 'origin']).trim();
  const { owner, repo } = byNumber ? repoOf(url) : {};
  const numbered = byNumber ? ghJson(`repos/${owner}/${repo}/pulls/${number}`) : null;
  if (flag === '--from-pr') return writeProofFiles(numbered.body, 'proof');
  const head = git(['rev-parse', 'HEAD']).trim();
  const refs = pushedRefs(fromGit ? readFileSync(0, 'utf8') : null, head, git(['rev-parse', '--abbrev-ref', 'HEAD']).trim());
  let refused = false;
  for (const { sha, branch } of refs) {
    const base = git(['merge-base', 'origin/main', sha]).trim();
    const changed = git(['diff', '--name-only', '--no-renames', '-z', base, sha]).split('\0').filter(Boolean);
    const seen = seenChanges(changed, readSources(base), readSources(sha));
    if (list) { for (const f of seen) console.log(f); continue; }
    if (!seen.length) { console.log(`${branch}: no path a customer sees (${changed.length} changed file(s))`); continue; }
    console.log(`${branch}: ${seen.length} changed file(s) a customer sees:`);
    for (const f of seen.slice(0, 8)) console.log(`  ${f}`);
    if (seen.length > 8) console.log(`  ... and ${seen.length - 8} more`);
    let problems;
    if (sha !== head) problems = [`you are pushing ${sha.slice(0, 12)} but HEAD is ${head.slice(0, 12)}; check out what you push`];
    else {
      const pr = numbered ?? openPr(url, branch);
      problems = pr
        ? await proofProblems({ body: pr.body, sha, committedAt: Number(git(['show', '-s', '--format=%ct', sha]).trim()) * 1000 })
        : [`no open PR for "${branch}". Push an empty first commit (git commit --allow-empty), open a draft PR, then add the proof to it`];
      if (!problems.length) { console.log(`  screen proof holds for ${sha} (PR ${pr.number})`); continue; }
    }
    refused = true;
    for (const p of problems) console.log(`REFUSED: ${p}`);
  }
  if (refused) {
    console.log(`
Deploy this commit to a preview (vercel deploy, never --prod), sign in with a test account, look at the screen, and
put this in the PR body. Then run: node scripts/prepush-screen-proof.mjs --from-pr <PR number>, and push again.
The PR stays a draft until then.

\`\`\`screen-proof
sha: ${head}
preview: https://market-assassin-...-eric-coffies-projects.vercel.app/app
account: ...
screenshot: https://github.com/user-attachments/assets/...
\`\`\``);
    process.exit(1);
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((e) => { console.log(`REFUSED: the screen-proof check could not run (${String(e.stderr || e.message).trim().split('\n')[0]})`); process.exit(1); });
}
