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
 *   node scripts/verify-filter-contract.mjs --json out.json      # also write every result as JSON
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
const JSON_OUT = argOf('--json', null); // write every case result (both sides + truth parts) to this file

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
 * Open is counted as DISTINCT listings, like the headline (canonical-listing.ts: one per solicitation number).
 * Recompetes are measured and reported in `parts` as NOT SHOWN by this link, never added to the total.
 */
async function sumSetAside(codes, rcValue) {
  const parts = {};
  let total = 0;
  // The Open headline counts DISTINCT listings (canonical-listing.ts), so the truth does too (rows over-count:
  // 329 rows were 261 listings for SDVOSB, 2026-12-04). Unknown (a failed page) is never a partial count.
  const open = await countOpenListings((q) => q.in('set_aside_code', codes));
  if (open.error) { parts.open_listings_mapped = `ERR ${open.error}`; total = NaN; }
  else if (open.value === null) { parts.open_listings_mapped = 'UNKNOWN'; total = NaN; }
  else { parts.open_listings_mapped = open.value; total += open.value; }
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
/** Federal fiscal year for a date (FY starts Oct 1): the map's "current FY" (discovery contextFor). */
export function fiscalYearFor(d) {
  return d.getUTCMonth() >= 9 ? d.getUTCFullYear() + 1 : d.getUTCFullYear();
}
/** MAPS_POLICY forecast: current + future FY, and undated (discovery/plan.ts fOps, FY..FY+15). */
export function forecastFyOrExpr(fy) {
  const years = [];
  for (let y = fy; y <= fy + 15; y++) years.push(`fiscal_year.ilike.%${y}%`);
  return `fiscal_year.is.null,${years.join(',')}`;
}
/** MAPS_POLICY recompete window: period end in [today, today + 18 months] (discovery/plan.ts rOps). */
export function recompeteWindow(d, months = 18) {
  const today = d.toISOString().slice(0, 10);
  const end = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + months, d.getUTCDate())).toISOString().slice(0, 10);
  return { from: today, to: end };
}
/** One listing per solicitation number, else per notice id (canonical-listing.ts, what the Open headline counts). */
export function listingKey(r) {
  const sol = String(r.solicitation_number ?? '').trim().toUpperCase();
  return sol ? `sol:${sol}` : `nid:${r.notice_id}`;
}

/** Distinct Open listings for a filtered sam_opportunities query, paged past the 1,000-row cap. null = unknown. */
/**
 * PostgREST returns at most 1,000 rows per response; a page AT the cap has silently dropped rows before (CLAUDE.md,
 * forecast keyset note), so pages stay under it.
 */
export const PAGE_SIZE = 999;

/**
 * Drain a paged read. fetchPage(from, to) resolves { data, error }. An error, or a page with neither data nor an
 * error, makes the result UNKNOWN (rows: null): a missing payload is not proof the set ended (unknown ≠ 0).
 */
export async function drainPages(fetchPage, pageSize = PAGE_SIZE) {
  const rows = [];
  for (let from = 0; ; from += pageSize) {
    const { data, error } = await fetchPage(from, from + pageSize - 1);
    if (error) return { rows: null, error: error.message || String(error) };
    if (!Array.isArray(data)) return { rows: null, error: `page at ${from} returned no data and no error` };
    rows.push(...data);
    if (data.length < pageSize) return { rows, error: null };
  }
}

async function countOpenListings(applyFilter) {
  const { rows, error } = await drainPages((from, to) =>
    applyFilter(db.from('sam_opportunities').select('solicitation_number, notice_id'))
      .eq('active', true).gt('response_deadline', new Date().toISOString()).not('map_lat', 'is', null)
      .order('notice_id', { ascending: true }).range(from, to));
  if (error) return { value: null, error };
  return { value: new Set(rows.map(listingKey)).size, error: null };
}

/**
 * Truth for a `?q=<naics>` case, mirroring what each horizon's HEADLINE counts (a q link turns all three on, and
 * the displayed number sums them):
 *   Open      distinct listings: active, deadline ahead, mapped (opportunity-map totalForFilters)
 *   Recompete mapped, unflagged, period end within MAPS_POLICY's 18-month window (discovery/plan.ts)
 *   Forecast  mapped, fiscal year current or future or undated (MAPS_POLICY; forecast-map totalForFilters)
 * Not mirrored (reported, so a residual gap is explained): the DIBBS/SBIR layers the Open headline can add.
 */
async function sumSources(col, op, val) {
  const f = (q) => (op === 'like' ? q.like(col, val) : q.eq(col, val));
  const now = new Date();
  const win = recompeteWindow(now);
  const parts = {};
  let total = 0;
  const add = (k, v, err) => {
    if (err) { parts[k] = `ERR ${err}`; total = NaN; return; }
    if (v == null) { parts[k] = 'UNKNOWN (null count)'; total = NaN; return; }
    parts[k] = v; total += v;
  };
  const open = await countOpenListings(f);
  add('open_listings_mapped', open.value, open.error);
  const rc = await f(db.from('recompete_opportunities').select('*', { count: 'exact', head: true }))
    .is('quality_flag', null).not('map_lat', 'is', null)
    .gte('period_of_performance_current_end', win.from).lte('period_of_performance_current_end', win.to);
  add('recompete_mapped_18mo', rc.count, rc.error?.message);
  const fc = await f(db.from('agency_forecasts').select('*', { count: 'exact', head: true }))
    .not('map_lat', 'is', null).or(forecastFyOrExpr(fiscalYearFor(now)));
  add('forecast_mapped_current_future_fy', fc.count, fc.error?.message);
  return { total, parts };
}

/**
 * The card + count contract for one case, as a pure function (fixtures in --self-test). Both sides of the count
 * comparison are always reported by the caller (displayed vs truth and its parts), so any gap is explained.
 *   - an EMPTY MARKET (displayed 0, truth 0, no cards) is honest and passes: there is nothing to render (VSB);
 *   - no cards while the page says all N matches are elsewhere, with N = displayed, is an honest empty VIEW;
 *   - otherwise no cards fails; a card outside the filter fails;
 *   - the count must sit within TOLERANCE of a positive truth; a NaN (unknown) truth is reported, never compared.
 */
export function countVerdict({ displayed, truthTotal, cardsFound, stray = [], elsewhere = null }, tolerance = TOLERANCE) {
  const failures = [];
  let note = null;
  const emptyMarket = displayed === 0 && truthTotal === 0 && cardsFound === 0;
  const outOfView = !cardsFound && elsewhere != null && displayed != null && elsewhere === displayed;
  if (emptyMarket) note = 'empty market: displayed 0, truth 0, nothing to render';
  else if (outOfView) note = `all ${elsewhere} matches are outside the current view; the page says so and offers "Show matching locations"`;
  else if (!cardsFound) failures.push('no result cards rendered');
  if (stray.length) failures.push(`cards outside the filter: ${stray.join(', ')}`);
  if (displayed == null) failures.push('no result count found in the DOM');
  else if (Number.isNaN(truthTotal)) failures.push('truth is UNKNOWN (a source count failed); see truth parts');
  else if (truthTotal > 0) {
    const drift = Math.abs(displayed - truthTotal) / truthTotal;
    if (drift > tolerance) {
      const nearThreshold = drift < tolerance * 2;
      const pct = (drift * 100).toFixed(1);
      failures.push(nearThreshold
        ? `Count differs by ${pct}% — displayed ${displayed.toLocaleString()} vs truth ${truthTotal.toLocaleString()}. POSSIBLE BBOX-SCOPE VARIANCE. Inspect before changing tolerance or the product.`
        : `COUNT LIES: displayed ${displayed.toLocaleString()} vs true ${truthTotal.toLocaleString()} (${pct}% off) — far beyond bbox variance.`);
    }
  } else if (truthTotal === 0 && displayed > 0) {
    failures.push(`displayed ${displayed.toLocaleString()} where the truth is 0`);
  }
  return { failures, note };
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

  const elsewhere = Number(((dom.text.match(/([\d,]+) opportunit\w* match(?:es)? your filters in other locations/) || [])[1] || '').replace(/,/g, '')) || null;
  const stray = c.expectPrefix
    ? distinct.filter((x) => !x.startsWith(c.expectPrefix))
    : distinct.filter((x) => !c.cardMatches(`NAICS\n${x}`));
  const { failures, note } = countVerdict({ displayed, truthTotal: truth.total, cardsFound: distinct.length, stray, elsewhere });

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
    note,
  };
}

/** --self-test: the set-aside case table matches the merged design. No DB, no browser. */
async function selfTest() {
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
  // Horizon-policy helpers (the truth must mirror each headline, not a nationwide sum).
  check(fiscalYearFor(new Date('2026-09-30T12:00:00Z')) === 2026 && fiscalYearFor(new Date('2026-10-01T12:00:00Z')) === 2027, 'FY flips on Oct 1');
  const fyx = forecastFyOrExpr(2027);
  check(fyx.startsWith('fiscal_year.is.null,fiscal_year.ilike.%2027%') && !fyx.includes('%2026%'), `forecast FY window is current+future+undated (${fyx.slice(0, 60)})`);
  const w = recompeteWindow(new Date('2015-06-15T12:00:00Z'));
  check(w.from === '2015-06-15' && w.to === '2016-12-15', `recompete window is 18 months (${w.from}..${w.to})`);
  check(listingKey({ solicitation_number: ' w912 ', notice_id: 'a' }) === listingKey({ solicitation_number: 'W912', notice_id: 'b' }), 'one listing per solicitation number');
  check(listingKey({ solicitation_number: null, notice_id: 'a' }) !== listingKey({ solicitation_number: null, notice_id: 'b' }), 'no solicitation number: one listing per notice');

  // One fixture per case that failed on prod (job D, 2026-12-04). Each pairs the display with the truth the case
  // now uses; the old truth is kept beside it to show why it failed.
  const ok = (v) => v.failures.length === 0;
  // setaside-vsb: an empty market (no row stores VSB) — passes, it is not "no result cards rendered".
  check(ok(countVerdict({ displayed: 0, truthTotal: 0, cardsFound: 0 })), 'vsb: displayed 0 + truth 0 + 0 cards passes');
  check(!ok(countVerdict({ displayed: 5, truthTotal: 0, cardsFound: 0 })), 'vsb control: displayed 5 where truth 0 still fails');
  // setaside-sdvosb / -sdvosb_only: displayed 261 / 258 vs DISTINCT listings 261 / 258 passes; vs 329 / 326 rows failed.
  check(ok(countVerdict({ displayed: 261, truthTotal: 261, cardsFound: 106 })), 'sdvosb: displayed 261 vs 261 listings passes');
  check(!ok(countVerdict({ displayed: 261, truthTotal: 329, cardsFound: 106 })), 'sdvosb control: the old row truth (329) fails');
  check(ok(countVerdict({ displayed: 258, truthTotal: 258, cardsFound: 106 })), 'sdvosb_only: displayed 258 vs 258 listings passes');
  check(!ok(countVerdict({ displayed: 258, truthTotal: 326, cardsFound: 106 })), 'sdvosb_only control: the old row truth (326) fails');
  // naics-541512: displayed 2,367 against the per-horizon truth within tolerance passes; against the old nationwide sum
  // (2,877: forecasts of every fiscal year, unmapped, SAM rows not listings) it failed at 17.7%.
  check(ok(countVerdict({ displayed: 2367, truthTotal: 2300, cardsFound: 108 })), 'naics-541512: within tolerance of the per-horizon truth passes');
  check(!ok(countVerdict({ displayed: 2367, truthTotal: 2877, cardsFound: 108 })), 'naics-541512 control: the old nationwide sum (2,877) fails');
  // An unknown truth is reported, never compared and never passed off as a pass.
  check(!ok(countVerdict({ displayed: 10, truthTotal: NaN, cardsFound: 3 })), 'an UNKNOWN truth fails with a reason');
  check(ok(countVerdict({ displayed: 3, truthTotal: 3, cardsFound: 0, elsewhere: 3 })), 'honest empty view (all matches elsewhere) still passes');

  // Paging: pages stay under the 1,000-row cap; a missing payload or an error is UNKNOWN, never a complete set.
  check(PAGE_SIZE < 1000, `page size ${PAGE_SIZE} stays under the PostgREST 1,000-row cap`);
  const pager = (pages) => (from) => Promise.resolve(pages[from / PAGE_SIZE] ?? { data: [], error: null });
  const full = Array.from({ length: PAGE_SIZE }, (_, i) => ({ notice_id: `n${i}` }));
  const p1 = await drainPages(pager([{ data: full, error: null }, { data: [{ notice_id: 'last' }], error: null }]));
  check(p1.rows?.length === PAGE_SIZE + 1, `a full page reads on to the next (${p1.rows?.length})`);
  const p2 = await drainPages(pager([{ data: full, error: null }, { data: null, error: null }]));
  check(p2.rows === null && /no data/.test(p2.error), 'a page with no data and no error is UNKNOWN, not complete');
  const p3 = await drainPages(pager([{ data: null, error: { message: 'boom' } }]));
  check(p3.rows === null && p3.error === 'boom', 'an error is UNKNOWN');
  const ranges = []; await drainPages((f, t) => { ranges.push([f, t]); return Promise.resolve({ data: [], error: null }); });
  check(ranges[0][1] - ranges[0][0] + 1 === PAGE_SIZE, `range() asks for ${PAGE_SIZE} rows`);

  for (const e of errs) console.log(`  ✗ ${e}`);
  console.log(errs.length ? `\nself-test: ${errs.length} failure(s)\n` : '\nself-test: case table, horizon truth, per-case fixtures and paging hold\n');
  process.exit(errs.length ? 1 : 0);
}

(async () => {
  if (SELF_TEST) await selfTest();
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
    if (r.truth !== undefined) {
      // Both sides of every comparison, so a gap is explained, not just flagged.
      const gap = r.displayed != null && Number.isFinite(r.truth) ? r.displayed - r.truth : null;
      console.log(`      cards ${r.cards} · distinct ${JSON.stringify(r.distinctCodes)}`);
      console.log(`      displayed ${r.displayed?.toLocaleString() ?? '—'} · truth ${Number.isFinite(r.truth) ? r.truth.toLocaleString() : 'UNKNOWN'}` +
        `${gap == null ? '' : ` · gap ${gap >= 0 ? '+' : ''}${gap.toLocaleString()}`}`);
      console.log(`      truth parts ${JSON.stringify(r.truthParts)}`);
    }
    if (r.note) console.log(`      · ${r.note}`);
    for (const f of r.failures) console.log(`      ✗ ${f}`);
  }

  const failed = results.filter((r) => !r.pass);
  console.log(`\n${results.length - failed.length}/${results.length} contracts hold.\n`);
  if (JSON_OUT) {
    const { writeFileSync } = await import('node:fs');
    writeFileSync(JSON_OUT, JSON.stringify({ base: BASE, tolerance: TOLERANCE, ranAt: new Date().toISOString(),
      held: results.length - failed.length, total: results.length,
      results: results.map((r) => ({ ...r, gap: r.displayed != null && Number.isFinite(r.truth) ? r.displayed - r.truth : null,
        truth: Number.isFinite(r.truth) ? r.truth : null })) }, null, 2));
    console.log(`results written to ${JSON_OUT}`);
  }
  process.exit(failed.length ? 1 : 0);
})();
