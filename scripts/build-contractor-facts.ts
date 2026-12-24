/**
 * Build src/data/contractor-facts/<slug>.json for the contractors Google is offered.
 *
 *   npx tsx scripts/build-contractor-facts.ts                       # dry run: prints bytes and cost only
 *   npx tsx scripts/build-contractor-facts.ts --go                  # rebuild the listed contractors
 *   npx tsx scripts/build-contractor-facts.ts --go --only <slug>    # one listed contractor
 *   npx tsx scripts/build-contractor-facts.ts --go --pick 150 --candidates <file>
 *
 * --candidates is a private file, one canonical slug per line, best first (it must stay outside this
 * public repo). With --pick N the first N that pass the completeness check are written, and the matching
 * LISTED_CONTRACTORS entries are printed in alphabetical order, so the order says nothing about traffic.
 *
 * COST. Every scan is dry-run first and carries CONTRACTOR_WARM_LIMITS.maxBytesPerScan as BigQuery's own
 * ceiling. The work is two runs ("history", "current"), each under maxBytesPerRun, together under the
 * daily budget. It reads BigQuery and Supabase and writes only local files.
 */
import { config } from 'dotenv';
config({ path: process.env.ENV_FILE ?? '.env.local' });

import { mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { createClient } from '@supabase/supabase-js';
import { getBigQueryClient, BQ_TABLES } from '@/lib/bigquery/client';
import { ROLLUP_BY_SLUG_SQL, type RecentAwardRow, type RollupProfile } from '@/lib/bigquery/recipients';
import { addMonths, completeSections, endingSoon, MIN_SECTIONS, type AgencyNaicsRank, type CertificationFact, type ContractorFacts, type SizeFact } from '@/lib/seo/contractor-facts';
import { getUpcomingWork } from '@/lib/seo/contractor-upcoming';
import { INDEX_LIST_VERSION, KEPT_CONTRACTOR_SLUGS, LISTED_CONTRACTORS } from '@/lib/seo/index-list';
import { getExpiringRecompetesForUeis } from '@/lib/seo/recompetes';
import { CONTRACTOR_WARM_LIMITS as LIMITS } from '@/lib/seo/warm-limits';

const OUT = join(process.cwd(), 'src/data/contractor-facts');
const arg = (name: string) => { const i = process.argv.indexOf(name); return i > 0 ? process.argv[i + 1] : null; };
const GO = process.argv.includes('--go');
const PICK = arg('--pick') ? Number(arg('--pick')) : null;
const RECENT_ROWS = 25;
const RANK_PAIRS = 5;
const DESCRIPTION_CHARS = 180;
const USD_PER_TIB = 6.25;
/** Amounts below this print as "$0": not award money worth a row in a "top" or "recent" list. */
const MIN_SHOWN_USD = 1;

type Params = Record<string, unknown>;
type Scan = { run: 'lookup' | 'history' | 'current'; name: string; query: string; params: Params };

const bq = getBigQueryClient();

async function dryBytes(s: Scan): Promise<number> {
  const [job] = await bq.createQueryJob({ query: s.query, params: s.params, dryRun: true });
  return Number(job.metadata.statistics.totalBytesProcessed);
}

async function rowsOf<T>(s: Scan, billed: { bytes: number }): Promise<T[]> {
  const [job] = await bq.createQueryJob({
    query: s.query, params: s.params, maximumBytesBilled: String(LIMITS.maxBytesPerScan),
    labels: { caller: 'build-contractor-facts', surface: 'seo' },
  });
  const [rows] = await job.getQueryResults();
  const [meta] = await job.getMetadata();
  billed.bytes += Number(meta.statistics.query.totalBytesBilled ?? 0);
  return rows as T[];
}

const day = (v: unknown) => (typeof v === 'string' ? v : (v as { value: string }).value).slice(0, 10);

/**
 * The last day of the newest month the Department of Defense has fully reported. DoD contract actions
 * reach USAspending about 90 days late, so a window ending today would show every defense contractor falling.
 */
const DOD_MONTHS_SQL = `
  SELECT FORMAT_DATE('%Y-%m', action_date) AS month, COUNTIF(awarding_agency = 'Department of Defense') AS n, CAST(MAX(action_date) AS STRING) AS last_day
  FROM ${BQ_TABLES.awards}
  WHERE fiscal_year >= @fy
  GROUP BY month ORDER BY month DESC`;

function completePeriodEnd(months: Array<{ month: string; n: number }>): string {
  const sorted = months.map((m) => Number(m.n)).sort((a, b) => a - b);
  const median = sorted[Math.floor(sorted.length / 2)];
  const full = months.find((m) => Number(m.n) >= median / 2);
  if (!full) throw new Error('no complete Department of Defense month');
  const [y, m] = full.month.split('-').map(Number);
  return new Date(Date.UTC(y, m, 0)).toISOString().slice(0, 10);
}

const nextDay = (iso: string) => new Date(Date.parse(`${iso}T00:00:00Z`) + 86_400_000).toISOString().slice(0, 10);
/** The federal fiscal year holding a date. */
const fyOf = (iso: string) => Number(iso.slice(0, 4)) + (Number(iso.slice(5, 7)) >= 10 ? 1 : 0);

async function main() {
  const now = new Date();
  const today = now.toISOString().slice(0, 10);
  const file = arg('--candidates');
  if (PICK && !file) throw new Error('--pick needs --candidates');
  const only = arg('--only');
  const slugs = only ? [only] : file ? readFileSync(file, 'utf8').split('\n').map((l) => l.trim()).filter(Boolean) : LISTED_CONTRACTORS.map((c) => c.slug);
  const billed = { bytes: 0 };

  const months = await rowsOf<{ month: string; n: number; last_day: string }>({ run: 'lookup', name: 'dod-months', query: DOD_MONTHS_SQL, params: { fy: fyOf(today) - 2 } }, billed);
  const end = completePeriodEnd(months);
  const start = nextDay(addMonths(end, -12) === end ? end : new Date(Date.UTC(Number(end.slice(0, 4)) - 1, Number(end.slice(5, 7)), 0)).toISOString().slice(0, 10));
  const priorEnd = new Date(Date.parse(`${start}T00:00:00Z`) - 86_400_000).toISOString().slice(0, 10);
  const priorStart = `${Number(start.slice(0, 4)) - 1}${start.slice(4)}`;
  const naicsNames = new Map((await rowsOf<{ naics_code: string; naics_description: string | null }>({ run: 'lookup', name: 'naics', query: `SELECT naics_code, ANY_VALUE(naics_description) AS naics_description FROM ${BQ_TABLES.naicsSummary} GROUP BY naics_code`, params: {} }, billed)).map((r) => [r.naics_code, r.naics_description ?? '']));
  const families = await rowsOf<RollupProfile>({ run: 'lookup', name: 'rollups', query: ROLLUP_BY_SLUG_SQL, params: { slugs } }, billed);
  const ueis = [...new Set(families.flatMap((f) => f.child_ueis))];
  console.log(`${slugs.length} slugs, ${families.length} companies, ${ueis.length} UEIs; latest 12 months ${start} to ${end}, prior ${priorStart} to ${priorEnd}`);

  // Each UEI → its company. Joined rather than sent as pairs so the awards scan stays pruned by @ueis.
  const FAMILY = `family AS (SELECT rollup_uei, uei FROM ${BQ_TABLES.recipientsRollup}, UNNEST(child_ueis) uei WHERE rollup_uei IN UNNEST(@rollups))`;
  const rollups = families.map((f) => f.rollup_uei);
  const fyNow = fyOf(today);
  const scans: Scan[] = [];
  for (let to = fyNow; to >= 2008; to -= 2) {
    scans.push({
      run: 'history', name: `history-${to - 1}-${to}`, params: { ueis, rollups, from: to - 1, to },
      query: `WITH ${FAMILY}
        SELECT rollup_uei, fiscal_year, awarding_agency, naics_code,
          SUM(obligation_amount) AS amount, COUNT(DISTINCT award_id) AS awards,
          GROUPING(fiscal_year) AS g_fy, GROUPING(awarding_agency) AS g_agency, GROUPING(naics_code) AS g_naics
        FROM ${BQ_TABLES.awards} JOIN family ON uei = recipient_uei
        WHERE recipient_uei IN UNNEST(@ueis) AND fiscal_year BETWEEN @from AND @to
        GROUP BY GROUPING SETS ((rollup_uei, fiscal_year), (rollup_uei, fiscal_year, awarding_agency), (rollup_uei, naics_code))`,
    });
  }
  for (const fy of [fyNow, fyNow - 1, fyNow - 2]) {
    scans.push({
      run: 'current', name: `recent-${fy}`, params: { ueis, rollups, fy, n: RECENT_ROWS, chars: DESCRIPTION_CHARS },
      query: `WITH ${FAMILY}
        SELECT rollup_uei, award_id, piid, CAST(mod_number AS STRING) AS mod_number, awarding_agency, awarding_office, naics_code,
          naics_description, SUBSTR(description, 1, @chars) AS description, obligation_amount,
          CAST(action_date AS STRING) AS action_date, CAST(pop_start_date AS STRING) AS pop_start_date,
          CAST(pop_end_date AS STRING) AS pop_end_date, pop_state, set_aside
        FROM ${BQ_TABLES.awards} JOIN family ON uei = recipient_uei
        WHERE recipient_uei IN UNNEST(@ueis) AND fiscal_year = @fy AND obligation_amount > 0
        QUALIFY ROW_NUMBER() OVER (PARTITION BY rollup_uei ORDER BY action_date DESC, award_id, mod_number) <= @n`,
    });
  }
  scans.push({
    run: 'current', name: 'periods', params: { ueis, rollups, start, end, priorStart, priorEnd, fyFrom: fyOf(priorStart), fyTo: fyOf(end) },
    query: `WITH ${FAMILY}
      SELECT rollup_uei, awarding_agency, recipient_uei, IF(action_date >= DATE(@start), 'latest', 'prior') AS period,
        GROUPING(awarding_agency) AS g_agency, GROUPING(recipient_uei) AS g_uei,
        SUM(obligation_amount) AS amount, COUNT(DISTINCT award_id) AS awards
      FROM ${BQ_TABLES.awards} JOIN family ON uei = recipient_uei
      WHERE recipient_uei IN UNNEST(@ueis) AND fiscal_year BETWEEN @fyFrom AND @fyTo
        AND action_date BETWEEN DATE(@priorStart) AND DATE(@end)
      GROUP BY GROUPING SETS ((rollup_uei, period), (rollup_uei, period, awarding_agency), (rollup_uei, period, recipient_uei))`,
  });
  scans.push({
    run: 'current', name: 'ranks', params: { rollups, start, end, fyFrom: fyOf(start), fyTo: fyOf(end), pairs: RANK_PAIRS },
    query: `WITH all_family AS (SELECT rollup_uei, uei FROM ${BQ_TABLES.recipientsRollup}, UNNEST(child_ueis) uei),
      totals AS (
        SELECT COALESCE(rollup_uei, recipient_uei) AS company, awarding_agency, naics_code,
          ANY_VALUE(naics_description) AS naics_description, SUM(obligation_amount) AS amount
        FROM ${BQ_TABLES.awards} LEFT JOIN all_family ON uei = recipient_uei
        WHERE fiscal_year BETWEEN @fyFrom AND @fyTo AND action_date BETWEEN DATE(@start) AND DATE(@end)
          AND awarding_agency IS NOT NULL AND naics_code IS NOT NULL AND recipient_uei IS NOT NULL
        GROUP BY company, awarding_agency, naics_code HAVING amount > 0),
      ranked AS (
        SELECT *, RANK() OVER (PARTITION BY awarding_agency, naics_code ORDER BY amount DESC) AS rnk,
          COUNT(*) OVER (PARTITION BY awarding_agency, naics_code) AS of_n FROM totals)
      SELECT * FROM ranked WHERE company IN UNNEST(@rollups)
      QUALIFY ROW_NUMBER() OVER (PARTITION BY company ORDER BY amount DESC) <= @pairs`,
  });

  const est = await Promise.all(scans.map(dryBytes));
  const gib = (n: number) => `${(n / 2 ** 30).toFixed(2)} GiB`;
  const usd = (n: number) => `$${((n / 2 ** 40) * USD_PER_TIB).toFixed(3)}`;
  scans.forEach((s, i) => console.log(`  ${s.run.padEnd(8)} ${s.name.padEnd(20)} ${gib(est[i])}`));
  for (const run of ['history', 'current'] as const) {
    const sum = est.reduce((a, b, i) => a + (scans[i].run === run ? b : 0), 0);
    console.log(`${run}: ${gib(sum)} ${usd(sum)} (limit ${gib(LIMITS.maxBytesPerRun)} a run)`);
    if (sum > LIMITS.maxBytesPerRun) throw new Error(`${run} is over the per-run limit`);
  }
  const over = scans.filter((_, i) => est[i] > LIMITS.maxBytesPerScan);
  if (over.length) throw new Error(`over the per-scan limit: ${over.map((s) => s.name).join(', ')}`);
  const total = est.reduce((a, b) => a + b, 0);
  console.log(`total ${gib(total)} ${usd(total)} (limit ${gib(LIMITS.dailyScanBudgetBytes)} a day)`);
  if (!GO) return console.log('dry run: nothing scanned beyond the three lookups. Add --go to build.');

  const results = new Map<string, Record<string, unknown>[]>();
  for (let i = 0; i < scans.length; i += 4) {
    await Promise.all(scans.slice(i, i + 4).map(async (s) => results.set(s.name, await rowsOf(s, billed))));
  }
  console.log(`billed ${gib(billed.bytes)} ${usd(billed.bytes)}`);

  const byCompany = (name: string, key = 'rollup_uei') => {
    const m = new Map<string, Record<string, unknown>[]>();
    for (const r of results.get(name) ?? []) m.set(String(r[key]), [...(m.get(String(r[key])) ?? []), r]);
    return m;
  };
  const history = scans.filter((s) => s.run === 'history').map((s) => byCompany(s.name));
  const recent = scans.filter((s) => s.name.startsWith('recent-')).map((s) => byCompany(s.name));
  const periods = byCompany('periods');
  const ranks = byCompany('ranks', 'company');
  const awardsThrough = months[0].last_day; // newest month first

  const db = createClient(process.env.NEXT_PUBLIC_SUPABASE_URL!, process.env.SUPABASE_SERVICE_ROLE_KEY!, { auth: { persistSession: false } });
  const readAll = async <T>(table: string, columns: string): Promise<Map<string, T>> => {
    const out = new Map<string, T>();
    for (let i = 0; i < ueis.length; i += 150) {
      const { data, error } = await db.from(table).select(columns).in('uei', ueis.slice(i, i + 150));
      if (error) throw new Error(`${table}: ${error.message}`);
      for (const r of data as unknown as Array<{ uei: string }>) out.set(r.uei, r as unknown as T);
    }
    return out;
  };
  const [entities, certs] = await Promise.all([
    readAll<{ legal_business_name: string; primary_naics: string | null; naics_small_business: Record<string, string> | null; sam_source_snapshot: string | null }>('sam_entities', 'uei, legal_business_name, primary_naics, naics_small_business, sam_source_snapshot'),
    readAll<{ found: boolean; is_8a: boolean | null; is_sdvosb: boolean | null; is_wosb: boolean | null; is_hubzone: boolean | null; checked_at: string }>('recipient_certifications', 'uei, found, is_8a, is_sdvosb, is_wosb, is_hubzone, checked_at'),
  ]);

  const num = (v: unknown) => Math.round(Number(v) * 100) / 100;
  const build = async (f: RollupProfile): Promise<ContractorFacts> => {
    const id = f.rollup_uei;
    const h = history.flatMap((m) => m.get(id) ?? []);
    const yearly = h.filter((r) => Number(r.g_fy) === 0 && Number(r.g_agency) === 1).map((r) => ({ fiscal_year: Number(r.fiscal_year), total_obligated: num(r.amount), award_count: Number(r.awards) })).sort((a, b) => a.fiscal_year - b.fiscal_year);
    const yearlyByAgency = h.filter((r) => Number(r.g_agency) === 0 && r.awarding_agency).map((r) => ({ fiscal_year: Number(r.fiscal_year), awarding_agency: String(r.awarding_agency), total_amount: num(r.amount), award_count: Number(r.awards) })).sort((a, b) => a.fiscal_year - b.fiscal_year || b.total_amount - a.total_amount);
    const sum = <T,>(rows: T[], key: (r: T) => string, val: (r: T) => number) => { const m = new Map<string, number>(); for (const r of rows) m.set(key(r), (m.get(key(r)) ?? 0) + val(r)); return m; };
    const agencies = [...sum(yearlyByAgency, (r) => r.awarding_agency, (r) => r.total_amount)].sort((a, b) => b[1] - a[1]);
    const agencyTotal = agencies.reduce((a, [, v]) => a + v, 0);
    const naicsRows = h.filter((r) => Number(r.g_naics) === 0 && r.naics_code);
    const topNaics = [...sum(naicsRows, (r) => String(r.naics_code), (r) => Number(r.amount))].filter(([, v]) => v >= MIN_SHOWN_USD).sort((a, b) => b[1] - a[1]).slice(0, 25).map(([naics_code, v]) => ({ naics_code, naics_description: naicsNames.get(naics_code) ?? '', total_amount: num(v) }));
    const recentAwards = recent.flatMap((m) => m.get(id) ?? []).sort((a, b) => String(b.action_date).localeCompare(String(a.action_date))).filter((r) => Number(r.obligation_amount) >= MIN_SHOWN_USD).slice(0, RECENT_ROWS)
      .map(({ rollup_uei: _company, ...r }) => ({ ...r, obligation_amount: num(r.obligation_amount) }) as unknown as RecentAwardRow);
    const p = periods.get(id) ?? [];
    const total = (period: string) => p.find((r) => r.period === period && Number(r.g_agency) === 1 && Number(r.g_uei) === 1);
    const period = (name: string, a: string, b: string) => ({ start: a, end: b, obligated: num(total(name)?.amount ?? 0), contracts: Number(total(name)?.awards ?? 0) });
    const customer = p.filter((r) => r.period === 'latest' && Number(r.g_agency) === 0 && r.awarding_agency).sort((a, b) => Number(b.amount) - Number(a.amount))[0];
    const rankRows: AgencyNaicsRank[] = (ranks.get(id) ?? []).map((r) => ({ agency: String(r.awarding_agency), naics: String(r.naics_code), naicsDescription: (r.naics_description as string) || null, obligated: num(r.amount), rank: Number(r.rnk), of: Number(r.of_n) })).sort((a, b) => b.obligated - a.obligated);
    // SAM facts belong to one registration: the parent's, else the one with the most recent obligations.
    const order = [id, ...p.filter((r) => r.period === 'latest' && Number(r.g_uei) === 0).sort((a, b) => Number(b.amount) - Number(a.amount)).map((r) => String(r.recipient_uei))];
    const sizeUei = order.find((u) => Object.keys(entities.get(u)?.naics_small_business ?? {}).length > 0 && entities.get(u)?.sam_source_snapshot);
    const certUei = order.find((u) => certs.get(u)?.found);
    let size: SizeFact | null = null;
    if (sizeUei) {
      const e = entities.get(sizeUei)!;
      const flags = e.naics_small_business!;
      const primary = e.primary_naics ? flags[e.primary_naics] : undefined;
      const v = Object.values(flags);
      size = { uei: sizeUei, legalName: e.legal_business_name, asOf: e.sam_source_snapshot!, primaryNaics: e.primary_naics, primarySmall: primary === 'Y' ? true : primary === 'N' ? false : null, smallCount: v.filter((x) => x === 'Y').length, notSmallCount: v.filter((x) => x === 'N').length, listedCount: v.length };
    }
    let certifications: CertificationFact | null = null;
    if (certUei) {
      const c = certs.get(certUei)!;
      certifications = { uei: certUei, checkedAt: c.checked_at.slice(0, 10), held: [c.is_8a && '8(a)', c.is_hubzone && 'HUBZone', c.is_sdvosb && 'SDVOSB', c.is_wosb && 'WOSB'].filter((x): x is string => !!x) };
    }
    const [expiring, upcoming] = await Promise.all([getExpiringRecompetesForUeis(f.child_ueis, 10, now), getUpcomingWork(rankRows, now)]);
    if (!expiring || !upcoming) throw new Error(`${f.canonical_slug}: a Supabase read failed`);
    return {
      recipient: { ...f, first_action_date: day(f.first_action_date), last_action_date: day(f.last_action_date) },
      awardsThrough, yearly, yearlyByAgency,
      topAgencies: agencies.filter(([, v]) => v >= MIN_SHOWN_USD).slice(0, 10).map(([awarding_agency, v]) => ({ awarding_agency, total_amount: num(v), pct_of_total: agencyTotal ? v / agencyTotal : 0 })),
      topNaics, recentAwards, latest12: period('latest', start, end), prior12: period('prior', priorStart, priorEnd),
      largestCustomer: customer && Number(customer.amount) > 0 ? { agency: String(customer.awarding_agency), obligated: num(customer.amount) } : null,
      ranks: rankRows, size, certifications, builtOn: today, expiring: endingSoon(expiring, today), upcoming,
    };
  };

  const bySlug = new Map(families.map((f) => [f.canonical_slug, f]));
  const built = new Map<string, ContractorFacts>();
  const queue = slugs.filter((s) => { if (!bySlug.has(s)) console.log(`  no company: ${s}`); return bySlug.has(s); });
  for (let i = 0; i < queue.length; i += 8) {
    await Promise.all(queue.slice(i, i + 8).map(async (s) => built.set(s, await build(bySlug.get(s)!))));
  }
  const counts: Record<string, number> = {};
  const passing: string[] = [];
  for (const s of queue) {
    const has = completeSections(built.get(s)!);
    for (const k of has) counts[k] = (counts[k] ?? 0) + 1;
    if (has.length >= MIN_SECTIONS) passing.push(s);
    else console.log(`  fails (${has.length}/6): ${s}: has ${has.join(', ')}`);
  }
  console.log(`${passing.length} of ${queue.length} pass; sections held: ${JSON.stringify(counts)}`);
  const kept = queue.filter((s) => KEPT_CONTRACTOR_SLUGS.includes(s) && !passing.includes(s));
  const picked = (PICK ? passing.slice(0, PICK) : passing).sort();
  const chosen = [...picked, ...kept];
  if (!PICK && chosen.length < queue.length) console.log('A listed contractor no longer passes: remove it from LISTED_CONTRACTORS.');

  mkdirSync(OUT, { recursive: true });
  const keep = new Set(chosen.map((s) => `${s}.json`));
  // Only files this script wrote live here. --only adds or refreshes one company and leaves the rest.
  if (!only) for (const f of readdirSync(OUT)) if (f.endsWith('.json') && !keep.has(f)) rmSync(join(OUT, f));
  for (const s of chosen) writeFileSync(join(OUT, `${s}.json`), `${JSON.stringify(built.get(s))}\n`);
  console.log(`wrote ${chosen.length} files (list ${INDEX_LIST_VERSION})`);
  if (PICK) writeFileSync(arg('--list-out') ?? '/dev/stdout', picked.map((s) => `  { slug: '${s}', name: ${JSON.stringify(built.get(s)!.recipient.rollup_name)}, contracts: true },`).join('\n') + '\n');
}

main().catch((e) => { console.error((e as Error).message); process.exit(1); });
