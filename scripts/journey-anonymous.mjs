#!/usr/bin/env node
/**
 * MAP JOURNEY — ANONYMOUS (desktop 1440×1000).
 *   Home → Open the map → Map → Listing → Players (gated) → sign-in modal
 *
 * The contract, as the code defines it today (refreshed 2026-12-04; the old script still asserted the
 * retired 2026-08 "/today front door, no /app link anywhere" cutover):
 *   - `/` serves the marketing homepage (next.config.js rewrite to /home); `/today` is a 307 to `/`.
 *   - A signed-out visitor browses the standalone map and is NEVER navigated into /app
 *     (src/app/opportunity-map/app-shell.ts redirects only when a session token is present).
 *   - Players is gated: `__playersGate` opens the in-map sign-in modal and does not half-switch the
 *     dataset (.cursor/skills/map-contract-verify/SKILL.md, dimension 6).
 * A visible "Sign in" / "App" link to /app is allowed now (map-rail-app-link.unit.test.ts); what must not
 * happen is an automatic navigation into /app for a signed-out visitor.
 *
 *   JOURNEY_BASE=https://getmindy.ai node scripts/journey-anonymous.mjs
 */
import puppeteer from 'puppeteer';
const B = process.env.JOURNEY_BASE || 'http://localhost:3000';
const b = await puppeteer.launch({ headless: 'new', args: ['--no-sandbox'] });
const pg = await b.newPage();
await pg.setViewport({ width: 1440, height: 1000 });

const navs = [];
pg.on('framenavigated', (f) => { if (f === pg.mainFrame()) navs.push(f.url()); });
let fail = 0;
const ok = (c, m) => { if (!c) fail++; console.log(`  ${c ? '✓' : '✗'} ${m}`); };
const path = () => new URL(pg.url()).pathname;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const isApp = (u) => /^\/app(\/|$)/.test(new URL(u).pathname);

console.log('\n  ── ANONYMOUS JOURNEY ──');

// 1. FRONT DOOR
await pg.goto(B + '/today', { waitUntil: 'networkidle2', timeout: 60000 });
ok(path() === '/', `/today redirects to the homepage (${path()})`);
const home = (await pg.evaluate(() => document.body.innerText || '')).replace(/\s+/g, ' ');
ok(home.length > 200, `homepage renders content ("${home.slice(0, 50)}…")`);
const mapHref = await pg.evaluate(() => {
  const a = [...document.querySelectorAll('a[href]')]
    .filter((x) => x.offsetParent !== null)
    .find((x) => new URL(x.href, location.href).pathname === '/opportunity-map');
  return a ? a.getAttribute('href') : null;
});
ok(!!mapHref, `homepage links straight to the live map (${mapHref})`);

// 2. MAP — the real standalone map, not a marketing page whose URL merely contains the word.
await pg.goto(B + (mapHref || '/opportunity-map'), { waitUntil: 'networkidle2', timeout: 90000 });
await pg.waitForSelector('.leaflet-marker-icon', { timeout: 45000 }).catch(() => {});
ok(path() === '/opportunity-map', `reached the map (${path()})`);
const pins = await pg.evaluate(() => document.querySelectorAll('.leaflet-marker-icon').length);
ok(pins > 0, `map renders pins (${pins})`);

// 3. LISTING — click a pin; a popup (desktop) opens.
await pg.evaluate(() => {
  const p = document.querySelector('.leaflet-marker-icon');
  if (p) p.dispatchEvent(new MouseEvent('click', { bubbles: true }));
});
const popup = await pg.waitForSelector('.leaflet-popup-content', { timeout: 10000 }).then(() => true).catch(() => false);
ok(popup, 'clicking a pin opens its listing');
ok(path() === '/opportunity-map', 'opening a listing stays on the map');

// 4. PLAYERS — gated for a signed-out visitor: the sign-in modal opens, the dataset does not switch.
const opt = await pg.evaluate(() => {
  const s = document.getElementById('fltDataset');
  return s ? [...s.options].map((o) => o.value) : [];
});
ok(opt.includes('companies'), `Players is offered in the dataset control (${opt.join(',')})`);
const modalShown = () => pg.evaluate(() => {
  const w = document.querySelector('#lgmWrap,#lgmOv');
  return !!w && getComputedStyle(w).display !== 'none' && getComputedStyle(w).visibility !== 'hidden';
});
ok(!(await modalShown()), 'the sign-in modal is closed before Players is chosen');
const beforePlayers = navs.length;
await pg.evaluate(() => { if (typeof window.onDatasetChange === 'function') window.onDatasetChange('companies'); });
await sleep(1500);
const gate = { shown: await modalShown(), mode: await pg.evaluate(() => window.__mapMode || null) };
ok(gate.shown, 'Players opens the in-map sign-in modal');
ok(gate.mode !== 'companies', `the dataset did not half-switch before sign-in (mode=${gate.mode})`);
ok(!navs.slice(beforePlayers).some(isApp), 'Players did not navigate into /app');
ok(await pg.evaluate(() => typeof window.openSignInModal === 'function'), 'the in-page sign-in modal API is present');

console.log(`\n  navigations: ${navs.map((u) => u.replace(B, '') || '/').join(' → ')}`);
const appNavs = navs.filter(isApp);
ok(appNavs.length === 0, `zero navigations into /app for a signed-out visitor (found ${appNavs.length})`);

await b.close();
console.log(fail ? `\n  ✗ ANONYMOUS JOURNEY: ${fail} check(s) failed\n` : '\n  ✓ ANONYMOUS JOURNEY CLEAN\n');
process.exit(fail ? 1 : 0);
