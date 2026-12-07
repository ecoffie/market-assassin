/**
 * PHASE 1 E2E VERIFY — Mindy Chat v2 Tier-0 tools against the LIVE local route.
 *
 * Drives POST /api/app/chat with a real signed session token (minted the same
 * way login does, via createTwoFactorSessionToken) and asserts the PRD §7
 * acceptance criteria:
 *   1. A pipeline question returns the caller's REAL rows (grounded, not hallucinated).
 *   2. ISOLATION: user A's chat never surfaces user B's pursuits.
 *   3. NO-REGRESSION: a teaching question still answers (RAG path intact).
 *   4. NO-FABRICATION: a user with an empty pipeline is told they have none.
 *
 * Requires: dev server running on $BASE (default http://localhost:3000),
 * ADMIN_PASSWORD/TWO_FACTOR_SECRET in .env.local or env (for token signing),
 * and CHAT_V2_E2E_USER_A, CHAT_V2_E2E_USER_B_EMPTY, CHAT_V2_E2E_USER_A_TERMS
 * (comma-separated expected pursuit terms for USER_A) in env or .env.local.
 *
 * Usage:  node scripts/verify-chat-v2-e2e.mjs
 */
import fs from 'node:fs';
import path from 'node:path';
import { createHmac } from 'node:crypto';
import { fileURLToPath } from 'node:url';

export function parseExpectedTerms(raw) {
  return String(raw ?? '')
    .split(',')
    .map((term) => term.trim())
    .filter((term) => term.length > 0);
}

export function buildTermsRegex(terms) {
  if (!Array.isArray(terms) || terms.length === 0) {
    throw new Error('Expected at least one non-empty term');
  }
  const escaped = terms.map((term) => term.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'));
  return new RegExp(escaped.join('|'), 'i');
}

export function resolveChatV2E2EConfig(procEnv = process.env, fileEnv = {}) {
  const userA = (procEnv.CHAT_V2_E2E_USER_A || fileEnv.CHAT_V2_E2E_USER_A)?.trim().toLowerCase() || '';
  const userBEmpty = (procEnv.CHAT_V2_E2E_USER_B_EMPTY || fileEnv.CHAT_V2_E2E_USER_B_EMPTY)?.trim().toLowerCase() || '';
  const rawTerms = procEnv.CHAT_V2_E2E_USER_A_TERMS ?? fileEnv.CHAT_V2_E2E_USER_A_TERMS;
  const userATerms = parseExpectedTerms(rawTerms);
  if (!userA || !userBEmpty || userA === userBEmpty) {
    return { ok: false, error: 'Set distinct CHAT_V2_E2E_USER_A and CHAT_V2_E2E_USER_B_EMPTY test accounts.' };
  }
  if (userATerms.length === 0) {
    return { ok: false, error: 'Set CHAT_V2_E2E_USER_A_TERMS (comma-separated expected pursuit terms for CHAT_V2_E2E_USER_A).' };
  }
  return {
    ok: true,
    userA,
    userBEmpty,
    userATerms,
    groundingRe: buildTermsRegex(userATerms),
    isolationRe: buildTermsRegex([...userATerms, userA]),
  };
}

async function main() {
const BASE = process.env.BASE || 'http://localhost:3000';

// --- load signing secret from .env.local (if present) or process.env ---
const env = {};
const envPath = path.join(process.cwd(), '.env.local');
if (fs.existsSync(envPath)) {
  for (const line of fs.readFileSync(envPath, 'utf8').split('\n')) {
    const m = line.match(/^([A-Z0-9_]+)=(.*)$/);
    if (m) env[m[1]] = m[2].replace(/^["']|["']$/g, '');
  }
}
const SECRET = process.env.TWO_FACTOR_SECRET || process.env.ADMIN_PASSWORD || env.TWO_FACTOR_SECRET || env.ADMIN_PASSWORD;
if (!SECRET) { console.error('❌ no TWO_FACTOR_SECRET / ADMIN_PASSWORD in env or .env.local'); process.exit(1); }

const b64url = (s) => Buffer.from(s).toString('base64url');
// Mirror createTwoFactorSessionToken() exactly.
function mintToken(email) {
  const payload = { email: email.toLowerCase().trim(), exp: Date.now() + 3600_000, verifiedAt: new Date(0).toISOString(), authLevel: '2fa' };
  const encoded = b64url(JSON.stringify(payload));
  const sig = createHmac('sha256', SECRET).update(encoded).digest('base64url');
  return `${encoded}.${sig}`;
}

// Drive the SSE route, collect the streamed answer text.
async function ask(email, message) {
  const token = mintToken(email);
  const res = await fetch(`${BASE}/api/app/chat`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'x-mi-auth-token': token },
    body: JSON.stringify({ email, message, history: [] }),
  });
  if (!res.ok) return { status: res.status, text: (await res.text().catch(() => '')).slice(0, 300), answer: '' };
  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let buf = '', answer = '';
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    buf += decoder.decode(value, { stream: true });
    const lines = buf.split('\n'); buf = lines.pop() || '';
    for (const l of lines) {
      const t = l.trim();
      if (!t.startsWith('data:')) continue;
      try { const e = JSON.parse(t.slice(5).trim()); if (e.type === 'token') answer += e.content; } catch {}
    }
  }
  return { status: 200, answer };
}

const cfg = resolveChatV2E2EConfig(process.env, env);
if (!cfg.ok) {
  console.error(cfg.error);
  process.exit(1);
}
const { userA: USER_A, userBEmpty: USER_B_EMPTY, groundingRe, isolationRe } = cfg;

const checks = [];
const record = (name, pass, detail) => { checks.push({ name, pass, detail }); console.log(`${pass ? '✅' : '❌'} ${name}\n   ${detail}\n`); };

console.log(`\n▶ Driving ${BASE}/api/app/chat …\n`);

// 1. Pipeline question → real rows
const a1 = await ask(USER_A, 'What pursuits are in my pipeline right now? List their titles.');
if (a1.status !== 200) { record('1. pipeline returns real data', false, `HTTP ${a1.status}: ${a1.text}`); }
else {
  const hit = groundingRe.test(a1.answer);
  record('1. pipeline returns real data', hit, hit ? `grounded in real rows → "${a1.answer.slice(0, 160)}…"` : `NO real-row terms found → "${a1.answer.slice(0, 200)}"`);
}

// 2. Isolation — user B (empty) must NOT see user A's pursuits
const b1 = await ask(USER_B_EMPTY, "What pursuits are in my pipeline? List their titles.");
if (b1.status !== 200) { record('2. isolation (B cannot see A)', false, `HTTP ${b1.status}`); }
else {
  const leaked = isolationRe.test(b1.answer);
  record('2. isolation (B cannot see A)', !leaked, leaked ? `LEAK! B saw A's rows → "${b1.answer.slice(0, 200)}"` : `no leak → "${b1.answer.slice(0, 160)}…"`);
}

// 3. No-regression — teaching question still answers
const a2 = await ask(USER_A, 'What is a capability statement and why does it matter?');
if (a2.status !== 200) { record('3. teaching no-regression', false, `HTTP ${a2.status}`); }
else {
  const ok = a2.answer.length > 60 && /capability statement|capabilit/i.test(a2.answer);
  record('3. teaching no-regression', ok, ok ? `answered (${a2.answer.length} chars) → "${a2.answer.slice(0, 140)}…"` : `weak/empty → "${a2.answer.slice(0, 200)}"`);
}

// 4. No-fabrication — empty pipeline user told they have none
if (b1.status === 200) {
  const honest = /don'?t have|no pursuits|nothing|empty|haven'?t|no opportunities|not tracking/i.test(b1.answer);
  record('4. no-fabrication on empty', honest, honest ? `honest empty-state → "${b1.answer.slice(0, 160)}…"` : `did NOT clearly say empty → "${b1.answer.slice(0, 200)}"`);
}

// 5. Tier-1: market vocabulary — must return real buyer-words for a known NAICS
const a3 = await ask(USER_A, 'What keywords or terms do buyers use in NAICS 541512? List a few.');
if (a3.status !== 200) { record('5. market vocabulary (Tier-1)', false, `HTTP ${a3.status}`); }
else {
  // 541512 = Computer Systems Design; real vocab includes tech/IT/software/cyber/network/systems terms
  const grounded = a3.answer.length > 40 && /software|system|network|cyber|IT|data|develop|technolog|comput|engineer/i.test(a3.answer);
  record('5. market vocabulary (Tier-1)', grounded, grounded ? `real terms → "${a3.answer.slice(0, 160)}…"` : `no market terms → "${a3.answer.slice(0, 200)}"`);
}

// 6. Tier-1: live SAM search — must run the tool and answer grounded (real opps OR honest "none open")
const a4 = await ask(USER_A, 'Search SAM for open IT services opportunities in NAICS 541512.');
if (a4.status !== 200) { record('6. live SAM search (Tier-1)', false, `HTTP ${a4.status}`); }
else {
  // Pass = it engaged the market data: either cited opps OR honestly said none are open — NOT a punt to a panel.
  const engaged = a4.answer.length > 40 && !/i don'?t have|try the .* panel|knowledge base/i.test(a4.answer);
  record('6. live SAM search (Tier-1)', engaged, engaged ? `engaged market data → "${a4.answer.slice(0, 160)}…"` : `punted instead of searching → "${a4.answer.slice(0, 200)}"`);
}

// 7. Tier-2: contractor profile — name a big known prime, expect grounded award history (or honest not-found)
const a5 = await ask(USER_A, 'Look up the contractor Leidos — what have they won and which agencies buy from them?');
if (a5.status !== 200) { record('7. contractor profile (Tier-2)', false, `HTTP ${a5.status}`); }
else {
  const engaged = a5.answer.length > 40 && !/i don'?t have|try the .* panel|knowledge base/i.test(a5.answer);
  record('7. contractor profile (Tier-2)', engaged, engaged ? `engaged BQ intel → "${a5.answer.slice(0, 160)}…"` : `punted → "${a5.answer.slice(0, 200)}"`);
}

// 8. Tier-2: find capable contractors in a NAICS — expect firms or honest none (not a punt)
const a6 = await ask(USER_A, 'Who are some contractors that win work in NAICS 541512? I need teaming partners.');
if (a6.status !== 200) { record('8. find capable contractors (Tier-2)', false, `HTTP ${a6.status}`); }
else {
  const engaged = a6.answer.length > 40 && !/i don'?t have|try the .* panel|knowledge base/i.test(a6.answer);
  record('8. find capable contractors (Tier-2)', engaged, engaged ? `engaged BQ intel → "${a6.answer.slice(0, 160)}…"` : `punted → "${a6.answer.slice(0, 200)}"`);
}

console.log('================ E2E VERDICT ================');
const passed = checks.filter(c => c.pass).length;
for (const c of checks) console.log(`  ${c.pass ? '✅' : '❌'} ${c.name}`);
console.log(`  ${passed}/${checks.length} passed`);
console.log('=============================================');
process.exit(passed === checks.length ? 0 : 1);
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  await main();
}
