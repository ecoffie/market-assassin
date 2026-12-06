/**
 * READ-ONLY replay: a saved set-aside now reaches the canonical Forecast alert (Reviewer A on #2973).
 *
 *   npx tsx --env-file=.env.local scripts/saved-search-forecast-setaside-replay.ts [--json out.json]
 *
 * Nothing is written and no email is sent. SAVED_SEARCH_FORECAST_CANONICAL stays OFF; this runs the canonical
 * engine's fetch directly. For every alerting saved search (daily|weekly) that stores setAside or setAsideMulti:
 *
 *   BEFORE  fetchSavedSearchForecasts with the set-aside removed (what the engine did until this change)
 *   AFTER   fetchSavedSearchForecasts as saved (the set-aside applied, as on the map)
 *
 * Checks, per search (exit 1 on any failure):
 *   - AFTER ⊆ BEFORE is NOT required (the window is the newest 200 matching rows, so filtering can admit older
 *     matches), but every AFTER row must carry a pin label in a ticked group (mapSetAside); a row outside the
 *     ticked groups is a FAIL.
 *   - a failed query is UNKNOWN, never zero, and fails the run.
 * Output names saved searches by id only (no emails).
 */
import { createClient } from '@supabase/supabase-js';
import { writeFileSync } from 'node:fs';
import { fetchSavedSearchForecasts, savedSetAside } from '@/lib/saved-searches/forecast-discovery';
import { forecastSetAsideGroups } from '@/lib/opportunities/forecast-set-aside-filter';
import { mapSetAside } from '@/lib/opportunities/map-data';

/* eslint-disable @typescript-eslint/no-explicit-any */
const db = createClient(process.env.NEXT_PUBLIC_SUPABASE_URL!, process.env.SUPABASE_SERVICE_ROLE_KEY!, { auth: { persistSession: false } });
const args = process.argv.slice(2);
const jsonOut = (() => { const i = args.indexOf('--json'); return i >= 0 ? args[i + 1] : null; })();

(async () => {
  const searches: any[] = [];
  for (let from = 0; ; from += 1000) {
    const { data, error } = await db.from('saved_searches').select('id,filters,alert_frequency')
      .in('alert_frequency', ['daily', 'weekly']).order('id').range(from, from + 999);
    if (error) throw new Error(`saved_searches read failed: ${error.message}`);
    searches.push(...(data || []));
    if (!data || data.length < 1000) break;
  }
  const withSa = searches.filter((s) => savedSetAside(s.filters || {}));
  const rows: any[] = [];
  let fails = 0;
  for (const s of withSa) {
    const f = s.filters || {};
    const sa = savedSetAside(f)!;
    const groups = forecastSetAsideGroups(sa);
    const { setAside: _a, setAsideMulti: _b, ...noSa } = f; // eslint-disable-line @typescript-eslint/no-unused-vars
    const before = await fetchSavedSearchForecasts(db, noSa);
    const after = await fetchSavedSearchForecasts(db, f);
    const r: any = { id: s.id, setAside: sa, groups, before: before.kind, after: after.kind };
    if (before.kind === 'failed' || after.kind === 'failed') { r.fail = 'query failed (unknown, not zero)'; fails++; }
    else if (before.kind === 'measured' && after.kind === 'measured') {
      r.beforeRows = before.rows.length;
      r.afterRows = after.rows.length;
      if (groups) {
        const outside = after.rows.filter((x: any) => !groups.includes(mapSetAside(x.set_aside_type ?? null).key as never));
        r.outsideTicked = outside.length;
        if (outside.length) { r.fail = `${outside.length} row(s) outside the ticked groups`; fails++; }
      } else {
        r.note = 'no map group named: no filter, unchanged';
        if (r.afterRows !== r.beforeRows) { r.fail = 'unfiltered search changed'; fails++; }
      }
    }
    rows.push(r);
  }
  const summary = {
    alerting: searches.length, withSetAside: withSa.length,
    filtered: rows.filter((r) => r.groups).length,
    narrowed: rows.filter((r) => r.groups && r.afterRows < r.beforeRows).length,
    fails,
  };
  console.log(JSON.stringify(summary));
  console.table(rows.map((r) => ({ id: r.id, setAside: r.setAside, before: r.beforeRows ?? r.before, after: r.afterRows ?? r.after, outside: r.outsideTicked ?? '', fail: r.fail ?? '' })));
  if (jsonOut) writeFileSync(jsonOut, JSON.stringify({ summary, rows }, null, 2));
  process.exit(fails ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
