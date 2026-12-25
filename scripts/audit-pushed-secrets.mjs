#!/usr/bin/env node
/**
 * Pre-push secret/PII scan (lighter gate, 2026-12-05). This repository is PUBLIC. docs/agents/prepush-gate.md.
 *
 *   node scripts/audit-pushed-secrets.mjs              # scan the lines this branch ADDS since its merge base with origin/main
 *   node scripts/audit-pushed-secrets.mjs --base <ref> # scan against another base
 *   node scripts/audit-pushed-secrets.mjs --self-test
 *
 * Blocks (exit 1) on an added line that holds a credential shape (live Stripe/webhook keys, JWTs, AWS/Google/GitHub/
 * Slack/OpenAI/Anthropic keys, Slack webhooks, private keys, a database URL with a password), an added secret-bearing
 * FILE (.env*, *.pem, *.key, id_rsa), or an email address outside the allowlist (customer PII).
 * Allowed: example/test/invalid domains, obvious placeholders (acme.*, a.com), our own domains, public government
 * domains (.gov / .mil) and noreply addresses. The EMAIL rule skips test files (deliberate placeholder people, measured:
 * 269 of 269 email hits in a week of main were in tests) but NOT __fixtures__ (scraped pages can hold real addresses;
 * 0 email lines there in that week). The CREDENTIAL rules apply everywhere. A reviewed exception carries `secret-scan: allow` on the same line, visible in the diff.
 * GATE_BASE_REF overrides origin/main ONLY together with GATE_REPLAY_EVAL=1 (the gate's own replay eval); set alone it is
 * refused (exit 1), so it can never narrow a real push to nothing.
 * Renames and copies are scanned as delete + add (--no-renames): a file renamed to .env.local, or renamed and edited,
 * is never skipped.
 * Runs on EVERY push and is never cached. An unknown base fails CLOSED (blocks) rather than scanning nothing.
 */
import { execFileSync } from 'node:child_process';
import { mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const SECRET_PATTERNS = [
  ['stripe live key', /\b[rs]k_live_[0-9A-Za-z]{10,}/],
  ['stripe webhook secret', /\bwhsec_[0-9A-Za-z]{20,}/],
  ['JWT', /\beyJ[A-Za-z0-9_-]{10,}\.eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}/],
  ['Supabase secret key', /\bsb_secret_[A-Za-z0-9_-]{16,}/],
  ['AWS access key', /\bAKIA[0-9A-Z]{16}\b/],
  ['Google API key', /\bAIza[0-9A-Za-z_-]{35}\b/],
  ['GitHub token', /\bgh[pousr]_[A-Za-z0-9]{36,}\b/],
  ['GitHub fine-grained token', /\bgithub_pat_[A-Za-z0-9_]{40,}/],
  ['Slack token', /\bxox[abprs]-[A-Za-z0-9-]{10,}/],
  ['Slack webhook', /hooks\.slack\.com\/services\/T[A-Z0-9]+\/B[A-Z0-9]+\/[A-Za-z0-9]+/],
  ['Anthropic key', /\bsk-ant-[A-Za-z0-9_-]{20,}/],
  ['OpenAI key', /\bsk-(proj-)?[A-Za-z0-9]{32,}/],
  ['private key', /-----BEGIN (RSA |EC |OPENSSH |DSA |PGP )?PRIVATE KEY( BLOCK)?-----/],
  ['database URL with password', /\b(postgres(ql)?|mysql|mongodb(\+srv)?|redis):\/\/[^\s:/@]+:[^\s@/]{3,}@/],
];

export const SECRET_FILES = [/(^|\/)\.env($|\.(?!example$|sample$|template$)[^/]+$)/, /\.pem$/, /\.p12$/, /(^|\/)id_(rsa|ed25519|ecdsa)$/, /\.key$/];

export const EMAIL = /[A-Za-z0-9._%+-]+@([A-Za-z0-9-]+\.)+[A-Za-z]{2,}/g;
export const ALLOWED_EMAIL_DOMAINS = [
  'example.com', 'example.org', 'example.net', 'test', 'invalid', 'localhost',
  'getmindy.ai', 'mail.getmindy.ai', 'govcongiants.com', 'govconedu.com', 'anthropic.com', 'users.noreply.github.com',
];
const ALLOWED_SUFFIXES = ['.gov', '.mil', '.test', '.example', '.invalid', '.localhost'];
/** Obvious placeholders: acme.*, yourcompany.com / company.com, and one- or two-letter domains (a.com, x.org). */
const PLACEHOLDER_DOMAIN = /^(acme\.[a-z]+|(your)?company\.com|[a-z]{1,2}\.(com|org|net|co|io))$/;
/** Test files and fixtures hold deliberate placeholder people; the EMAIL rule skips them (credential rules do not). */
export const FIXTURE_PATH = /(\.test\.[cm]?[jt]sx?$)|(^tests\/)/;
const ALLOW_MARKER = 'secret-scan: allow';
/** Personal mailboxes are flagged EVERYWHERE, test files included (Reviewer A on #3011): a fixture person needs no
 * real provider; a deliberate freemail fixture carries the allow marker. */
export const PERSONAL_MAIL = /@(gmail|googlemail|yahoo|ymail|outlook|hotmail|live|msn|icloud|me|mac|aol|proton|protonmail|gmx|zoho)\.[a-z.]+$/i;

export function emailAllowed(addr) {
  const [local, domain = ''] = addr.toLowerCase().split('@');
  if (/^(no-?reply|noreply\+.*|donotreply)$/.test(local)) return true;
  if (ALLOWED_EMAIL_DOMAINS.some((d) => domain === d || domain.endsWith(`.${d}`))) return true;
  if (PLACEHOLDER_DOMAIN.test(domain)) return true;
  return ALLOWED_SUFFIXES.some((s) => domain.endsWith(s));
}

/** Pure: findings for one added line of `file`. */
export function scanLine(file, line) {
  if (line.includes(ALLOW_MARKER)) return [];
  const out = [];
  for (const [name, re] of SECRET_PATTERNS) if (re.test(line)) out.push(name);
  for (const m of line.match(EMAIL) ?? []) if (PERSONAL_MAIL.test(m) || (!FIXTURE_PATH.test(file) && !emailAllowed(m))) out.push(`email address (${m.replace(/^(.).*@/, '$1***@')})`);
  return out;
}

/** Pure: parse `git diff -U0` output into findings. */
export function scanDiff(diffText, addedFiles = []) {
  const findings = [];
  for (const f of addedFiles) if (SECRET_FILES.some((re) => re.test(f))) findings.push({ file: f, line: 0, what: 'secret-bearing file added' });
  let file = null;
  let lineNo = 0;
  for (const raw of diffText.split('\n')) {
    if (raw.startsWith('+++ ')) { file = raw.slice(4).replace(/^b\//, ''); continue; }
    const hunk = raw.match(/^@@ -\d+(?:,\d+)? \+(\d+)/);
    if (hunk) { lineNo = Number(hunk[1]); continue; }
    if (raw.startsWith('+') && file && file !== '/dev/null') {
      for (const what of scanLine(file, raw.slice(1))) findings.push({ file, line: lineNo, what });
      lineNo += 1;
    }
  }
  return findings;
}

/** The base to scan from. Throws (caller blocks) on a refused override or an unknown merge base. */
export function resolveBase(env, argv, gitFn) {
  if (argv.includes('--base')) return gitFn('rev-parse', argv[argv.indexOf('--base') + 1]).trim();
  if (env.GATE_BASE_REF && env.GATE_REPLAY_EVAL !== '1') {
    throw new Error('GATE_BASE_REF is honoured only with GATE_REPLAY_EVAL=1 (the replay eval); unset it to push');
  }
  return gitFn('merge-base', env.GATE_BASE_REF || 'origin/main', 'HEAD').trim();
}

/** Findings for every line added between base and head. Renames and copies count as delete + add. */
export function scanRange(base, head, gitFn) {
  const diff = gitFn('diff', '-U0', '--no-color', '--no-renames', '--diff-filter=AM', base, head);
  const added = gitFn('diff', '--name-only', '--no-renames', '--diff-filter=A', base, head).split('\n').filter(Boolean);
  return scanDiff(diff, added);
}

const throwsWith = (fn, re) => { try { fn(); return false; } catch (e) { return re.test(e.message); } };

function selfTest() {
  const errs = [];
  const check = (c, m) => { if (!c) errs.push(m); };
  const fakes = {
    'stripe live key': 'const k = "sk_live_' + 'abcdefghijklmnop1234";',
    'JWT': 'token: "eyJhbGciOiJIUzI1NiJ9.eyJyb2xlIjoic2VydmljZV9yb2xlIn0.' + 'abcdefghijklmnopqrstu"',
    'Supabase secret key': 'const k = "sb_secret_' + 'abcdefghijklmnop1234";',
    'AWS access key': 'AKIA' + 'ABCDEFGHIJKLMNOP',
    'Slack webhook': 'https://hooks.slack.com/services/' + 'T0000/B0000/abcdefghij',
    'private key': '-----BEGIN ' + 'PRIVATE KEY-----',
    'database URL with password': 'postgres://user:' + 'hunter22@db.host:5432/x', // secret-scan: allow (self-test fixture, not an address)
    'Anthropic key': 'sk-ant-' + 'api03-abcdefghijklmnopqrstuv',
  };
  for (const [name, line] of Object.entries(fakes)) check(scanLine('src/a.ts', line).includes(name), `${name} is caught`);
  check(scanLine('src/a.ts', 'contact jane.doe@' + 'widgets-inc.com').some((w) => w.startsWith('email')), 'a customer email is caught');
  check(scanLine('src/a.ts', 'from: hello@getmindy.ai, co: someone@army.mil, x: a@example.com').length === 0, 'allowed domains pass');
  check(scanLine('src/a.ts', 'noreply@widgets-inc.com').length === 0, 'noreply passes');
  check(scanLine('src/a.ts', 'a@x.com, b@acme.io, you@yourcompany.com').length === 0, 'placeholder domains pass');
  check(scanLine('src/a.unit.test.ts', 'jane@' + 'widgets-inc.com fixture').length === 0, 'test fixtures skip the business-email rule');
  check(scanLine('src/a.unit.test.ts', 'jane@' + 'gmail.com fixture').length === 1, 'a personal mailbox is flagged even in tests');
  check(scanLine('src/a.unit.test.ts', 'jane@' + 'gmail.com // secret-scan: allow').length === 0, 'a marked freemail fixture passes');
  check(scanLine('docs/notes.md', 'customer jane@' + 'gmail.com').length === 1, 'a personal email in docs is caught');
  check(scanLine('src/a.unit.test.ts', 'sk_live_' + 'abcdefghijklmnop1234').length === 1, 'credential rules still apply in tests');
  check(scanLine('src/a.ts', 'x@' + 'widgets-inc.com // secret-scan: allow').length === 0, 'the allow marker is honoured');
  check(scanLine('src/a.ts', 'const STRIPE_KEY = process.env.STRIPE_SECRET_KEY; // sk_test_ placeholder').length === 0, 'env reads and test-key prefixes pass');
  check(scanLine('src/a.ts', 'const pub = "sb_publishable_' + 'abcdefghijklmnop1234"; // sb_secret_...').length === 0, 'publishable key and short sb_secret_ doc placeholder pass');
  const diff = ['+++ b/src/x.ts', '@@ -0,0 +10,2 @@', '+ok line', '+leak sk_live_' + 'abcdefghijklmnop1234', '+++ b/README.md', '@@ -1 +1 @@', '-old', '+new'].join('\n');
  const f = scanDiff(diff, ['.env.local', '.env.example', 'certs/server.pem']);
  check(f.some((x) => x.file === 'src/x.ts' && x.line === 11 && x.what === 'stripe live key'), `line numbers are right (${JSON.stringify(f)})`);
  check(f.filter((x) => x.what === 'secret-bearing file added').map((x) => x.file).join() === '.env.local,certs/server.pem', '.env.local and .pem block; .env.example passes');
  check(scanDiff('-removed sk_live_' + 'abcdefghijklmnop1234').length === 0, 'removed lines are not findings');
  // Renames/copies (Reviewer B on #3011): a real throwaway repository, so git's own rename detection is exercised.
  const dir = mkdtempSync(path.join(tmpdir(), 'pushed-secrets-'));
  // ⚠️ Inside a git hook, GIT_DIR / GIT_INDEX_FILE / GIT_WORK_TREE point at the REAL repository and override -C. Without
  // stripping them, this fixture committed into the branch being pushed (caught by the gate itself, 2026-12-05).
  const cleanEnv = Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith('GIT_')));
  const g = (...a) => execFileSync('git', ['-C', dir, '-c', 'user.name=t', '-c', 'user.email=t@example.com', ...a], { encoding: 'utf8', env: cleanEnv, stdio: ['ignore', 'pipe', 'pipe'] });
  try {
    g('init', '-q');
    // Belt and braces: never write unless git agrees the repository IS the throwaway directory.
    const gitDir = g('rev-parse', '--absolute-git-dir').trim();
    if (!gitDir.startsWith(realpathSync(dir))) throw new Error(`fixture repository resolved to ${gitDir}, not ${dir}; refusing to commit`);
    const body = Array.from({ length: 40 }, (_, i) => `const line${i} = ${i};`).join('\n') + '\n';
    writeFileSync(path.join(dir, 'config.ts'), body);
    writeFileSync(path.join(dir, 'lib.ts'), body);
    g('add', '.'); g('commit', '-qm', 'base');
    const base = g('rev-parse', 'HEAD').trim();
    g('mv', 'config.ts', '.env.local');
    g('mv', 'lib.ts', 'moved.ts');
    writeFileSync(path.join(dir, 'moved.ts'), body + 'export const k = "sk_live_' + 'abcdefghijklmnop1234";\n');
    g('add', '-A'); g('commit', '-qm', 'rename');
    const afterRename = g('rev-parse', 'HEAD').trim();
    writeFileSync(path.join(dir, 'copied.ts'), body + 'export const k2 = "sk_live_' + 'zyxwvutsrqponmlk9876";\n');
    g('add', '-A'); g('commit', '-qm', 'copy');
    check(/C\d*\t/.test(g('diff', '--name-status', '-C', '--find-copies-harder', afterRename, 'HEAD')), 'fixture really is a copy for git');
    check(scanRange(afterRename, 'HEAD', g).some((x) => x.file === 'copied.ts' && x.what === 'stripe live key'), 'copy + edit adding a key is caught');
    check(/R\d*\t/.test(g('diff', '--name-status', '-M', base, 'HEAD')), 'fixture really is a rename for git');
    const f = scanRange(base, 'HEAD', g);
    check(f.some((x) => x.file === '.env.local' && x.what === 'secret-bearing file added'), `rename to .env.local is caught (${JSON.stringify(f)})`);
    check(f.some((x) => x.file === 'moved.ts' && x.what === 'stripe live key'), 'rename + edit adding a key is caught');
    check(throwsWith(() => resolveBase({ GATE_BASE_REF: 'HEAD' }, [], g), /GATE_REPLAY_EVAL/), 'GATE_BASE_REF alone is refused');
    check(resolveBase({ GATE_BASE_REF: base, GATE_REPLAY_EVAL: '1' }, [], g) === base, 'GATE_BASE_REF is honoured inside the replay eval');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }

  for (const e of errs) console.log(`  ✗ ${e}`);
  console.log(errs.length ? `pushed-secrets self-test: ${errs.length} failure(s)` : 'pushed-secrets self-test: ok');
  process.exit(errs.length ? 1 : 0);
}

const git = (...a) => execFileSync('git', a, { encoding: 'utf8', maxBuffer: 256 * 1024 * 1024, stdio: ['ignore', 'pipe', 'pipe'] });

const isMain = (() => {
  if (!process.argv[1]) return false;
  try {
    return realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url));
  } catch {
    return path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url));
  }
})();
if (isMain) {
  const argv = process.argv.slice(2);
  if (argv.includes('--self-test')) selfTest();
  let base;
  try {
    base = resolveBase(process.env, argv, git);
  } catch (e) {
    console.log(`✗ pushed-secrets: ${/GATE_REPLAY_EVAL/.test(e.message) ? e.message : 'cannot find the merge base with origin/main; refusing to scan nothing (fetch origin main, then push again)'}`);
    process.exit(1);
  }
  const findings = scanRange(base, 'HEAD', git);
  if (!findings.length) { console.log(`✓ pushed-secrets: no credential, secret file or customer email in lines added since ${base.slice(0, 8)}`); process.exit(0); }
  console.log(`✗ pushed-secrets: ${findings.length} finding(s) in lines added since ${base.slice(0, 8)}:`);
  for (const f of findings.slice(0, 40)) console.log(`  ${f.file}${f.line ? `:${f.line}` : ''}  ${f.what}`);
  console.log(`  Remove it (rotate any real credential), or for a reviewed false positive add "${ALLOW_MARKER}" to that line.`);
  process.exit(1);
}
