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
 * domains (.gov / .mil) and noreply addresses. The EMAIL rule skips test files and fixtures (deliberate placeholder
 * people, measured: 269 of 269 email hits in a week of main were fixtures); the CREDENTIAL rules apply everywhere. A reviewed exception carries `secret-scan: allow` on the same line, visible in the diff.
 * GATE_BASE_REF overrides origin/main (used by the gate's own replay eval).
 * Runs on EVERY push and is never cached. An unknown base fails CLOSED (blocks) rather than scanning nothing.
 */
import { execFileSync } from 'node:child_process';
import path from 'node:path';

export const SECRET_PATTERNS = [
  ['stripe live key', /\b[rs]k_live_[0-9A-Za-z]{10,}/],
  ['stripe webhook secret', /\bwhsec_[0-9A-Za-z]{20,}/],
  ['JWT', /\beyJ[A-Za-z0-9_-]{10,}\.eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}/],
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
  'example.com', 'example.org', 'example.net', 'test.com', 'test', 'invalid', 'localhost', 'email.com', 'domain.com',
  'getmindy.ai', 'mail.getmindy.ai', 'govcongiants.com', 'govconedu.com', 'anthropic.com', 'users.noreply.github.com',
];
const ALLOWED_SUFFIXES = ['.gov', '.mil', '.test', '.example', '.invalid', '.localhost'];
/** Obvious placeholders: acme.*, yourcompany.com / company.com, and one- or two-letter domains (a.com, x.org). */
const PLACEHOLDER_DOMAIN = /^(acme\.[a-z]+|(your)?company\.com|[a-z]{1,2}\.(com|org|net|co|io))$/;
/** Test files and fixtures hold deliberate placeholder people; the EMAIL rule skips them (credential rules do not). */
export const FIXTURE_PATH = /(\.test\.[cm]?[jt]sx?$)|(__fixtures__\/)|(^tests\/)|(\/fixtures\/)/;
const ALLOW_MARKER = 'secret-scan: allow';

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
  if (!FIXTURE_PATH.test(file)) for (const m of line.match(EMAIL) ?? []) if (!emailAllowed(m)) out.push(`email address (${m.replace(/^(.).*@/, '$1***@')})`);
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

function selfTest() {
  const errs = [];
  const check = (c, m) => { if (!c) errs.push(m); };
  const fakes = {
    'stripe live key': 'const k = "sk_live_' + 'abcdefghijklmnop1234";',
    'JWT': 'token: "eyJhbGciOiJIUzI1NiJ9.eyJyb2xlIjoic2VydmljZV9yb2xlIn0.' + 'abcdefghijklmnopqrstu"',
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
  check(scanLine('src/a.unit.test.ts', 'jane@' + 'gmail.com fixture').length === 0, 'test fixtures skip the email rule');
  check(scanLine('docs/notes.md', 'customer jane@' + 'gmail.com').length === 1, 'a personal email in docs is caught');
  check(scanLine('src/a.unit.test.ts', 'sk_live_' + 'abcdefghijklmnop1234').length === 1, 'credential rules still apply in tests');
  check(scanLine('src/a.ts', 'x@' + 'widgets-inc.com // secret-scan: allow').length === 0, 'the allow marker is honoured');
  check(scanLine('src/a.ts', 'const STRIPE_KEY = process.env.STRIPE_SECRET_KEY; // sk_test_ placeholder').length === 0, 'env reads and test-key prefixes pass');
  const diff = ['+++ b/src/x.ts', '@@ -0,0 +10,2 @@', '+ok line', '+leak sk_live_' + 'abcdefghijklmnop1234', '+++ b/README.md', '@@ -1 +1 @@', '-old', '+new'].join('\n');
  const f = scanDiff(diff, ['.env.local', '.env.example', 'certs/server.pem']);
  check(f.some((x) => x.file === 'src/x.ts' && x.line === 11 && x.what === 'stripe live key'), `line numbers are right (${JSON.stringify(f)})`);
  check(f.filter((x) => x.what === 'secret-bearing file added').map((x) => x.file).join() === '.env.local,certs/server.pem', '.env.local and .pem block; .env.example passes');
  check(scanDiff('-removed sk_live_' + 'abcdefghijklmnop1234').length === 0, 'removed lines are not findings');
  for (const e of errs) console.log(`  ✗ ${e}`);
  console.log(errs.length ? `pushed-secrets self-test: ${errs.length} failure(s)` : 'pushed-secrets self-test: ok');
  process.exit(errs.length ? 1 : 0);
}

const git = (...a) => execFileSync('git', a, { encoding: 'utf8', maxBuffer: 256 * 1024 * 1024, stdio: ['ignore', 'pipe', 'pipe'] });

const isMain = process.argv[1] && path.resolve(process.argv[1]) === path.resolve(new URL(import.meta.url).pathname);
if (isMain) {
  const argv = process.argv.slice(2);
  if (argv.includes('--self-test')) selfTest();
  let base;
  try {
    base = argv.includes('--base') ? git('rev-parse', argv[argv.indexOf('--base') + 1]).trim() : git('merge-base', process.env.GATE_BASE_REF || 'origin/main', 'HEAD').trim();
  } catch {
    console.log('✗ pushed-secrets: cannot find the merge base with origin/main; refusing to scan nothing (fetch origin main, then push again)');
    process.exit(1);
  }
  const diff = git('diff', '-U0', '--no-color', '--diff-filter=AM', base, 'HEAD');
  const added = git('diff', '--name-only', '--diff-filter=A', base, 'HEAD').split('\n').filter(Boolean);
  const findings = scanDiff(diff, added);
  if (!findings.length) { console.log(`✓ pushed-secrets: no credential, secret file or customer email in lines added since ${base.slice(0, 8)}`); process.exit(0); }
  console.log(`✗ pushed-secrets: ${findings.length} finding(s) in lines added since ${base.slice(0, 8)}:`);
  for (const f of findings.slice(0, 40)) console.log(`  ${f.file}${f.line ? `:${f.line}` : ''}  ${f.what}`);
  console.log(`  Remove it (rotate any real credential), or for a reviewed false positive add "${ALLOW_MARKER}" to that line.`);
  process.exit(1);
}
