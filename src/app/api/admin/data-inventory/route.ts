/**
 * Mindy Data Core — the ADMIN TRUTH SURFACE for what Mindy holds.
 *
 * GET /api/admin/data-inventory?password=$ADMIN_PASSWORD
 *
 * This route MEASURES (live head-counts, control-plane rows, cron runs). What the
 * measurements mean — kinds, the source-record totals, freshness states, upstream
 * publisher counting — lives in the pure model `src/lib/data-core/inventory-model.ts`,
 * where it is unit-tested.
 *
 * Rewritten 2026-09-26 against tasks/data-inventory-audit-2026-09-26.md. The page it
 * replaced had exact arithmetic over real counts and was still wrong about what they
 * meant: it counted SAM rows twice (once as "semantic-indexed", including 55,328
 * empty-array sentinels), counted recompete rows the product never serves, called
 * vendor POCs "decision makers", presented 1993-2000 GAO testimonies as current
 * exclusive intelligence, omitted the living legislation and GAO corpora, and listed
 * IG / CRS / NDAA as feeds that do not exist.
 *
 * RULES THIS FILE KEEPS:
 *   - a count that could not be measured is null ("unmeasured"), never 0;
 *   - the control plane's own counts are shown as DEBT when they disagree, never adopted;
 *   - no hand-typed vanity metric (formats / agencies / LOC / commits) — they went stale
 *     (3,013 commits displayed against 4,346) and could not be derived at request time.
 */

import { NextRequest, NextResponse } from 'next/server';
import { getCountClient } from '@/lib/supabase/server-clients';
import { bqQuery, BQ_TABLES } from '@/lib/bigquery/client';
import { FORECAST_SOURCE_AGENCY_CODES } from '@/lib/forecasts/agency-identity';
import { CONTACT_KIND_GOVERNMENT, CONTACT_KIND_VENDOR } from '@/lib/gov-contacts/contact-kind';
import { readAllPages } from '@/lib/paged-read';
import { CHANGE_FIELD_LABEL, classifyLeaderboardMovement, type RankRow } from '@/lib/data-core/observation';
import { readUeiCoverage, UEI_COVERAGE_BASIS, UEI_COVERAGE_KEYS } from '@/lib/data-core/uei-coverage';
import { AWARDS_INGEST_STALE_DAYS, classifyFreshness, resolveAwardsIngestClocks } from '@/lib/awards-ingest/clocks';
import { describeLaggardDebt, openLaggardDebt } from '@/lib/awards-ingest/laggard-debt';
import {
  computeTotals,
  countUpstreamPublishers,
  inventoryViolations,
  mapSourceState,
  honestInstanceState,
  registryDebt,
  scheduleTruth,
  STATIC_FILE_AS_OF,
  UPSTREAM_PUBLISHERS,
  corpusFreshness,
  summarizeStates,
  classifyJobPostingHealth,
  classifyDodSbirHealth,
  classifySourcedClaimsFreshness,
  timestampState,
  worstState,
  type Freshness,
  type FreshnessState,
  type InstanceFreshness,
  type InventoryDataset,
  type ScheduleTruth,
  type ScheduledRun,
} from '@/lib/data-core/inventory-model';
import { reportedCollectionFreshness } from '@/lib/data-core/collection-clocks';
import { decodeGaoClocks, type GaoClocks } from '@/lib/institute/source-clocks';
import painPointsData from '@/data/agency-pain-points.json';
import budgetData from '@/data/agency-budget-data.json';

export const dynamic = 'force-dynamic';

const ADMIN_PASSWORD = process.env.ADMIN_PASSWORD;
const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL || '';
const supabaseKey = process.env.SUPABASE_SERVICE_ROLE_KEY || '';

/** Legislative source types held in institute_sources. */
const LEGISLATIVE_TYPES = ['introduced_bill', 'enacted_law', 'committee_report', 'appropriation', 'ndaa_provision'] as const;

/** Every cron job a dataset's freshness reads. One query fetches their latest runs. */
const CRON_JOBS = {
  sam: ['sync-sam-opportunities-full', 'sync-sam-opportunities-delta', 'sync-sam-opportunities-resume'],
  embed: ['embed-sow-corpus'],
  decisionMakers: ['sync-decision-makers'],
  recompetes: ['sync-recompete-contracts'],
  forecasts: ['sync-forecasts', 'doj-forecast-sync', 'nasa-forecast-sync', 'hhs-forecast-sync'],
  events: ['extract-sam-events'],
  dibbs: ['sync-dibbs'],
  grants: ['sync-grants'],
  contractorJobs: ['sync-contractor-jobs'],
  research: ['snapshot-multisite-nih', 'snapshot-multisite-darpa', 'snapshot-multisite-nsf'],
  gao: ['institute-gao-sync'],
  gaoProtests: ['sync-gao-protests'],
  legislation: ['institute-legislation-sync'],
  dodSbir: ['sync-dod-sbir'],
  budgetIntel: ['sync-budget-intel'],
  usaspendingAwards: ['sync-usaspending-awards'],
  samEntities: ['sync-sam-entities', 'sync-gov-buyer-data'],
  dodaac: ['refresh-dodaac-directory'],
} as const;

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Sb = any;

/** Exact head-count. null on any error — unknown, never zero (Bug Prevention Rule #11). */
async function headCount(sb: Sb, table: string, filter?: (q: Sb) => Sb): Promise<number | null> {
  try {
    let q = sb.from(table).select('*', { count: 'exact', head: true });
    if (filter) q = filter(q);
    const { count, error } = await q;
    if (error) return null;
    return count ?? null;
  } catch {
    return null;
  }
}

/** Newest (or oldest) non-null value of one column. null when unmeasurable. */
async function edgeValue(
  sb: Sb, table: string, col: string, opts: { asc?: boolean; filter?: (q: Sb) => Sb } = {},
): Promise<string | null> {
  try {
    let q = sb.from(table).select(col).not(col, 'is', null);
    if (opts.filter) q = opts.filter(q);
    const { data, error } = await q.order(col, { ascending: !!opts.asc }).limit(1);
    if (error) return null;
    const v = data?.[0]?.[col];
    return v == null ? null : String(v);
  } catch {
    return null;
  }
}

async function bqCount(table: string): Promise<number | null> {
  try {
    const rows = await bqQuery<{ n: number }>({ query: `SELECT COUNT(*) AS n FROM ${table}` });
    const n = rows?.[0]?.n;
    return n == null ? null : Number(n);
  } catch {
    return null;
  }
}

/** Pain points + priorities + prose attributions from the curated static JSON. */
function staticClaims() {
  const ag = ((painPointsData as { agencies?: Record<string, { painPoints?: unknown[]; priorities?: unknown[] }> })
    .agencies) || {};
  const painPoints: string[] = [];
  const priorities: string[] = [];
  for (const a of Object.values(ag)) {
    for (const p of a?.painPoints || []) painPoints.push(typeof p === 'string' ? p : JSON.stringify(p));
    for (const p of a?.priorities || []) priorities.push(typeof p === 'string' ? p : JSON.stringify(p));
  }
  const mentions = (arr: string[], re: RegExp) => arr.filter((s) => re.test(s)).length;
  const patterns = {
    gao: /\bGAO\b/,
    ig: /\b(OIG|IG|Inspector General)\b/,
    crs: /\bCRS\b|Congressional Research/,
    ndaa: /NDAA|National Defense Authorization/,
    url: /https?:\/\//,
  };
  return {
    agencies: Object.keys(ag).length,
    painPoints: painPoints.length,
    priorities: priorities.length,
    pp: Object.fromEntries(Object.entries(patterns).map(([k, re]) => [k, mentions(painPoints, re)])) as Record<keyof typeof patterns, number>,
    pr: Object.fromEntries(Object.entries(patterns).map(([k, re]) => [k, mentions(priorities, re)])) as Record<keyof typeof patterns, number>,
  };
}

export async function GET(request: NextRequest) {
  if (!ADMIN_PASSWORD || request.nextUrl.searchParams.get('password') !== ADMIN_PASSWORD) {
    return NextResponse.json({ error: 'unauthorized' }, { status: 401 });
  }
  if (!supabaseUrl || !supabaseKey) {
    return NextResponse.json({ error: 'Supabase not configured' }, { status: 500 });
  }
  // Head-counts only — the replica 400s every HEAD, so this must be the primary.
  const sb = getCountClient();
  const now = new Date();
  const hc = (t: string, f?: (q: Sb) => Sb) => headCount(sb, t, f);

  // ── Measure (all best-effort, all in parallel) ────────────────────────────────
  const allCronJobs = Object.values(CRON_JOBS).flat() as string[];
  const [
    counts, forecastByAgency, edges, legislativeRows, controlPlane, cronRows, runRows, bq,
  ] = await Promise.all([
    // counts
    (async () => {
      const entries: Array<[string, Promise<number | null>]> = [
        ['samTotal', hc('sam_opportunities')],
        ['samActive', hc('sam_opportunities', (q) => q.eq('active', true))],
        ['embSow', hc('sam_opportunities', (q) => q.eq('embedding_source', 'sow'))],
        ['embDesc', hc('sam_opportunities', (q) => q.eq('embedding_source', 'description'))],
        ['embNone', hc('sam_opportunities', (q) => q.eq('embedding_source', 'none'))],
        ['embPending', hc('sam_opportunities', (q) => q.is('sow_embedding', null))],
        ['contactsTotal', hc('federal_contacts')],
        ['contactsGov', hc('federal_contacts', (q) => q.eq('contact_kind', CONTACT_KIND_GOVERNMENT))],
        ['contactsVendor', hc('federal_contacts', (q) => q.eq('contact_kind', CONTACT_KIND_VENDOR))],
        ['contactsUnclassified', hc('federal_contacts', (q) => q.is('contact_kind', null))],
        ['rcTotal', hc('recompete_opportunities')],
        ['rcServed', hc('recompete_opportunities', (q) => q.is('quality_flag', null))],
        ['rcExpired', hc('recompete_opportunities', (q) => q.eq('quality_flag', 'expired'))],
        ['rcSynthetic', hc('recompete_opportunities', (q) => q.eq('quality_flag', 'grouped_synthetic'))],
        ['rcPlaceholder', hc('recompete_opportunities', (q) => q.eq('quality_flag', 'placeholder_value'))],
        ['rcSentinel', hc('recompete_opportunities', (q) => q.eq('quality_flag', 'sentinel_value'))],
        ['rcImplausible', hc('recompete_opportunities', (q) => q.eq('quality_flag', 'implausible_value'))],
        ['forecasts', hc('agency_forecasts')],
        ['events', hc('sam_events')],
        ['dodaac', hc('dodaac_directory')],
        ['dibbs', hc('dibbs_rfqs')],
        ['gaoProtests', hc('gao_protest_decisions')],
        ['gaoProtestsDecisionFound', hc('gao_protest_decisions', (q) => q.eq('text_status', 'decision_found'))],
        ['grants', hc('grants_cache')],
        ['jobPostings', hc('contractor_job_postings')],
        ['jobPostingsJsearch', hc('contractor_job_postings', (q) => q.eq('source', 'jsearch'))],
        ['jobPostingsUsajobs', hc('contractor_job_postings', (q) => q.eq('source', 'usajobs'))],
        ['grantsPosted', hc('grants_cache', (q) => q.eq('status', 'posted'))],
        ['grantsForecasted', hc('grants_cache', (q) => q.eq('status', 'forecasted'))],
        ['research', hc('aggregated_opportunities')],
        ['resNih', hc('aggregated_opportunities', (q) => q.eq('source', 'nih_reporter'))],
        ['resDarpa', hc('aggregated_opportunities', (q) => q.eq('source', 'darpa_baa'))],
        ['resGrantsGov', hc('aggregated_opportunities', (q) => q.eq('source', 'grants_gov'))],
        ['resNsf', hc('aggregated_opportunities', (q) => q.eq('source', 'nsf_sbir'))],
        ['resTypeGrant', hc('aggregated_opportunities', (q) => q.eq('opportunity_type', 'grant'))],
        ['resTypeSbir', hc('aggregated_opportunities', (q) => q.eq('opportunity_type', 'sbir_sttr'))],
        ['resTypeBaa', hc('aggregated_opportunities', (q) => q.eq('opportunity_type', 'baa'))],
        ['ragDocs', hc('mindy_rag_documents')],
        ['ragChunks', hc('mindy_rag_chunks')],
        ['gaoLiving', hc('institute_sources', (q) => q.eq('source_type', 'gao_report'))],
        ['gaoLivingWithUrl', hc('institute_sources', (q) => q.eq('source_type', 'gao_report').not('source_url', 'is', null))],
        ['igDocs', hc('institute_sources', (q) => q.eq('source_type', 'ig_report'))],
        ['crsDocs', hc('institute_sources', (q) => q.eq('source_type', 'crs_report'))],
        ['budgetJustDocs', hc('institute_sources', (q) => q.eq('source_type', 'budget_justification'))],
        ['strategicPlanDocs', hc('institute_sources', (q) => q.eq('source_type', 'strategic_plan'))],
        ['sourcedClaims', hc('agency_pain_points_db')],
        ['sourcedClaimsBacked', hc('agency_pain_points_db', (q) => q.not('institute_source_ids', 'is', null))],
        ['intelChanges', hc('intelligence_changes')],
        ['histGao', hc('agency_intelligence', (q) => q.eq('intelligence_type', 'gao_high_risk'))],
        ['contractPatterns', hc('agency_intelligence', (q) => q.eq('intelligence_type', 'contract_pattern'))],
        ['agencyIntelTotal', hc('agency_intelligence')],
        ['samEntities', hc('sam_entities')],
        ['dodSbir', hc('dod_sbir_topics')],
        ['usaspendingAwards', hc('usaspending_awards')],
      ];
      const vals = await Promise.all(entries.map(([, p]) => p));
      return Object.fromEntries(entries.map(([k], i) => [k, vals[i]])) as Record<string, number | null>;
    })(),
    // forecasts per issuing agency (closed vocabulary → head-counts, no row paging)
    Promise.all(FORECAST_SOURCE_AGENCY_CODES.map(async (code) =>
      [code, await hc('agency_forecasts', (q) => q.eq('source_agency', code))] as const)),
    // data clocks
    (async () => {
      const e: Array<[string, Promise<string | null>]> = [
        ['sam', edgeValue(sb, 'sam_opportunities', 'created_at')],
        ['contacts', edgeValue(sb, 'federal_contacts', 'updated_at')],
        ['recompetes', edgeValue(sb, 'recompete_opportunities', 'last_synced_at')],
        ['forecasts', edgeValue(sb, 'agency_forecasts', 'updated_at')],
        ['events', edgeValue(sb, 'sam_events', 'extracted_at')],
        ['dibbs', edgeValue(sb, 'dibbs_rfqs', 'synced_at')],
        ['gaoProtests', edgeValue(sb, 'gao_protest_decisions', 'loaded_at')],
        ['gaoProtestsPubMax', edgeValue(sb, 'gao_protest_decisions', 'published_date')],
        ['grants', edgeValue(sb, 'grants_cache', 'synced_at')],
        ['jobPostings', edgeValue(sb, 'contractor_job_postings', 'last_seen_at')],
        ['dodaac', edgeValue(sb, 'dodaac_directory', 'updated_at')],
        ['resNih', edgeValue(sb, 'aggregated_opportunities', 'updated_at', { filter: (q) => q.eq('source', 'nih_reporter') })],
        ['resDarpa', edgeValue(sb, 'aggregated_opportunities', 'updated_at', { filter: (q) => q.eq('source', 'darpa_baa') })],
        ['resGrantsGov', edgeValue(sb, 'aggregated_opportunities', 'updated_at', { filter: (q) => q.eq('source', 'grants_gov') })],
        ['ragIngested', edgeValue(sb, 'mindy_rag_documents', 'ingested_at')],
        ['gaoPubMin', edgeValue(sb, 'institute_sources', 'publication_date', { asc: true, filter: (q) => q.eq('source_type', 'gao_report') })],
        ['gaoPubMax', edgeValue(sb, 'institute_sources', 'publication_date', { filter: (q) => q.eq('source_type', 'gao_report') })],
        ['gaoDiscovered', edgeValue(sb, 'institute_sources', 'discovered_at', { filter: (q) => q.eq('source_type', 'gao_report') })],
        ['claimsEvidence', edgeValue(sb, 'agency_pain_points_db', 'last_evidence_at')],
        ['samEntities', edgeValue(sb, 'sam_entities', 'synced_at')],
        ['usaspendingAwards', edgeValue(sb, 'usaspending_awards', 'synced_at')],
        ['histGaoMin', edgeValue(sb, 'agency_intelligence', 'publication_date', { asc: true, filter: (q) => q.eq('intelligence_type', 'gao_high_risk') })],
        ['histGaoMax', edgeValue(sb, 'agency_intelligence', 'publication_date', { filter: (q) => q.eq('intelligence_type', 'gao_high_risk') })],
      ];
      const vals = await Promise.all(e.map(([, p]) => p));
      return Object.fromEntries(e.map(([k], i) => [k, vals[i]])) as Record<string, string | null>;
    })(),
    // The legislative corpus is small (tens of rows) but is read with PROVEN exhaustion —
    // a `.limit(n)` above 1,000 silently returns 1,000 rows (PostgREST cap). An unproven
    // read is treated as unmeasured, never as a partial answer.
    (async () => {
      try {
        const res = await readAllPages<{ source_type: string; document_number: string; publication_date: string | null; raw: Record<string, unknown> | null }>(
          () => sb.from('institute_sources')
            .select('source_type, document_number, publication_date, raw')
            .in('source_type', LEGISLATIVE_TYPES as unknown as string[])
            .order('document_number', { ascending: true }),
          { maxRows: 20_000 },
        );
        return res.error || !res.exhausted ? null : res.rows;
      } catch { return null; }
    })(),
    // control plane
    (async () => {
      try {
        const [ds, dsi] = await Promise.all([
          sb.from('data_sources').select('key, record_count, last_built, notes'),
          sb.from('data_source_instances').select('dataset_key, source_key, source_state, intervention_state, held_population, last_data_advance, last_verified_ingest, last_successful_check, last_poll'),
        ]);
        return {
          sources: ds.error ? null : (ds.data as Array<{ key: string; record_count: number | null; last_built: string | null; notes: string | null }>),
          instances: dsi.error ? null : (dsi.data as Array<{ dataset_key: string; source_key: string; source_state: string | null; intervention_state: string | null; held_population: number | null; last_data_advance: string | null; last_verified_ingest: string | null; last_successful_check: string | null; last_poll: string | null }>),
        };
      } catch { return { sources: null, instances: null }; }
    })(),
    (async () => {
      try {
        const { data, error } = await sb.from('cron_jobs').select('job_name, cron_expr, enabled').in('job_name', allCronJobs);
        return error ? null : (data as Array<{ job_name: string; cron_expr: string | null; enabled: boolean | string | null }>);
      } catch { return null; }
    })(),
    // Latest run PER JOB. A single "last 21 days, newest first" read hits the 1,000-row
    // cap within ~7 days (embed-sow-corpus alone logs ~96 runs/day) and would silently
    // drop a weekly job's run — exactly the legislation run this page must show.
    Promise.all(allCronJobs.map(async (job) => {
      try {
        const { data, error } = await sb.from('cron_job_runs')
          .select('job_name, started_at, status, http_status')
          .eq('job_name', job)
          .order('started_at', { ascending: false })
          .limit(1);
        if (error) return null;
        return ((data ?? []) as Array<{ job_name: string; started_at: string; status: string | null; http_status: number | null }>)[0] ?? null;
      } catch { return null; }
    })).then((rows) => rows.filter((r): r is NonNullable<typeof r> => r != null)),
    Promise.all([bqCount(BQ_TABLES.recipientsRollup), bqCount(BQ_TABLES.recipients), bqCount(BQ_TABLES.awards)]),
  ]);
  const c = counts;
  const e = edges;
  const [contractorCompanies, contractorUeis, bqAwards] = bq;
  const bqAwardsRow = controlPlane.sources?.find((s) => s.key === 'bq_awards') ?? null;
  const bqAwardsBuilt = bqAwardsRow?.last_built ?? null;
  // The ingest stamps its own clocks (source MAX(action_date) + run times) into the registry
  // notes, so the warehouse's data date is read without scanning 65M BigQuery rows.
  const awardClocks = resolveAwardsIngestClocks({ notes: bqAwardsRow?.notes, lastBuilt: bqAwardsBuilt });
  const awardFreshness = classifyFreshness({ clocks: awardClocks, now: now.toISOString() });
  // An uncovered laggard cohort (#3142) is a known hole recorded by the failed weekly run. While it is open the
  // warehouse cannot read CURRENT, even when the clocks of an earlier run are still inside their window.
  const laggardDebt = openLaggardDebt(bqAwardsRow?.notes, awardClocks);
  const awardState: FreshnessState =
    laggardDebt ? 'STALE'
      : awardFreshness.status === 'healthy' ? 'CURRENT'
        : awardFreshness.status === 'unmeasured' ? 'UNKNOWN'
          : 'STALE'; // upstream_stale and ingest_broken both mean the data is behind

  // ── Control-plane helpers ─────────────────────────────────────────────────────
  const instances = controlPlane.instances ?? [];
  /** Known producer bindings — null when we have no schedule to judge. */
  const PRODUCER_JOBS: Record<string, readonly string[]> = {
    dibbs_dla_flat_files: CRON_JOBS.dibbs,
    sam_opportunities_sam_gov: CRON_JOBS.sam,
    grants_gov_api: CRON_JOBS.grants,
    research_nih_reporter: ['snapshot-multisite-nih'],
    research_darpa_baa: ['snapshot-multisite-darpa'],
    research_nsf_sbir: ['snapshot-multisite-nsf'],
  };
  const producerEnabled = (sourceKey: string): boolean | null => {
    const jobNames = PRODUCER_JOBS[sourceKey];
    if (!jobNames) return null;
    const rows = jobNames
      .map((j) => (cronRows ?? []).find((x) => x.job_name === j))
      .filter(Boolean);
    if (!rows.length) return null;
    return rows.some((r) => r && (r.enabled === true || r.enabled === 'true'));
  };
  const instanceFreshness = (datasetKey: string): InstanceFreshness[] =>
    instances.filter((i) => i.dataset_key === datasetKey).map((i) => ({
      sourceKey: i.source_key,
      state: honestInstanceState({
        sourceState: i.source_state,
        lastVerifiedIngest: i.last_verified_ingest,
        lastDataAdvance: i.last_data_advance,
        producerEnabled: producerEnabled(i.source_key),
      }),
      sourceState: i.source_state,
      interventionState: i.intervention_state,
      heldPopulation: i.held_population,
      lastDataAdvance: i.last_data_advance,
    }));
  const instance = (sourceKey: string) => instances.find((i) => i.source_key === sourceKey) ?? null;

  const latestRun = (job: string): ScheduledRun | null => {
    const r = (runRows ?? []).find((x) => x.job_name === job);
    return r ? { at: r.started_at, status: r.status, httpStatus: r.http_status } : null;
  };
  const schedule = (job: string, lastPoll: string | null = null): ScheduleTruth => {
    const row = (cronRows ?? []).find((x) => x.job_name === job);
    return scheduleTruth({
      job,
      cron: row?.cron_expr ?? null,
      enabled: row ? row.enabled === true || row.enabled === 'true' : null,
      lastScheduledRun: latestRun(job),
      lastPoll,
      now,
    });
  };
  const schedules = (jobs: readonly string[]) => jobs.map((j) => schedule(j));

  /** Instance state when the control plane measures it; otherwise the data clock. */
  const fresh = (o: {
    instanceKey?: string;
    asOf: string | null;
    cadenceHours: number | null;
    basis: string;
    jobs?: readonly string[];
    detail?: string;
    /**
     * DIBBS and grants stamp synced_at on every touched row and were registered
     * source_state=current with null clocks. For those, a job run is not freshness.
     */
    separateAttemptFromIngest?: boolean;
  }): Freshness => {
    const inst = o.instanceKey ? instance(o.instanceKey) : null;
    if (o.separateAttemptFromIngest) {
      const report = reportedCollectionFreshness({
        sourceState: inst?.source_state ?? null,
        lastPoll: inst?.last_poll ?? null,
        lastSuccessfulCheck: inst?.last_successful_check ?? null,
        lastVerifiedIngest: inst?.last_verified_ingest ?? null,
        lastDataAdvance: inst?.last_data_advance ?? null,
        recordsReceived: null,
        rowTouchAt: o.asOf,
        cadenceHours: o.cadenceHours,
        now,
        producerEnabled: inst ? producerEnabled(inst.source_key) : null,
      });
      return {
        state: report.state,
        asOf: report.asOf,
        basis: `${report.basis}. Row-touch clock was ${o.basis}.`,
        detail: [o.detail, report.warning].filter(Boolean).join(' '),
        schedules: o.jobs ? schedules(o.jobs) : undefined,
      };
    }
    const instState = inst
      ? honestInstanceState({
          sourceState: inst.source_state,
          lastVerifiedIngest: inst.last_verified_ingest,
          lastDataAdvance: inst.last_data_advance,
          producerEnabled: producerEnabled(inst.source_key),
        })
      : null;
    const useInstance = instState != null && instState !== 'UNKNOWN';
    return {
      state: useInstance ? instState! : timestampState(o.asOf, o.cadenceHours, now),
      asOf: o.asOf,
      basis: useInstance
        ? `control plane ${o.instanceKey} (${inst!.source_state}); data clock ${o.basis}`
        : o.basis,
      detail: o.detail,
      schedules: o.jobs ? schedules(o.jobs) : undefined,
    };
  };

  // ── Derived facts ─────────────────────────────────────────────────────────────
  const sc = staticClaims();
  const forecastIssuers = forecastByAgency.filter(([, n]) => (n ?? 0) > 0).map(([code]) => code as string);
  const forecastInstances = instanceFreshness('forecast_intelligence');
  const researchInstances = instanceFreshness('research_multisite');

  const embIndexed = c.embSow == null || c.embDesc == null ? null : c.embSow + c.embDesc;
  const rcSyntheticKnown = c.rcSynthetic ?? null;
  const rcUnderlying = c.rcTotal == null || rcSyntheticKnown == null ? null : c.rcTotal - rcSyntheticKnown;
  const rcOtherFlag = [c.rcTotal, c.rcServed, c.rcExpired, c.rcSynthetic, c.rcPlaceholder, c.rcSentinel, c.rcImplausible].some((x) => x == null)
    ? null
    : c.rcTotal! - c.rcServed! - c.rcExpired! - c.rcSynthetic! - c.rcPlaceholder! - c.rcSentinel! - c.rcImplausible!;

  // Legislation breakdown from the rows themselves.
  const leg = legislativeRows ?? [];
  const legBy = (t: string) => (legislativeRows ? leg.filter((r) => r.source_type === t).length : null);
  const legErrata = legislativeRows ? leg.filter((r) => /ERRATA/i.test(r.document_number)).length : null;
  const legFys = legislativeRows
    ? [...new Set(leg.map((r) => Number((r.raw as { fiscalYear?: unknown } | null)?.fiscalYear)).filter((n) => Number.isFinite(n) && n > 2000))].sort()
    : [];
  const legPubDates = leg.map((r) => r.publication_date).filter((d): d is string => !!d).sort();
  const legInst = instance('institute_legislation');
  const legSchedule = schedule('institute-legislation-sync', legInst?.last_poll ?? null);

  const gaoInst = instance('institute_gao');
  const gaoRun = latestRun('institute-gao-sync');
  const gaoPollFailed = gaoRun != null && (
    gaoRun.status === 'error'
    || gaoRun.status === 'partial'
    || (gaoRun.httpStatus != null && gaoRun.httpStatus >= 500)
  );
  const gaoNotes = controlPlane.sources?.find((s) => s.key === 'institute_gao')?.notes ?? null;
  const gaoDecoded = decodeGaoClocks(gaoNotes);
  const gaoClocks: GaoClocks | null = gaoDecoded ?? (gaoInst?.last_poll
    ? {
        lastPoll: gaoInst.last_poll,
        lastSourceAdvance: gaoInst.last_data_advance,
        lastIntelligenceChange: e.claimsEvidence,
      }
    : null);
  const claimsFresh = classifySourcedClaimsFreshness({
    clocks: gaoClocks,
    pollFailed: gaoPollFailed,
    evidenceAt: e.claimsEvidence,
    now,
  });
  const budgetAsOf = (budgetData as { lastUpdated?: string }).lastUpdated ?? null;
  const budgetAgencies = Object.keys((budgetData as { agencies?: Record<string, unknown> }).agencies || {}).length;
  const budgetFys = (budgetData as { fiscalYears?: number[] }).fiscalYears ?? [];
  const painAsOf = STATIC_FILE_AS_OF['src/data/agency-pain-points.json'];

  const researchUpstreams = [
    (c.resNih ?? 0) > 0 ? 'nih_reporter' : null,
    (c.resDarpa ?? 0) > 0 ? 'darpa' : null,
    (c.resGrantsGov ?? 0) > 0 ? 'grants_gov' : null,
    (c.resNsf ?? 0) > 0 ? 'nsf_sbir' : null,
  ].filter((x): x is string => !!x);

  const attribution = (label: string, claims: number, livingRecords: number | null) => ({ label, claims, livingRecords });

  // ── The inventory ─────────────────────────────────────────────────────────────
  const datasets: InventoryDataset[] = [
    // ─── OWNED SOURCE CORPORA ───────────────────────────────────────────────────
    {
      key: 'sam_opps', label: 'SAM.gov opportunities', kind: 'source_corpus',
      stored: c.samTotal, unit: 'notices',
      served: { count: c.samActive, label: 'active / currently open', excluded: [
        { label: 'archived / closed (kept as history — lookup, recompete + incumbent evidence)', count: c.samTotal == null || c.samActive == null ? null : c.samTotal - c.samActive },
      ] },
      headlineContribution: c.samTotal,
      freshness: fresh({ instanceKey: 'sam_opportunities_sam_gov', asOf: e.sam, cadenceHours: 24, basis: 'MAX(sam_opportunities.created_at)', jobs: CRON_JOBS.sam }),
      surface: { state: 'customer_readable', tools: ['find_opportunities', 'search_sam_opportunities', 'lookup_solicitation'], app: ['Opportunity Map', 'Daily alerts'] },
      upstreams: ['sam_gov'], provenance: 'Mirror of the SAM.gov Opportunities API — active AND historical notices. Only the active slice is "open".',
    },
    {
      key: 'bq_awards', label: 'Federal award transactions (USASpending warehouse)', kind: 'source_corpus',
      grain: 'transaction',
      stored: bqAwards, unit: 'award transactions (transaction grain)',
      headlineContribution: bqAwards,
      freshness: {
        state: awardState,
        asOf: awardClocks?.sourceActionMax ?? null,
        basis: 'ingest clocks in data_sources.bq_awards (source MAX(action_date) + run times; classifyFreshness)',
        ingest: {
          status: awardFreshness.status,
          sourceAgeDays: awardFreshness.sourceAgeDays,
          runAgeDays: awardFreshness.runAgeDays,
          staleAfterDays: AWARDS_INGEST_STALE_DAYS,
        },
        ...(laggardDebt ? { laggardDebt } : {}),
        detail: [
          ...(laggardDebt ? [describeLaggardDebt(laggardDebt)] : []),
          `ingest: ${awardFreshness.status}`
            + (awardFreshness.sourceAgeDays != null ? ` · source ${awardFreshness.sourceAgeDays}d behind` : '')
            + (awardFreshness.runAgeDays != null ? ` · last run ${awardFreshness.runAgeDays}d ago` : ''),
          // Not measured here: per-agency/month cohort completeness needs a BigQuery scan.
          'RECENCY ONLY — not completeness. Per-agency monthly cohort completeness is checked by `npm run verify:oracles -- --only freshness`, which can fail while this reads CURRENT.',
        ].join(' · '),
      },
      surface: { state: 'customer_readable', tools: ['get_contractor_award_history', 'find_capable_contractors'], app: ['/awards pages', 'Contractor pages'] },
      upstreams: ['usaspending'], provenance: 'USASpending contract award TRANSACTIONS in BigQuery — transaction grain (each modification is a row, keyed by txn_id), so this is not a count of distinct awards. Contractor companies and the buying-office directory are derived from it.',
    },
    {
      key: 'sam_entities', label: 'SAM entity registrations', kind: 'source_corpus',
      stored: c.samEntities, unit: 'entity records',
      headlineContribution: c.samEntities,
      freshness: fresh({
        asOf: e.samEntities,
        cadenceHours: 24 * 7,
        basis: 'MAX(sam_entities.synced_at). Incremental slices via sync-gov-buyer-data?pull=entities, checkpointed in sam_entities_sync_state, chained from the full SAM opportunity sync. Not a full reimport. A missing synced_at is unknown, not stale and not zero.',
        jobs: CRON_JOBS.samEntities,
      }),
      surface: { state: 'customer_readable', tools: ['lookup_sam_entity'], note: 'local-first entity lookup; live SAM only for gaps. A mirror hit is labeled as_of the row sync time.' },
      upstreams: ['sam_gov'], provenance: 'SAM.gov entity export (UEI, CAGE, NAICS, certifications). Overlaps the award-derived contractor companies — different record type, not deduplicated.',
    },
    {
      key: 'usaspending_awards_mirror', label: 'USASpending awards mirror (legacy, Supabase)', kind: 'source_corpus',
      stored: c.usaspendingAwards, unit: 'award rows',
      headlineContribution: 0,
      headlineNote: 'excluded from the headline — a small subset of the award warehouse above',
      freshness: fresh({ asOf: e.usaspendingAwards, cadenceHours: 24 * 7, basis: 'MAX(usaspending_awards.synced_at)', jobs: CRON_JOBS.usaspendingAwards }),
      surface: { state: 'customer_readable', tools: ['get_contractor_award_history'], note: 'name-search sales-history path reads this mirror' },
      upstreams: ['usaspending'], provenance: 'Weekly USASpending API pull into Supabase. The same award population as the BigQuery warehouse.',
    },
    {
      key: 'forecasts', label: 'Agency procurement forecasts', kind: 'source_corpus',
      stored: c.forecasts, unit: 'forecast records',
      breakdown: [
        ...forecastByAgency.filter(([, n]) => (n ?? 0) > 0).sort((a, b) => (b[1] ?? 0) - (a[1] ?? 0))
          .map(([code, n]) => ({ label: code as string, count: n })),
        ...(() => {
          const known = forecastByAgency.reduce((s, [, n]) => s + (n ?? 0), 0);
          const rest = c.forecasts == null ? null : c.forecasts - known;
          return rest ? [{ label: 'outside the closed source_agency vocabulary', count: rest }] : [];
        })(),
      ],
      headlineContribution: c.forecasts,
      freshness: {
        state: forecastInstances.length ? corpusFreshness(forecastInstances.map((i) => i.state)) : timestampState(e.forecasts, 24, now),
        asOf: e.forecasts,
        basis: `corpus of ${forecastInstances.length} registered feeds (data_source_instances); aggregate clock MAX(agency_forecasts.updated_at)`,
        detail: [
          `${forecastIssuers.length} issuing agencies hold rows; ${forecastInstances.length} have a registered feed in the control plane (${summarizeStates(forecastInstances.map((i) => i.state))}). Agencies without a registered feed are not health-monitored.`,
          forecastInstances.some((i) => i.state === 'UNREACHABLE')
            ? `Unreachable feeds (not zero rows): ${forecastInstances.filter((i) => i.state === 'UNREACHABLE').map((i) => i.sourceKey).join(', ')}.`
            : '',
        ].filter(Boolean).join(' '),
        instances: forecastInstances,
        schedules: schedules(CRON_JOBS.forecasts),
      },
      surface: { state: 'customer_readable', tools: ['get_agency_forecasts', 'find_opportunities'], app: ['Forecasts panel', 'Opportunity Map'] },
      upstreams: [], // issuers are counted from the measured source_agency values
      provenance: 'Scraped / imported from agency forecast portals (own sites, GSA Acquisition Gateway, spreadsheets, PDFs), unified to one schema.',
    },
    {
      key: 'recompetes', label: 'Expiring contracts (recompetes)', kind: 'source_corpus',
      stored: c.rcTotal, unit: 'contract rows',
      served: { count: c.rcServed, label: 'served / eligible (quality_flag IS NULL)', excluded: [
        { label: 'expired', count: c.rcExpired },
        { label: 'grouped_synthetic (legacy Recipient+Agency+NAICS groups — not contracts)', count: c.rcSynthetic },
        { label: 'placeholder_value', count: c.rcPlaceholder },
        { label: 'sentinel_value', count: c.rcSentinel },
        { label: 'implausible_value', count: c.rcImplausible },
        ...(rcOtherFlag ? [{ label: 'other quality flags', count: rcOtherFlag }] : []),
      ] },
      headlineContribution: rcUnderlying,
      headlineNote: 'stored minus grouped_synthetic rows, which are aggregates of other contracts rather than contracts',
      freshness: fresh({ asOf: e.recompetes, cadenceHours: 1, basis: 'MAX(recompete_opportunities.last_synced_at)', jobs: CRON_JOBS.recompetes }),
      surface: { state: 'customer_readable', tools: ['get_expiring_contracts', 'find_opportunities'], app: ['Recompetes panel', 'Briefings'] },
      upstreams: ['usaspending'], provenance: 'Per-contract rows from the USASpending Awards API. Only unflagged rows reach customers.',
      note: 'Contracts overlap the contractor population\'s award history (same USASpending population) — different record types, not deduplicated.',
    },
    {
      key: 'dibbs', label: 'DLA small-buy RFQs (DIBBS)', kind: 'source_corpus',
      stored: c.dibbs, unit: 'RFQs',
      headlineContribution: c.dibbs,
      freshness: fresh({ instanceKey: 'dibbs_dla_flat_files', asOf: e.dibbs, cadenceHours: 24, basis: 'MAX(dibbs_rfqs.synced_at)', jobs: CRON_JOBS.dibbs,
        separateAttemptFromIngest: true,
        detail: 'Stored total, not currently-open: dibbs_rfqs.status is not populated, so an open/closed split cannot be measured. synced_at is a row-touch clock, not a nonempty ingest.' }),
      surface: { state: 'customer_readable', tools: [], app: ['DIBBS panel', 'Opportunity Map', 'Opportunity detail'] },
      upstreams: ['dla_dibbs'], provenance: 'DLA DIBBS solicitations mirrored nightly — defense buys below the SAM.gov posting threshold.',
    },
    {
      key: 'grants', label: 'Federal grants', kind: 'source_corpus',
      stored: c.grants, unit: 'grant opportunities',
      breakdown: [{ label: 'posted', count: c.grantsPosted }, { label: 'forecasted', count: c.grantsForecasted }],
      headlineContribution: c.grants,
      freshness: fresh({ instanceKey: 'grants_gov_api', asOf: e.grants, cadenceHours: 24, basis: 'MAX(grants_cache.synced_at)', jobs: CRON_JOBS.grants,
        separateAttemptFromIngest: true,
        detail: 'synced_at moves when a row is touched. Freshness is the last nonempty ingest, which a scheduled run does not reset.' }),
      surface: { state: 'customer_readable', tools: ['search_grants'], app: ['Opportunity Map grants layer'] },
      upstreams: ['grants_gov'], provenance: 'Grants.gov mirrored nightly into grants_cache.',
      note: 'The research corpus below also holds a small Grants.gov slice from a different producer. Not deduplicated.',
    },
    (() => {
      const jobsHealth = classifyJobPostingHealth({
        held: c.jobPostings,
        asOf: e.jobPostings,
        cadenceHours: 24,
        now,
      });
      const live = jobsHealth.state === 'PASSTHROUGH';
      return {
      key: 'contractor_job_postings', label: 'Contractor + federal job postings', kind: 'source_corpus' as const,
      stored: jobsHealth.stored, unit: 'postings',
      breakdown: [
        { label: 'persisted mirror rows — not the customer count while the live USAJobs read is serving', count: jobsHealth.mirrorRows },
        { label: 'contractor postings (JSearch)', count: c.jobPostingsJsearch },
        { label: 'federal agency postings (USAJobs)', count: c.jobPostingsUsajobs },
      ],
      headlineContribution: jobsHealth.headlineContribution,
      freshness: {
        state: jobsHealth.state,
        asOf: live ? null : e.jobPostings,
        basis: jobsHealth.basis,
        detail: jobsHealth.detail,
        schedules: schedules(CRON_JOBS.contractorJobs),
      },
      surface: live
        ? { state: 'passthrough' as const, tools: ['search_govcon_jobs'], app: ['/jobs'], note: 'Federal openings are read live from USAJobs. Contractor (JSearch) counts stay unknown until the mirror is serving.' }
        : { state: 'internal_only' as const, tools: [], app: [] as string[], note: 'Persisted mirror is the serving copy. The live USAJobs read is the fallback when it is empty.' },
      upstreams: ['jsearch', 'usajobs'],
      provenance: 'Federal customer jobs are a live USAJobs query when the mirror has no clock. JSearch contractor postings are persisted only when sync-contractor-jobs writes them.',
      };
    })(),
    {
      key: 'research_funding', label: 'Research & Lab Funding Opportunities', kind: 'source_corpus',
      stored: c.research, unit: 'opportunities',
      breakdown: [
        { label: 'NIH RePORTER', count: c.resNih, note: e.resNih ? `last advanced ${e.resNih.slice(0, 10)}` : undefined },
        { label: 'Grants.gov research slice', count: c.resGrantsGov, note: e.resGrantsGov ? `last advanced ${e.resGrantsGov.slice(0, 10)}` : undefined },
        { label: 'DARPA BAA', count: c.resDarpa, note: e.resDarpa ? `last advanced ${e.resDarpa.slice(0, 10)}` : undefined },
        { label: 'NSF SBIR/STTR', count: null, note: 'unavailable — api.www.sbir.gov returns HTTP 403, so this feed is not collected. That is not a count of zero opportunities.' },
        { label: 'view: SBIR / STTR (opportunity_type) — what search_sbir reads', count: c.resTypeSbir, note: 'subset of the above, not additive' },
        { label: 'view: grant-type', count: c.resTypeGrant, note: 'subset, not additive' },
        { label: 'view: BAA', count: c.resTypeBaa, note: 'subset, not additive' },
      ],
      headlineContribution: c.research,
      freshness: {
        state: researchInstances.length ? corpusFreshness(researchInstances.map((i) => i.state)) : timestampState(e.resNih, 24, now),
        asOf: e.resNih,
        basis: `corpus of ${researchInstances.length} registered feeds; asOf = newest NIH advance`,
        detail: [
          summarizeStates(researchInstances.map((i) => i.state)),
          researchInstances.some((i) => i.state === 'UNREACHABLE')
            ? `Unreachable feeds (not zero rows): ${researchInstances.filter((i) => i.state === 'UNREACHABLE').map((i) => i.sourceKey).join(', ')}.`
            : '',
          'NSF SBIR stays uncollected while api.www.sbir.gov returns HTTP 403. That absence is not a count of zero.',
        ].filter(Boolean).join(' '),
        instances: researchInstances,
        schedules: schedules(CRON_JOBS.research),
      },
      surface: { state: 'customer_readable', tools: ['search_sbir'], app: ['Market scan'] },
      upstreams: researchUpstreams, provenance: 'Research/lab funding that never posts to SAM.gov, mirrored into one store. Only sources with rows count as contributing.',
    },
    (() => {
      const dodRun = latestRun('sync-dod-sbir');
      const dodHealth = classifyDodSbirHealth({
        held: c.dodSbir,
        httpStatus: dodRun?.httpStatus ?? null,
        runStatus: dodRun?.status ?? null,
      });
      return {
      key: 'dod_sbir_topics', label: 'DoD SBIR/STTR topics', kind: 'source_corpus' as const,
      stored: c.dodSbir, unit: 'topics',
      headlineContribution: c.dodSbir,
      freshness: {
        state: dodHealth.state,
        asOf: null,
        basis: 'dod_sbir_topics count plus the latest sync-dod-sbir run. A failed count is unknown, not zero. The job stays enabled when sbir.gov is down.',
        detail: dodHealth.detail,
        schedules: schedules(CRON_JOBS.dodSbir),
      },
      surface: {
        state: 'customer_readable' as const,
        tools: ['search_sbir'],
        note: c.dodSbir == null
          ? 'held count unmeasured — search_sbir must not be told this corpus is empty'
          : c.dodSbir === 0
            ? 'wired to search_sbir; the corpus has 0 rows, which is not a successful sync'
            : undefined,
      },
      upstreams: ['sbir_gov'], provenance: 'SBIR.gov DoD topics API mirrored into dod_sbir_topics. sync-dod-sbir returns 503 when the source is down.',
      };
    })(),
    {
      key: 'legislation', label: 'Legislation (NDAA / defense acquisition measures)', kind: 'source_corpus',
      stored: legislativeRows ? leg.length : null, unit: 'source records',
      breakdown: [
        { label: 'bill versions', count: legBy('introduced_bill'), note: 'one record per text version (IS/IH/RS/RH/ES/EH/…)' },
        { label: 'enacted-law records', count: legBy('enacted_law'), note: 'law status (becameLaw / lawNumber) held per record' },
        { label: 'committee reports', count: legBy('committee_report'), note: legErrata ? `includes ${legErrata} errata` : undefined },
        { label: 'appropriation records', count: legBy('appropriation') },
        { label: 'NDAA provision records', count: legBy('ndaa_provision') },
      ],
      headlineContribution: legislativeRows ? leg.length : null,
      freshness: {
        state: legInst ? mapSourceState(legInst.source_state) : 'UNKNOWN',
        asOf: legInst?.last_data_advance ?? null,
        basis: 'control plane institute_legislation (last_data_advance); schedule from cron_jobs + cron_job_runs',
        detail: [
          legInst ? `coverage state: ${legInst.source_state} / intervention: ${legInst.intervention_state}` : 'no control-plane instance',
          legSchedule.recurrence === 'proven' ? 'scheduled recurrence: proven' : `scheduled recurrence: ${legSchedule.recurrence.replace(/_/g, ' ').toUpperCase()}`,
        ].join(' · '),
        schedules: [legSchedule],
      },
      surface: { state: 'customer_readable', tools: ['get_legislation_status', 'get_agency_intel'], note: 'get_agency_intel carries a legislation section per department' },
      upstreams: ['congress_gov'],
      provenance: `Congress.gov API: bill-version, law and committee-report METADATA with links (titles, dates, law status, fiscal year). Bill TEXT is not held. FY coverage: ${legFys.length ? legFys.map((y) => `FY${y}`).join(', ') : 'unmeasured'}${legPubDates.length ? `; published ${legPubDates[0]} → ${legPubDates[legPubDates.length - 1]}` : ''}.`,
    },
    {
      key: 'gao_living', label: 'GAO reports (living)', kind: 'source_corpus',
      stored: c.gaoLiving, unit: 'reports',
      breakdown: [{ label: 'with a source URL', count: c.gaoLivingWithUrl }],
      headlineContribution: c.gaoLiving,
      freshness: fresh({ instanceKey: 'institute_gao', asOf: gaoInst?.last_data_advance ?? e.gaoDiscovered, cadenceHours: 24, basis: 'MAX(institute_sources.discovered_at) for gao_report', jobs: CRON_JOBS.gao,
        detail: e.gaoPubMin && e.gaoPubMax ? `publication range ${e.gaoPubMin} → ${e.gaoPubMax}` : undefined }),
      surface: { state: 'customer_readable', tools: ['get_agency_intel', 'understand_customer'], note: 'reached as cited evidence behind sourced pain points' },
      upstreams: ['gao'], provenance: 'GAO reports RSS → institute_sources. Every row carries the GAO document number and URL.',
    },
    {
      key: 'gao_protest_decisions', label: 'GAO bid protest decisions (published)', kind: 'source_corpus',
      stored: c.gaoProtests, unit: 'decisions',
      breakdown: [{ label: 'with the decision text located ("Matter of:")', count: c.gaoProtestsDecisionFound }],
      headlineContribution: c.gaoProtests,
      freshness: fresh({ asOf: e.gaoProtests, cadenceHours: 24, basis: 'MAX(gao_protest_decisions.loaded_at)', jobs: CRON_JOBS.gaoProtests,
        detail: `Seeded from the KMisener90 CC-BY dataset (2009-05-04 → 2025-12-22); sync-gao-protests adds newly published decisions from gao.gov, one request per run. Newest published: ${e.gaoProtestsPubMax ?? 'unmeasured'}. Unmeasured until migration 20261204_gao_protest_decisions.sql is applied.` }),
      surface: { state: 'internal_only', tools: [], note: 'no reader yet; planned for proposal evaluation' },
      upstreams: ['gao'], provenance: 'Published GAO bid protest decisions only (unpublished dismissals are absent). Dataset rows cite repo + commit; collector rows cite gao.gov and the fetch date.',
    },
    {
      key: 'gao_historical', label: 'GAO testimonies — historical (1993–2000)', kind: 'source_corpus',
      stored: c.histGao, unit: 'testimonies',
      headlineContribution: c.histGao,
      freshness: {
        state: 'STATIC', asOf: e.histGaoMax, basis: 'agency_intelligence.publication_date (government date)',
        detail: `frozen GovInfo collection, published ${e.histGaoMin ?? '?'} → ${e.histGaoMax ?? '?'}; fetcher quarantined. NOT current GAO intelligence.`,
      },
      surface: { state: 'withheld', tools: [], note: 'withheld from customers as historical (legacy-gao-currency.ts, 5-year ceiling); admin/historical research only' },
      upstreams: ['govinfo'], provenance: 'GovInfo GAOREPORTS collection. Rows are stamped FY2026 by the old fetcher (fetch year) — that is Mindy\'s clock, not the government\'s.',
    },
    {
      key: 'knowledge_base', label: 'Knowledge base (teaching + podcast + proposals)', kind: 'source_corpus',
      stored: c.ragDocs, unit: 'documents',
      headlineContribution: c.ragDocs,
      freshness: { state: 'MANUAL', asOf: e.ragIngested, basis: 'MAX(mindy_rag_documents.ingested_at) — ingested by script, no scheduled producer' },
      surface: { state: 'customer_readable', tools: ['get_winning_playbook', 'search_podcast_lessons'], app: ['Mindy Chat', 'Proposal Assist'] },
      upstreams: ['govcon_giants'], provenance: 'Internal GovCon Giants corpus (8 yrs teaching, podcast interviews, winning proposals). Ours — not an upstream publisher.',
    },

    // ─── DERIVED / CURATED INTELLIGENCE ─────────────────────────────────────────
    {
      key: 'contacts', label: 'Contacts (government buyers + vendor POCs)', kind: 'derived_intelligence',
      derivedFrom: ['sam_opps', 'sam_entities'],
      stored: c.contactsTotal, unit: 'contact rows',
      served: { count: c.contactsGov, label: 'government buying-office contacts (contact_kind = government_buyer)', excluded: [
        { label: 'vendor entity POCs (contact_kind = vendor_entity_poc) — contractor-side, not decision makers', count: c.contactsVendor },
        { label: 'unclassified (contact_kind IS NULL) — fail closed, never served as buyers', count: c.contactsUnclassified },
      ] },
      headlineContribution: 0,
      freshness: fresh({ instanceKey: 'decision_makers_sam_contacts', asOf: e.contacts, cadenceHours: 2, basis: 'MAX(federal_contacts.updated_at)', jobs: CRON_JOBS.decisionMakers }),
      surface: { state: 'customer_readable', tools: ['search_federal_contacts'], app: ['Contacts map', 'Office rosters'], note: 'customer buyer queries require contact_kind = government_buyer' },
      upstreams: ['sam_gov'], provenance: 'Extracted from SAM notice POCs (government) and the SAM entity export (vendors). Rows, not people.',
    },
    {
      key: 'contractors', label: 'Contractor companies', kind: 'derived_intelligence',
      derivedFrom: ['bq_awards'],
      stored: contractorCompanies, unit: 'companies',
      breakdown: [{ label: 'registered UEIs behind those companies (recipients)', count: contractorUeis, note: 'one company can hold several UEIs — not additive' }],
      headlineContribution: 0,
      headlineNote: 'canonical contractor population (recipients_rollup_merged — contractor-corpus.ts P0 decision); rolled up from the award warehouse',
      freshness: fresh({ asOf: bqAwardsBuilt, cadenceHours: 24 * 7, basis: 'follows the weekly award ingest (data_sources.bq_awards.last_built)' }),
      surface: { state: 'customer_readable', tools: ['search_contractors', 'find_capable_contractors', 'get_contractor_profile'], app: ['Contractor pages'] },
      upstreams: ['usaspending'], provenance: 'One row per company, rolled up from USASpending award recipients in BigQuery.',
    },
    {
      key: 'events', label: 'Event Radar', kind: 'derived_intelligence',
      derivedFrom: ['sam_opps'],
      stored: c.events, unit: 'events',
      headlineContribution: 0,
      freshness: fresh({ asOf: e.events, cadenceHours: 24, basis: 'MAX(sam_events.extracted_at)', jobs: CRON_JOBS.events }),
      surface: { state: 'customer_readable', tools: ['search_federal_events', 'get_federal_event_series'] },
      upstreams: ['sam_gov'], provenance: 'Industry days / sources-sought extracted from SAM notices, DoDAAC-decoded to the buying office.',
    },
    {
      key: 'dodaac_dir', label: 'Buying-office directory', kind: 'derived_intelligence',
      derivedFrom: ['bq_awards'],
      stored: c.dodaac, unit: 'offices',
      headlineContribution: 0,
      freshness: {
        state: timestampState(e.dodaac, 24 * 32, now),
        asOf: e.dodaac,
        basis: 'MAX(dodaac_directory.updated_at). Monthly producer refresh-dodaac-directory (0 9 6 * *). A missing clock is unknown. A code with no stored name stays unnamed.',
        schedules: schedules(CRON_JOBS.dodaac),
      },
      surface: { state: 'customer_readable', tools: ['get_buying_offices'], note: 'Ask Mindy ranks offices from award transactions. Unresolved codes stay unnamed. This directory does not invent contacts.' },
      upstreams: ['usaspending'], provenance: 'Contracting offices decoded from award DoDAACs (USASpending/FPDS in BigQuery).',
    },
    {
      key: 'sourced_pain_points', label: 'Source-backed pain points', kind: 'derived_intelligence',
      derivedFrom: ['gao_living'],
      stored: c.sourcedClaims, unit: 'claims',
      breakdown: [
        { label: 'tied to a held Institute source document', count: c.sourcedClaimsBacked },
        { label: 'change-log events (intelligence_changes)', count: c.intelChanges, note: 'history of these claims, not additional claims' },
      ],
      headlineContribution: 0,
      freshness: {
        state: claimsFresh.state,
        asOf: claimsFresh.asOf,
        basis: claimsFresh.basis,
        detail: claimsFresh.detail,
        schedules: schedules(CRON_JOBS.gao),
      },
      surface: { state: 'customer_readable', tools: ['get_agency_intel', 'understand_customer'], note: 'preferred over legacy claims; public pages show finding, report number, date, and .gov/.mil link. Recommendations stay signed-in.' },
      upstreams: ['gao'], provenance: 'Claims derived from the living GAO corpus, each citing its institute_sources document.',
    },
    {
      key: 'contract_patterns', label: 'Agency contract patterns', kind: 'derived_intelligence',
      derivedFrom: [],
      stored: c.contractPatterns, unit: 'patterns',
      headlineContribution: 0,
      freshness: { state: 'STATIC', asOf: null, basis: 'agency_intelligence (contract_pattern) — one-off build, no scheduled producer' },
      surface: { state: 'internal_only', tools: [], note: 'loaded by getUnifiedAgencyIntelligence; not rendered by a customer tool' },
      upstreams: ['usaspending'], provenance: 'USASpending spending-pattern summaries per agency.',
    },

    // ─── STATIC / MANUAL ────────────────────────────────────────────────────────
    {
      key: 'pain_points', label: 'Agency pain points (curated, static)', kind: 'static_manual',
      stored: sc.painPoints, unit: 'claims',
      headlineContribution: 0,
      freshness: { state: 'STATIC', asOf: painAsOf, basis: 'last change to src/data/agency-pain-points.json (git)' },
      surface: { state: 'customer_readable', tools: ['get_agency_intel', 'understand_customer'], note: 'served as LEGACY (labelled) when no source-backed claim exists' },
      upstreams: [],
      provenance: `Hand-written claims for ${sc.agencies} agencies in a bundled JSON file. ${sc.pp.url} of ${sc.painPoints} carry a source URL. Source names below are PROSE ATTRIBUTIONS inside claims, not held source documents.`,
      proseAttributions: [
        attribution('GAO', sc.pp.gao, c.gaoLiving),
        attribution('IG / OIG', sc.pp.ig, c.igDocs),
        attribution('CRS', sc.pp.crs, c.crsDocs),
        attribution('NDAA', sc.pp.ndaa, legislativeRows ? leg.length : null),
      ],
      note: 'A held GAO or NDAA corpus exists, but these claims are not linked to its records — the living corpus count is shown for contrast, not as backing.',
    },
    {
      key: 'priorities', label: 'Agency spending priorities (curated, static)', kind: 'static_manual',
      stored: sc.priorities, unit: 'claims',
      headlineContribution: 0,
      freshness: { state: 'STATIC', asOf: painAsOf, basis: 'last change to src/data/agency-pain-points.json (git)' },
      surface: { state: 'customer_readable', tools: ['get_agency_intel'] },
      upstreams: [],
      provenance: `Hand-written funded-program claims in the same bundled file. ${sc.pr.url} carry a source URL.`,
      proseAttributions: [
        attribution('GAO', sc.pr.gao, c.gaoLiving),
        attribution('IG / OIG', sc.pr.ig, c.igDocs),
        attribution('CRS', sc.pr.crs, c.crsDocs),
        attribution('NDAA', sc.pr.ndaa, legislativeRows ? leg.length : null),
        attribution('Budget justifications', 0, c.budgetJustDocs),
        attribution('Strategic plans', 0, c.strategicPlanDocs),
      ].filter((a) => a.claims > 0 || a.label === 'IG / OIG' || a.label === 'CRS'),
    },
    {
      key: 'budget_authority', label: 'Budget authority (static file)', kind: 'static_manual',
      stored: budgetAgencies, unit: 'toptier agencies',
      headlineContribution: 0,
      freshness: { state: 'STATIC', asOf: budgetAsOf, basis: 'agency-budget-data.json lastUpdated', detail: `fiscal years ${budgetFys.join(', ') || '?'} — FY2025 enacted, FY2026 President's request` },
      surface: { state: 'customer_readable', tools: ['get_agency_budget_trends'] },
      upstreams: ['omb'], provenance: `Fixed file (OMB FY2026 discretionary request + agency CBJs). Customer tools prefer live agency_budget_authority and budget_programs when those tables are non-empty and label which store is shown. Scheduled acquire job '${CRON_JOBS.budgetIntel[0]}' is one agency page per run. This card stays the fixed file's as-of.`,
    },

    // ─── DERIVED INDEX / REPRESENTATION ─────────────────────────────────────────
    {
      key: 'semantic_index', label: 'Semantic index over SAM notices', kind: 'derived_index',
      derivedFrom: ['sam_opps'],
      stored: embIndexed, unit: 'SAM notices with a vector',
      breakdown: [
        { label: 'SOW / PWS text indexed', count: c.embSow },
        { label: 'description indexed (fallback)', count: c.embDesc },
        { label: 'skipped — under 80 chars of text (empty-array sentinel, NOT a vector)', count: c.embNone, note: 'not counted as indexed' },
        { label: 'not yet processed', count: c.embPending },
      ],
      headlineContribution: 0,
      headlineNote: 'these are SAM notices already counted above — a representation, not more records',
      // The index has no per-row clock; its clock is the embedder's last SUCCESSFUL scheduled run.
      freshness: fresh({
        asOf: (() => { const r = latestRun('embed-sow-corpus'); return r && r.status === 'success' && (r.httpStatus == null || r.httpStatus < 300) ? r.at : null; })(),
        cadenceHours: 1, basis: 'last successful embed-sow-corpus run (the index has no per-row clock)', jobs: CRON_JOBS.embed,
      }),
      surface: { state: 'internal_only', tools: [], note: 'internal enrichment: powers hidden-match alerts and match_recompete_sow ranking; vectors are never returned' },
      upstreams: ['sam_gov'], provenance: 'OpenAI text-embedding-3-small over SAM SOW text (preferred) or description. OpenAI is a processing step, not a source.',
    },
    {
      key: 'knowledge_chunks', label: 'Knowledge-base passages (RAG chunks)', kind: 'derived_index',
      derivedFrom: ['knowledge_base'],
      stored: c.ragChunks, unit: 'passages',
      headlineContribution: 0,
      headlineNote: 'searchable slices of the knowledge-base documents above',
      freshness: { state: 'MANUAL', asOf: e.ragIngested, basis: 'follows knowledge-base ingestion' },
      surface: { state: 'internal_only', tools: [], note: 'retrieval layer behind get_winning_playbook / Chat' },
      upstreams: ['govcon_giants'], provenance: 'Chunked + embedded knowledge-base documents.',
    },

    // ─── LIVE PASSTHROUGH ───────────────────────────────────────────────────────
    {
      key: 'usaspending_live', label: 'USASpending API (live queries)', kind: 'passthrough', stored: null, unit: '—',
      headlineContribution: null,
      freshness: { state: 'PASSTHROUGH', asOf: null, basis: 'fetched live per call (spending_by_award / spending_by_category)' },
      surface: { state: 'passthrough', tools: ['search_past_contracts', 'get_keyword_coverage', 'generate_market_report'] },
      upstreams: ['usaspending'], provenance: 'Live USASpending search API. Distinct from the persisted award warehouse above; keyword coverage is a derived MEASUREMENT computed per call, not a held dataset.',
    },
    {
      key: 'usajobs_live', label: 'USAJobs federal job openings (live)', kind: 'passthrough', stored: null, unit: '—',
      headlineContribution: null,
      freshness: { state: 'PASSTHROUGH', asOf: null, basis: 'fetched live per call; 6h response cache (mcp_external_cache / Next data cache)' },
      surface: { state: 'passthrough', tools: ['search_govcon_jobs'], app: ['/jobs'] },
      upstreams: ['usajobs'], provenance: 'Live USAJobs search API, occupational series 1102 (Contracting) by default. Nothing persisted beyond a short-TTL response cache.',
    },
    {
      key: 'pricing_intel', label: 'GSA CALC+ labor rates', kind: 'passthrough', stored: null, unit: '—',
      headlineContribution: null,
      freshness: { state: 'PASSTHROUGH', asOf: null, basis: 'fetched live per call; 12h response cache (mcp_external_cache)' },
      surface: { state: 'passthrough', tools: ['get_pricing_intel'] },
      upstreams: ['gsa_calc'], provenance: 'Live GSA CALC+ API. Nothing persisted beyond a short-TTL response cache; its population is GSA\'s, not ours.',
    },
    {
      key: 'incumbent_financials', label: 'SEC EDGAR financials', kind: 'passthrough', stored: null, unit: '—',
      headlineContribution: null,
      freshness: { state: 'PASSTHROUGH', asOf: null, basis: 'fetched live per call; 6–24h response cache' },
      surface: { state: 'passthrough', tools: ['get_incumbent_financials'] },
      upstreams: ['sec_edgar'], provenance: 'Live SEC EDGAR companyfacts. Public filers only.',
    },
    {
      key: 'regulatory_demand', label: 'Federal Register documents', kind: 'passthrough', stored: null, unit: '—',
      headlineContribution: null,
      freshness: { state: 'PASSTHROUGH', asOf: null, basis: 'fetched live per call; 1h response cache' },
      surface: { state: 'passthrough', tools: ['get_regulatory_demand'] },
      upstreams: ['federal_register'], provenance: 'Live Federal Register API. No NAICS tagging.',
    },
  ];

  // ── Observation moat — reported SEPARATELY; never enters any source total ─────
  const observation = await measureObservation(sb);

  const totals = computeTotals(datasets);
  const upstreams = countUpstreamPublishers(datasets, forecastIssuers);
  const violations = inventoryViolations(datasets);

  // Control-plane counts that disagree with what we just measured — shown as debt.
  const dsRec = (k: string) => controlPlane.sources?.find((s) => s.key === k)?.record_count ?? null;
  const held = (k: string) => instance(k)?.held_population ?? null;
  const debt = registryDebt([
    { where: 'data_sources.sam_opportunities.record_count', claimed: dsRec('sam_opportunities'), measured: c.samTotal },
    { where: 'data_sources.forecast_intelligence.record_count', claimed: dsRec('forecast_intelligence'), measured: c.forecasts },
    { where: 'data_sources.agency_pain_points.record_count', claimed: dsRec('agency_pain_points'), measured: sc.painPoints },
    { where: 'data_sources.gsa_calc_pricing.record_count (passthrough — should hold no count)', claimed: dsRec('gsa_calc_pricing'), measured: 0 },
    { where: 'data_source_instances.sam_opportunities_sam_gov.held_population', claimed: held('sam_opportunities_sam_gov'), measured: c.samTotal },
    { where: 'data_source_instances.dibbs_dla_flat_files.held_population', claimed: held('dibbs_dla_flat_files'), measured: c.dibbs },
    { where: 'data_source_instances.grants_gov_api.held_population', claimed: held('grants_gov_api'), measured: c.grants },
    { where: 'data_source_instances.institute_gao.held_population', claimed: held('institute_gao'), measured: c.gaoLiving },
    { where: 'data_source_instances.institute_legislation.held_population', claimed: held('institute_legislation'), measured: legislativeRows ? leg.length : null },
    { where: 'data_source_instances.decision_makers_sam_contacts.held_population', claimed: held('decision_makers_sam_contacts'), measured: c.contactsGov },
    { where: 'data_source_instances.decision_makers_vendor_entity_pocs.held_population', claimed: held('decision_makers_vendor_entity_pocs'), measured: c.contactsVendor },
    { where: 'data_source_instances.research_nih_reporter.held_population', claimed: held('research_nih_reporter'), measured: c.resNih },
  ]);

  return NextResponse.json(
    {
      success: true,
      name: 'Mindy Data Core',
      generatedAt: now.toISOString(),
      datasets,
      totals,
      upstreams: {
        ...upstreams,
        definition: 'An upstream is the publisher / authoritative feed whose data we persist. One publisher counts once however many datasets use it. Processing steps (DoDAAC decode, embeddings) and prose attributions are not sources. Forecast issuing agencies each count as a publisher.',
        names: Object.fromEntries(
          [...upstreams.persisted, ...upstreams.passthroughOnly, ...upstreams.internal]
            .map((k) => [k, UPSTREAM_PUBLISHERS[k]?.name ?? k]),
        ),
        registeredFeeds: instances.length,
      },
      registryDebt: debt,
      violations,
      observation,
      provenanceLimits: {
        igSourceDocuments: c.igDocs,
        crsSourceDocuments: c.crsDocs,
        budgetJustificationDocuments: c.budgetJustDocs,
        strategicPlanDocuments: c.strategicPlanDocs,
      },
    },
    { headers: { 'Cache-Control': 'no-store' } },
  );
}

/**
 * What Mindy remembers about how the market changed. Every figure is read from an
 * append-only / point-in-time store (see src/lib/data-core/observation.ts for what is
 * deliberately excluded and why). Failures are reported as null, never as 0.
 */
async function measureObservation(sb: Sb) {
  const hc = (t: string, f?: (q: Sb) => Sb) => headCount(sb, t, f);
  const TRACKED = Object.keys(CHANGE_FIELD_LABEL);

  const [rcTotal, rcByField, rcFirst, rcLast, rcLatest, series, lbTotal, icRows, ueiRows] = await Promise.all([
    hc('recompete_changes'),
    Promise.all(TRACKED.map(async (f) => ({ field: f, label: CHANGE_FIELD_LABEL[f], count: await hc('recompete_changes', (q) => q.eq('field', f)) }))),
    edgeValue(sb, 'recompete_changes', 'observed_at', { asc: true }),
    edgeValue(sb, 'recompete_changes', 'observed_at'),
    (async () => {
      try {
        const { data, error } = await sb.from('recompete_changes')
          .select('id, contract_id, piid, naics_code, field, old_value, new_value, observed_at')
          .order('observed_at', { ascending: false }).order('id', { ascending: false }).limit(12);
        return error ? null : (data as Array<{ id: number; contract_id: string; piid: string | null; naics_code: string | null; field: string; old_value: string | null; new_value: string | null; observed_at: string }>);
      } catch { return null; }
    })(),
    // The stored daily cumulative series — exactly the rows snapshot-metrics wrote, no gap-filling.
    (async () => {
      try {
        const res = await readAllPages<{ snapshot_date: string; value: number }>(
          // truncation-ok: read through readAllPages (.range pages until a short page proves exhaustion; unexhausted → null)
          () => sb.from('daily_metric_snapshots').select('snapshot_date, value')
            .eq('metric_key', 'recompete_changes_total').order('snapshot_date', { ascending: true }),
          { maxRows: 20_000 },
        );
        return res.error || !res.exhausted ? null : res.rows.map((r) => ({ date: r.snapshot_date, total: Number(r.value) }));
      } catch { return null; }
    })(),
    hc('leaderboard_snapshots'),
    (async () => {
      try {
        const res = await readAllPages<{ domain: string; change_type: string; canonical_agency: string; new_value: string | null; changed_at: string }>(
          () => sb.from('intelligence_changes').select('domain, change_type, canonical_agency, new_value, changed_at')
            .order('changed_at', { ascending: false }),
          { maxRows: 20_000 },
        );
        return res.error || !res.exhausted ? null : res.rows;
      } catch { return null; }
    })(),
    // Customer UEI coverage: the latest 30 days of the four stored keys (a read failure → null = unknown, never 0).
    (async () => {
      try {
        // truncation-ok: a deliberate latest-window read (4 keys × ~30 days); only the newest stored day is used.
        const { data, error } = await sb.from('daily_metric_snapshots').select('snapshot_date, metric_key, value')
          .in('metric_key', Object.values(UEI_COVERAGE_KEYS)).order('snapshot_date', { ascending: false }).limit(120);
        return error ? null : (data as Array<{ snapshot_date: string; metric_key: string; value: number }>);
      } catch { return null; }
    })(),
  ]);

  // Leaderboard snapshot dates — walked newest→oldest one distinct date at a time (weekly,
  // so a handful of queries), instead of paging tens of thousands of rows to find them.
  const lbDates: string[] = [];
  try {
    let before: string | null = null;
    for (let i = 0; i < 260; i++) {
      let q = sb.from('leaderboard_snapshots').select('snapshot_date').order('snapshot_date', { ascending: false }).limit(1);
      if (before) q = q.lt('snapshot_date', before);
      const { data, error } = await q;
      if (error || !data?.length) break;
      before = String(data[0].snapshot_date);
      lbDates.push(before);
    }
  } catch { /* dates stay partial → reported below */ }

  const readSnapshot = async (date: string): Promise<RankRow[] | null> => {
    try {
      const res = await readAllPages<RankRow>(
        // truncation-ok: read through readAllPages (.range pages until a short page proves exhaustion; unexhausted → null)
        () => sb.from('leaderboard_snapshots').select('slug, recipient_uei, recipient_name, rank')
          .eq('snapshot_date', date).order('slug', { ascending: true }).order('recipient_uei', { ascending: true }),
        { maxRows: 50_000 },
      );
      return res.error || !res.exhausted ? null : res.rows;
    } catch { return null; }
  };
  // Every stored snapshot is read (tens of thousands of rows, paged with proven
  // exhaustion). Movement is only ever computed between two STORED snapshots.
  const ascDates = lbDates.slice().reverse();
  const snaps = await Promise.all(ascDates.map((d) => readSnapshot(d)));
  const allRead = snaps.every((x) => x != null);
  const latestSnap = snaps.length ? snaps[snaps.length - 1] : null;
  const prevSnap = snaps.length >= 2 ? snaps[snaps.length - 2] : null;
  const movement = latestSnap && prevSnap ? classifyLeaderboardMovement(prevSnap, latestSnap) : null;
  const weekly = allRead && snaps.length >= 2
    ? ascDates.slice(1).map((to, i) => ({ from: ascDates[i], to, counts: classifyLeaderboardMovement(snaps[i]!, snaps[i + 1]!, 0).counts }))
    : null;
  const span = allRead && snaps.length >= 2
    ? { from: ascDates[0], to: ascDates[ascDates.length - 1], ...classifyLeaderboardMovement(snaps[0]!, snaps[snaps.length - 1]!) }
    : null;

  const knownFieldSum = rcByField.every((f) => f.count != null) ? rcByField.reduce((s, f) => s + (f.count ?? 0), 0) : null;
  const tally = (rows: Array<Record<string, unknown>>, k: string) => {
    const m = new Map<string, number>();
    for (const r of rows) m.set(String(r[k]), (m.get(String(r[k])) ?? 0) + 1);
    return [...m.entries()].map(([label, count]) => ({ label, count })).sort((a, b) => b.count - a.count);
  };

  return {
    recompeteChanges: {
      total: rcTotal,
      byField: [
        ...rcByField,
        ...(rcTotal != null && knownFieldSum != null && rcTotal - knownFieldSum > 0
          ? [{ field: 'other', label: 'Other tracked field', count: rcTotal - knownFieldSum }] : []),
      ],
      firstObserved: rcFirst,
      lastObserved: rcLast,
      latest: rcLatest,
      /** Stored daily cumulative totals (daily_metric_snapshots.recompete_changes_total). */
      series,
      basis: 'recompete_changes is append-only: each row is a tracked contract field observed to move, recorded before the hourly upsert overwrote it.',
    },
    leaderboards: {
      rows: lbTotal,
      snapshotDates: lbDates.length ? lbDates.slice().reverse() : null,
      latestDate: lbDates[0] ?? null,
      previousDate: lbDates[1] ?? null,
      listsInLatest: latestSnap ? new Set(latestSnap.map((r) => r.slug)).size : null,
      entriesInLatest: latestSnap ? latestSnap.length : null,
      movement,
      /** Consecutive stored snapshots compared pairwise — movement per snapshot interval. */
      weekly,
      /** First stored snapshot vs latest, within lists present in both. */
      span,
      basis: 'Point-in-time snapshots of the public /top/[slug] contractor rankings (weekly). Movement is computed only between two stored snapshots, within lists present in both.',
    },
    intelligenceChanges: icRows ? {
      total: icRows.length,
      byType: tally(icRows, 'change_type'),
      byDomain: tally(icRows, 'domain'),
      firstChanged: icRows.length ? icRows[icRows.length - 1].changed_at : null,
      lastChanged: icRows[0]?.changed_at ?? null,
      latest: icRows.slice(0, 3).map((r) => ({ agency: r.canonical_agency, changeType: r.change_type, value: r.new_value, at: r.changed_at })),
      basis: 'Changes to GAO-backed strategic intelligence (agency_pain_points_db). A different kind of change from procurement movement — never added to it.',
    } : null,
    ueiCoverage: ueiRows ? {
      ...readUeiCoverage(ueiRows),
      basis: UEI_COVERAGE_BASIS,
    } : null,
  };
}
