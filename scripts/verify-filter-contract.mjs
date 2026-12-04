#!/usr/bin/env node
/**
 * The five-way filter contract.
 *
 *   filter state → returned records → displayed count → URL/state → visible controls
 *
 * All five must describe the SAME universe. If any one disagrees, the feature is broken
 * from the user's perspective — even when the query is perfect.
 *
 * WHY THIS EXISTS (2026-08-23): a demo attendee reported "I cant filter with 333612."
 * The filter was correct. The query was correct. Every rendered card was 333612. But the
 * header said "3,555 results" when the true total was 805, so the user applied the filter,
 * watched the count barely move, and concluded nothing happened.
 *
 * That is a worse failure than a broken filter, because the user cannot distinguish it from
 * one. The system performed the correct action and then displayed evidence that the action
 * had failed.
 *
 * This test is deliberately GENERIC across facets — the same defect can hit agency, state,
 * posted date, strategy, horizon, set-aside. A one-off regression for 333612 would have
 * caught this instance and missed the class.
 *
 * Usage:
 *   node scripts/verify-filter-contract.mjs                      # all cases
 *   node scripts/verify-filter-contract.mjs --case naics-333612  # one case
 *   node scripts/verify-filter-contract.mjs --base http://localhost:3000
 *   node scripts/verify-filter-contract.mjs --self-test          # case table only: no DB, no browser
 *
 * Exit 0 = every contract holds. Exit 1 = at least one facet lies to the user.
 *
 * ⚠️ SCOPE — READ BEFORE "FIXING" THE PRODUCT BECAUSE THIS TEST FAILED.
 *
 *   The DISPLAYED count is VIEWPORT-SCOPED. The truth query here is NATIONWIDE.
 *
 * They are therefore NOT expected to match exactly. A nationwide truth is the right tool for
 * DRIFT DETECTION — it catches "displayed 3,555 when the real answer is 139" (342% off, the
 * defect this file was written for). It is the WRONG tool for exact parity: a 10-20% gap is
 * usually just rows sitting outside the bbox.
 *
 * If you need exact equality, pass the SAME bbox to both sides. Do not change the product to
 * satisfy a nationwide comparison, and do not loosen the tolerance to make the suite green --
 * a near-threshold failure is a prompt to look, not a defect and not noise.
 */
import puppeteer from 'puppeteer';
import { createClient } from '@supabase/supabase-js';
import { config } from 'dotenv';
config({ path: '.env.local' });

const args = process.argv.slice(2);
const argOf = (f, d) => { const i = args.indexOf(f); return i >= 0 ? args[i + 1] : d; };
const BASE = argOf('--base', 'https://getmindy.ai');
const ONLY = argOf('--case', null);
const TOLERANCE = Number(argOf('--tolerance', '0.15')); // displayed count may differ by ≤15%
const SELF_TEST = args.includes('--self-test');

// --self-test checks the case table without credentials, so no client is built for it.
const db = SELF_TEST ? null : createClient(
  process.env.NEXT_PUBLIC_SUPABASE_URL,
  process.env.SUPABASE_SERVICE_ROLE_KEY,
  { auth: { persistSession: false } },
);

/**
 * Each case declares the facet under test, the URL that applies it, how to count the truth
 * in the database, and how to recognise a conforming card in the DOM.
 *
 * `truth` sums the SAME sources the map draws from. Counting only one table is how you get
 * a green test and an angry user.
 */
const SET_ASIDE_CASES = [
  { key: 'SDVOSB', codes: ['SDVOSBC', 'SDVOSBS', 'VSA', 'VSB', 'SDVOSB'], rc: 'SDVOSB', labels: ['SDVOSB', 'VOSB', 'VSB'] },
  { key: 'SDVOSB_ONLY', codes: ['SDVOSBC', 'SDVOSBS', 'SDVOSB'], rc: 'SDVOSB', labels: ['SDVOSB'] },
  { key: 'VOSB', codes: ['VSA', 'VSS'], rc: 'VOSB', labels: ['VOSB'] },
  { key: 'VSB', codes: ['VSB'], rc: 'VSB', labels: ['VSB'] },
];

const CASES = [
  {
    name: 'naics-333612',
    facet: 'NAICS',
    url: '/opportunity-map?q=333612',
    // The reported bug, counted the way the MAP counts: open SAM + mappable recompete + forecast.
    truth: async () => sumSources('naics_code', 'eq', '333612'),
    cardMatches: (text) => /NAICS\s*\n?\s*333612/.test(text),
    extractCodes: (text) => [...text.matchAll(/NAICS\s*\n?\s*(\d{4,6})/g)].map((m) => m[1]),
  },
  {
    name: 'naics-541512',
    facet: 'NAICS',
    url: '/opportunity-map?q=541512',
    truth: async () => sumSources('naics_code', 'eq', '541512'),
    cardMatches: (text) => /NAICS\s*\n?\s*541512/.test(text),
    extractCodes: (text) => [...text.matchAll(/NAICS\s*\n?\s*(\d{4,6})/g)].map((m) => m[1]),
  },
  {
    name: 'naics-5digit-33361',
    facet: 'NAICS (5-digit)',
    url: '/opportunity-map?q=33361',
    // Guards the SECOND defect found on 2026-08-23: map-data.ts treats length>=6 as exact
    // while map-filters.ts treats length<=4 as prefix, so 5-digit codes diverge between the
    // two paths. 928 records across 177 distinct codes carry 5-digit NAICS.
    truth: async () => sumSources('naics_code', 'like', '33361%'),
    cardMatches: (text) => /NAICS\s*\n?\s*33361/.test(text),
    extractCodes: (text) => [...text.matchAll(/NAICS\s*\n?\s*(\d{4,6})/g)].map((m) => m[1]),
    expectPrefix: '33361',
  },
  // Set-aside split (2026-11-22, matches the merged #2333 design). Legacy `?setAside=SDVOSB` keeps
  // its FROZEN code list (VSA and VSB included: saved searches store the bare key), so its cards can
  // pin as SDVOSB, VOSB or VSB. The new checkboxes: SDVOSB_ONLY, VOSB = VSA + VSS only (VSB is Very
  // Small Business, NOT veteran-owned), and VSB. Truth = open SAM by set_aside_code + mappable
  // recompete by the set_aside_type value the recompete adapter sends (SDVOSB_ONLY→SDVOSB,
  // VOSB→VOSB; VSB passes through unchanged as VSB).
  ...SET_ASIDE_CASES.map((x) => ({
    name: `setaside-${x.key.toLowerCase()}`,
    facet: 'Set-aside',
    url: `/opportunity-map?setAside=${x.key}`,
    truth: async () => sumSetAside(x.codes, x.rc),
    cardMatches: (text) => x.labels.includes(text.replace(/^NAICS\n/, '').trim()),
    // Case-INSENSITIVE: the card label is CSS text-transform:uppercase (template.html `.st .k`), and
    // Chrome's innerText applies it, so the page text reads "SET-ASIDE". The old case-sensitive regex
    // could never match, which is why every set-aside case reported "no result cards rendered".
    extractCodes: (text) => [...text.matchAll(/set-aside\s*\n?\s*(SDVOSB|VOSB|VSB)\b/gi)].map((m) => m[1].toUpperCase()),
  })),
];

/**
 * Set-aside truth, scoped to what a `?setAside=` link SHOWS.
 *
 * A link with no `q` and no `horizon` isolates the OPEN horizon (opportunity-map/route.ts, the deep-link
 * restore: `__isolateHorizon(_mode)` when the link states no horizons). So the displayed count is the Open
 * headline only, and the truth here is the Open headline's own filters (api/app/opportunity-map/route.ts
 * totalForFilters + map-filters.ts): active, deadline still ahead, has map coordinates, set_aside_code in
 * the list. The old truth also added every mapped recompete and counted inactive and unmapped SAM rows,
 * so it compared a different universe (VOSB: 3 shown vs 4 open SAM rows + 24 recompetes never requested).
 *
 * Not mirrored, so a small gap remains expected: the headline counts DISTINCT listings
 * (canonical-listing.ts: one per solicitation number), this counts rows.
 * Recompetes are measured and reported in `parts` as NOT SHOWN by this link, never added to the total.
 */
async function sumSetAside(codes, rcValue) {
  const parts = {};
  let total = 0;
  const sam = await db.from('sam_opportunities').select('*', { count: 'exact', head: true })
    .in('set_aside_code', codes).eq('active', true).gt('response_deadline', new Date().toISOString())
    .not('map_lat', 'is', null);
  // A null count with no error is UNKNOWN (e.g. a missing relation), never 0. The truth is then unusable.
  if (sam.error) { parts.sam_open_mapped = `ERR ${sam.error.message}`; total = NaN; }
  else if (sam.count === null) { parts.sam_open_mapped = 'UNKNOWN (null count)'; total = NaN; }
  else { parts.sam_open_mapped = sam.count; total += sam.count; }
  const rc = await db.from('recompete_opportunities').select('*', { count: 'exact', head: true })
    .eq('set_aside_type', rcValue).is('quality_flag', null).not('map_lat', 'is', null);
  parts.recompete_not_shown_by_this_link = rc.error ? `ERR ${rc.error.message}`
    : rc.count === null ? 'UNKNOWN (null count)'
    : rc.count === 0 ? `0 (no row stores set_aside_type=${rcValue}; measured)` : rc.count;
  return { total, parts };
}

/**
 * Count a facet across every source the map unions, not just one table.
 *
 * IMPORTANT: this must apply the SAME eligibility filters the map applies, or the "truth" is
 * not the truth the user should see. It does NOT apply the viewport bbox -- see the scope note
 * at the top of this file. Nationwide truth detects drift; it does not prove exact parity. Recompete plots only mappable, non-flagged rows — an
 * earlier version of this script counted raw rows (118) against the map's correct 91 and
 * would have reported a passing fix as broken.
 */
async function sumSources(col, op, val) {
  const tables = [
    // SAM: the map plots OPEN opportunities. Counting all-time rows overstates it ~17x
    // (333612 is 681 all-time, 39 still open) and would report a correct fix as broken.
    { t: 'sam_opportunities', eligible: (q) => q.gte('response_deadline', new Date().toISOString()) },
    { t: 'agency_forecasts', eligible: (q) => q },
    // Mirrors applyFilters() in src/app/api/app/recompete-map/route.ts.
    { t: 'recompete_opportunities', eligible: (q) => q.is('quality_flag', null).not('map_lat', 'is', null) },
  ];
  const parts = {};
  let total = 0;
  for (const { t, eligible } of tables) {
    let q = db.from(t).select('*', { count: 'exact', head: true });
    q = op === 'like' ? q.like(col, val) : q.eq(col, val);
    const { count, error } = await eligible(q);
    if (error) { parts[t] = `ERR ${error.message}`; continue; }
    parts[t] = count ?? 0;
    total += count ?? 0;
  }
  return { total, parts };
}

async function runCase(browser, c) {
  const page = await browser.newPage();
  await page.setViewport({ width: 1440, height: 900 });

  const apiCalls = [];
  page.on('response', (r) => {
    const u = r.url();
    if (/\/api\/.*(map|opportunit)/i.test(u)) apiCalls.push({ url: u, status: r.status() });
  });

  const url = BASE + c.url;
  await page.goto(url, { waitUntil: 'networkidle0', timeout: 60000 });
  await new Promise((r) => setTimeout(r, 5000)); // let the map settle

  const dom = await page.evaluate(() => ({
    text: document.body.innerText,
    href: location.href,
  }));

  const truth = await c.truth();
  const codes = c.extractCodes(dom.text);
  const distinct = [...new Set(codes)];
  const displayedRaw = (dom.text.match(/([\d,]+)\s+results/) || [])[1];
  const displayed = displayedRaw ? Number(displayedRaw.replace(/,/g, '')) : null;

  const failures = [];

  // (2) returned records — every rendered card must belong to the filtered universe.
  const stray = c.expectPrefix
    ? distinct.filter((x) => !x.startsWith(c.expectPrefix))
    : distinct.filter((x) => !c.cardMatches(`NAICS\n${x}`));
  // Cards are VIEWPORT-scoped. When every match sits outside the current view, the page says so and
  // offers "Show matching locations" (e.g. VOSB: "3 opportunities match your filters in other locations").
  // That is an honest empty view, not a missing card list: it passes only when the page's own number
  // equals the displayed count.
  const elsewhere = Number(((dom.text.match(/([\d,]+) opportunit\w* match(?:es)? your filters in other locations/) || [])[1] || '').replace(/,/g, '')) || null;
  const outOfView = !distinct.length && elsewhere != null && displayed != null && elsewhere === displayed;
  if (!distinct.length && !outOfView) failures.push('no result cards rendered');
  if (stray.length) failures.push(`cards outside the filter: ${stray.join(', ')}`);

  // (3) displayed count — the defect this file was written for.
  if (displayed == null) {
    failures.push('no result count found in the DOM');
  } else if (truth.total > 0) {
    const drift = Math.abs(displayed - truth.total) / truth.total;
    if (drift > TOLERANCE) {
      // Distinguish "the count is lying" from "the two sides are scoped differently". A 3.4x
      // gap is a defect; a gap just over the line is usually the viewport-vs-nationwide
      // boundary effect. Same exit code either way -- the difference is what the reader does
      // next, and a message that says "inspect" stops people reflexively raising TOLERANCE.
      const nearThreshold = drift < TOLERANCE * 2;
      const pct = (drift * 100).toFixed(1);
      failures.push(
        nearThreshold
          ? `Count differs by ${pct}% — displayed ${displayed.toLocaleString()} vs nationwide truth ` +
            `${truth.total.toLocaleString()}. POSSIBLE BBOX-SCOPE VARIANCE (displayed is ` +
            `viewport-scoped, truth is nationwide). Inspect before changing tolerance or the product.`
          : `COUNT LIES: displayed ${displayed.toLocaleString()} vs true ${truth.total.toLocaleString()} ` +
            `(${pct}% off) — far beyond bbox variance. A user reads this as "the filter did nothing".`,
      );
    }
  }

  // (4) URL/state — the filter must survive in a shareable, reloadable address.
  const qv = c.url.split('q=')[1];
  if (qv && !dom.href.includes(qv)) failures.push(`URL lost the filter: ${dom.href}`);

  // (5) visible controls — the applied filter must be visible as a chip/term, or the user
  // cannot tell what is applied, and cannot clear it.
  if (qv && !dom.text.includes(qv)) failures.push('applied filter is not visible anywhere in the UI');

  // (1) filter state reached the API at all.
  const filtered = apiCalls.filter((a) => qv && a.url.includes(qv));
  if (qv && !filtered.length) failures.push('no API call carried the filter');
  const bad = filtered.filter((a) => a.status >= 400);
  if (bad.length) failures.push(`API errors: ${bad.map((b) => b.status).join(', ')}`);

  await page.close();

  return {
    name: c.name,
    facet: c.facet,
    pass: failures.length === 0,
    failures,
    displayed,
    truth: truth.total,
    truthParts: truth.parts,
    distinctCodes: distinct,
    cards: codes.length,
    note: outOfView ? `all ${elsewhere} matches are outside the current view; the page says so and offers "Show matching locations"` : null,
  };
}

/** --self-test: the set-aside case table matches the merged design. No DB, no browser. */
function selfTest() {
  const byName = Object.fromEntries(CASES.map((c) => [c.name, c]));
  const errs = [];
  const check = (ok, msg) => { if (!ok) errs.push(msg); };
  const vosb = SET_ASIDE_CASES.find((x) => x.key === 'VOSB');
  check(vosb && vosb.codes.join() === 'VSA,VSS', `VOSB codes must be VSA,VSS (got ${vosb?.codes})`);
  check(byName['setaside-vosb'] && !byName['setaside-vosb'].cardMatches('NAICS\nVSB'), 'a VSB card must not satisfy the VOSB filter');
  const legacy = byName['setaside-sdvosb'];
  check(legacy && legacy.cardMatches('NAICS\nVSB'), 'legacy SDVOSB must accept VSB cards (VSB stays in the frozen list)');
  check(legacy && legacy.extractCodes('Set-aside\nVSB\nSet-aside\nVOSB').join() === 'VSB,VOSB', 'extractCodes must capture VSB');
  // The rendered label is CSS-uppercased, so innerText says SET-ASIDE: extraction must still find the cards.
  check(legacy && legacy.extractCodes('SET-ASIDE\nSDVOSB\nSET-ASIDE\nVOSB').join() === 'SDVOSB,VOSB', 'extractCodes must read the uppercase SET-ASIDE label');
  check(byName['setaside-vosb'] && byName['setaside-vosb'].extractCodes('SET-ASIDE\nVOSB').join() === 'VOSB', 'VOSB extraction works on the uppercase label');
  const vsb = byName['setaside-vsb'];
  check(vsb && vsb.url === '/opportunity-map?setAside=VSB', 'a setaside-vsb case must exist for the new VSB key');
  check(vsb && vsb.cardMatches('NAICS\nVSB') && !vsb.cardMatches('NAICS\nVOSB'), 'setaside-vsb accepts VSB cards only');
  const v = SET_ASIDE_CASES.find((x) => x.key === 'VSB');
  check(v && v.codes.join() === 'VSB' && v.rc === 'VSB', 'VSB truth = SAM VSB + recompete set_aside_type VSB');
  for (const e of errs) console.log(`  ✗ ${e}`);
  console.log(errs.length ? `\nself-test: ${errs.length} failure(s)\n` : '\nself-test: case table matches the merged design\n');
  process.exit(errs.length ? 1 : 0);
}

(async () => {
  if (SELF_TEST) selfTest();
  const cases = ONLY ? CASES.filter((c) => c.name === ONLY) : CASES;
  if (!cases.length) { console.error(`No case named "${ONLY}"`); process.exit(1); }

  console.log(`\nFilter contract — ${BASE}`);
  console.log('filter state → returned records → displayed count → URL/state → visible controls\n');

  const browser = await puppeteer.launch({ headless: 'new' });
  const results = [];
  for (const c of cases) {
    try {
      results.push(await runCase(browser, c));
    } catch (e) {
      results.push({ name: c.name, facet: c.facet, pass: false, failures: [`threw: ${e.message}`] });
    }
  }
  await browser.close();

  for (const r of results) {
    console.log(`${r.pass ? '  ✓' : '  ✗'} ${r.name}  [${r.facet}]`);
    if (r.truth != null) {
      console.log(`      cards ${r.cards} · distinct ${JSON.stringify(r.distinctCodes)}`);
      console.log(`      displayed ${r.displayed?.toLocaleString() ?? '—'} · true ${r.truth.toLocaleString()} ${JSON.stringify(r.truthParts)}`);
    }
    if (r.note) console.log(`      · ${r.note}`);
    for (const f of r.failures) console.log(`      ✗ ${f}`);
  }

  const failed = results.filter((r) => !r.pass);
  console.log(`\n${results.length - failed.length}/${results.length} contracts hold.\n`);
  process.exit(failed.length ? 1 : 0);
})();
