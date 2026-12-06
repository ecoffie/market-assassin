#!/usr/bin/env node
/**
 * MAP JOURNEY — AUTHENTICATED (simulated session; desktop 1440×1000).
 *   Standalone map → /app map panel · embed untouched · Pursuits/Proposal native · logo → home
 *   · forged token rejected → signed-out paint · account menu markup · protected route
 *
 * Refreshed 2026-12-04. The contract, as the code defines it today:
 *   - A signed-in visitor on the standalone /opportunity-map is SENT to `/app?panel=map&<same query>`
 *     (src/app/opportunity-map/app-shell.ts SIGNED_IN_APP_REDIRECT_JS; signed-in-app-redirect.unit.test.ts).
 *     `?embed=` and the app's own frame are untouched. (The old script asserted "zero navigations into /app",
 *     the 2026-08 cutover contract this redirect replaced on purpose.)
 *   - The account menu is exactly ACCOUNT_MENU_ITEMS (account-menu.ts) + Sign out.
 *   - The server rejects the simulated token (/api/app/me), so the page paints signed out and clears it.
 *     Sign-out itself is therefore NOT exercised here; maps-signout.unit.test.ts pins it.
 *
 * ⚠️ The session is a SIMULATED payload-shaped localStorage token (journey@example.com). It proves the
 * client-side contract only; it does not prove a real signed-in /app session or any server-side access.
 *
 *   JOURNEY_BASE=https://getmindy.ai node scripts/journey-authenticated.mjs
 */
import puppeteer from 'puppeteer';
import { readFileSync } from 'node:fs';
const B = process.env.JOURNEY_BASE || 'http://localhost:3000';
const src = (p) => readFileSync(new URL(`../${p}`, import.meta.url), 'utf8');

// Read the live constants so this follows the code instead of pinning a stale path.
const HOME = (src('src/lib/mindy/maps-home.ts').match(/MAPS_HOME_PATH: string = '([^']*)'/) || [, null])[1];
const MENU = [...src('src/app/opportunity-map/account-menu.ts')
  .matchAll(/\{ id: '(mindyAcct\w+)', label: [^,]+, href: '([^']+)'/g)].map(([, id, href]) => ({ id, href }));
console.log(`  (home = ${HOME}; menu items with literal hrefs = ${MENU.map((m) => m.id).join(', ')})`);

const b = await puppeteer.launch({ headless: 'new', args: ['--no-sandbox'] });
const pg = await b.newPage();
await pg.setViewport({ width: 1440, height: 1000 });
const navs = []; pg.on('framenavigated', (f) => { if (f === pg.mainFrame()) navs.push(f.url()); });
let fail = 0; const ok = (c, m) => { if (!c) fail++; console.log(`  ${c ? '✓' : '✗'} ${m}`); };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const url = () => new URL(pg.url());
const isApp = (u) => /^\/app(\/|$)/.test(new URL(u).pathname);

// A payload-shaped token: the pages decode the email FROM the payload, so a dummy string stays signed out.
const seed = () => pg.evaluate(() => {
  const p = btoa(JSON.stringify({ email: 'journey@example.com', exp: Date.now() + 900000, authLevel: '2fa' }))
    .replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
  localStorage.setItem('mi_beta_auth_token', p + '.sig');
  localStorage.setItem('mi_beta_email', 'journey@example.com');
});

console.log('\n  ── AUTHENTICATED JOURNEY ──');
ok(!!HOME && MENU.length > 0, 'read MAPS_HOME_PATH and ACCOUNT_MENU_ITEMS from source');
await pg.goto(B + '/opportunity-map/vault', { waitUntil: 'domcontentloaded', timeout: 60000 });
await seed();

// 1. STANDALONE MAP → APP MAP PANEL, query kept
await pg.goto(B + '/opportunity-map?naics=541512', { waitUntil: 'networkidle2', timeout: 90000 }).catch(() => {});
await sleep(1500);
ok(url().pathname === '/app' && url().searchParams.get('panel') === 'map',
  `signed-in standalone map is sent to the app map panel (${url().pathname}${url().search})`);
ok(url().searchParams.get('naics') === '541512', 'the map query survives the hand-off (naics=541512)');

// 2. EMBED IS UNTOUCHED
await pg.goto(B + '/opportunity-map?embed=1', { waitUntil: 'networkidle2', timeout: 90000 }).catch(() => {});
await sleep(1500);
ok(url().pathname === '/opportunity-map', `?embed= is not redirected (${url().pathname})`);

// 3. NATIVE WORK SURFACES
for (const [p, label] of [['/opportunity-map/pursuits', 'Pursuits'], ['/opportunity-map/proposal', 'Proposal']]) {
  await pg.goto(B + p, { waitUntil: 'networkidle2', timeout: 60000 });
  await sleep(1000);
  ok(url().pathname === p, `${label} reachable natively (${url().pathname})`);
}

// 4. LOGO → HOME
await pg.goto(B + '/opportunity-map/vault', { waitUntil: 'networkidle2', timeout: 60000 });
await sleep(1000);
const logoHref = await pg.evaluate(() => {
  const a = document.querySelector('a.zh-logo') || [...document.querySelectorAll('a')].find((x) => x.querySelector('img'));
  return a ? a.getAttribute('href') : null;
});
ok(logoHref === HOME, `logo returns home (href=${logoHref}, expected ${HOME})`);

// 5. A FORGED TOKEN IS NOT A SESSION. /api/app/me rejects the unsigned simulated token, so the page paints
// signed out: the account button becomes "Start 14-day free trial" (→ /pricing) and Sign out is hidden
// (account-menu.ts paintSignedOut). This is the server check working, and it is why this journey cannot
// drive the signed-in menu. That needs a real signed-in session, which agents never create.
await pg.waitForFunction(() => window.__mindySession === 'signed-out' || window.__mindySession === 'valid', { timeout: 15000 }).catch(() => {});
const sess = await pg.evaluate(() => ({
  verdict: window.__mindySession || null,
  btn: (document.getElementById('mindyAcctBtn')?.textContent || '').trim(),
  outHidden: (() => { const o = document.getElementById('mindyAcctOut'); return !o || getComputedStyle(o).display === 'none'; })(),
}));
ok(sess.verdict === 'signed-out', `the server does not accept a forged token (session verdict: ${sess.verdict})`);
ok(/trial|sign in/i.test(sess.btn) && sess.outHidden, `the page paints signed out ("${sess.btn}", Sign out hidden: ${sess.outHidden})`);

// The menu markup itself is static: every ACCOUNT_MENU_ITEMS entry is rendered with its href.
const menu = await pg.evaluate((ids) => ids.map((id) => {
  const a = document.getElementById(id);
  return { id, href: a ? a.getAttribute('href') : null };
}), MENU.map((m) => m.id));
const wrong = MENU.filter((m, i) => menu[i].href !== m.href);
ok(wrong.length === 0, `account menu markup matches ACCOUNT_MENU_ITEMS${wrong.length ? ` (wrong: ${wrong.map((w) => w.id).join(', ')})` : ''}`);

// 6. SIGN-OUT is NOT exercised here: for a rejected session the page never wires the Sign out handler
// (it clears the local token itself, checked below). The sign-out path (/api/auth/maps-signout, lands on
// MAPS_HOME_PATH, never /app) is pinned by src/app/opportunity-map/maps-signout.unit.test.ts; a browser
// proof needs a real signed-in session.

// 7. PROTECTED ROUTE WITH A REJECTED SESSION → local token cleared, sign-in offered, no stale content
await pg.goto(B + '/opportunity-map/vault', { waitUntil: 'networkidle2', timeout: 60000 });
await sleep(1200);
const after = await pg.evaluate(() => ({
  modal: typeof window.__mapsSignIn === 'function' || typeof window.openSignInModal === 'function',
  txt: (document.body.innerText || '').replace(/\s+/g, ' ').slice(0, 400),
  tok: localStorage.getItem('mi_beta_auth_token'),
}));
ok(!after.tok, 'the rejected token was cleared from the browser');
ok(after.modal, 'protected route offers the sign-in modal');
ok(/sign in/i.test(after.txt), 'shows signed-out content, not stale authenticated content');

await b.close();
console.log(fail ? `\n  ✗ AUTHENTICATED JOURNEY: ${fail} failed\n` : '\n  ✓ AUTHENTICATED JOURNEY CLEAN\n');
process.exit(fail ? 1 : 0);
