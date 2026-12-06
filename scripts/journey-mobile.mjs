#!/usr/bin/env node
/**
 * MAP JOURNEY — MOBILE (390×844, iPhone UA, touch). Signed out.
 *   Home → Map → Listing (bottom card)
 *
 * Refreshed 2026-12-04: `/today` is retired (307 → `/`, next.config.js), so the mobile front door is the
 * homepage. A tapped pin on a phone opens the bottom card #mCard (route.ts, MOBILE_JS), not a Leaflet
 * popup. A signed-out visitor is never navigated into /app.
 *
 *   JOURNEY_BASE=https://getmindy.ai node scripts/journey-mobile.mjs
 */
import puppeteer from 'puppeteer';
const B = process.env.JOURNEY_BASE || 'http://localhost:3000';
const b = await puppeteer.launch({ headless: 'new', args: ['--no-sandbox'] });
const pg = await b.newPage();
await pg.setViewport({ width: 390, height: 844, isMobile: true, hasTouch: true, deviceScaleFactor: 3 });
await pg.setUserAgent('Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1');

const navs = []; pg.on('framenavigated', (f) => { if (f === pg.mainFrame()) navs.push(f.url()); });
let fail = 0; const ok = (c, m) => { if (!c) fail++; console.log(`  ${c ? '✓' : '✗'} ${m}`); };
const path = () => new URL(pg.url()).pathname;
const isApp = (u) => /^\/app(\/|$)/.test(new URL(u).pathname);
const noOverflow = () => pg.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth + 2);

console.log('\n  ── MOBILE JOURNEY (390x844) ──');

// HOME
await pg.goto(B + '/', { waitUntil: 'networkidle2', timeout: 60000 });
ok(path() === '/', 'homepage loads on mobile');
ok(await noOverflow(), 'no horizontal overflow on the homepage');
const txt = (await pg.evaluate(() => document.body.innerText || '')).replace(/\s+/g, ' ');
ok(txt.length > 200, `homepage renders real content ("${txt.slice(0, 48)}…")`);

// MAP
await pg.goto(B + '/opportunity-map', { waitUntil: 'networkidle2', timeout: 90000 });
await pg.waitForSelector('.leaflet-marker-icon', { timeout: 45000 }).catch(() => {});
ok(path() === '/opportunity-map', 'map loads on mobile');
ok(await noOverflow(), 'no horizontal overflow on the map');
const pins = await pg.evaluate(() => document.querySelectorAll('.leaflet-marker-icon').length);
ok(pins > 0, `map renders pins on mobile (${pins})`);

// LISTING — the phone bottom card
const cardBefore = await pg.evaluate(() => (document.getElementById('mCardBody')?.innerText || '').trim().length);
await pg.evaluate(() => {
  const p = document.querySelector('.leaflet-marker-icon');
  if (p) p.dispatchEvent(new MouseEvent('click', { bubbles: true }));
});
await new Promise((r) => setTimeout(r, 2000));
const card = await pg.evaluate(() => {
  const c = document.getElementById('mCard');
  const body = (document.getElementById('mCardBody')?.innerText || '').trim();
  const r = c ? c.getBoundingClientRect() : null;
  return { len: body.length, inView: !!r && r.height > 0 && r.top < innerHeight, popup: !!document.querySelector('.leaflet-popup-content') };
});
ok(cardBefore === 0 && card.len > 0 && (card.inView || card.popup),
  `tapping a pin opens its listing (bottom card ${card.len} chars, in view: ${card.inView}, popup: ${card.popup})`);
ok(path() === '/opportunity-map', 'opening a listing stays on the map');
ok(!navs.some(isApp), 'zero navigations into /app on mobile (signed out)');

await pg.screenshot({ path: '/tmp/mobile-map.png' });
await b.close();
console.log(fail ? `\n  ✗ MOBILE JOURNEY: ${fail} failed\n` : '\n  ✓ MOBILE JOURNEY CLEAN\n');
process.exit(fail ? 1 : 0);
