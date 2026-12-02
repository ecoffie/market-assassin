/**
 * GET /api/cron/institute-gao-sync — the scheduled Mindy Institute GAO collector.
 *
 * Runs the pipeline proven in Potato 1 (PR #1466):
 *   GAO RSS -> Institute source record -> canonical agency -> evidence retained
 *           -> optional defensible pain point -> immutable change history
 *
 * ⚠️ SCHEDULING MUST NOT WEAKEN THE INTEGRITY SEMANTICS. Five clocks stay distinct
 * on data_source_instances[institute_gao] (notes-sentinel is no longer authority):
 *
 *   last_poll              every real RSS check
 *   last_successful_check  only successful complete feed read
 *   last_verified_ingest   successful verified canonical reconciliation
 *   last_data_advance      only when held Institute / derived data actually changes
 *   last_source_advance    newest defensible GAO publication date (never Mindy time)
 *
 * Failure modes report as THEMSELVES — never as a quiet upstream.
 */
import { NextRequest, NextResponse } from 'next/server';
import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import {
  fetchGaoReports,
  ingestInstituteDocument,
  reconcileUnresolvedGaoAgencies,
} from '@/lib/institute/sources';
import { deriveAcquiredPainPoint, deriveFromInstituteSource } from '@/lib/strategic-intel/derive';
import {
  ACQUISITION_NEW_ROW_CAP,
  ACQUISITION_PAGE_CAP,
  annotateGaoRssDocument,
  capNewAcquisition,
  collectOpenRecommendations,
  fetchTextSource,
  laneFromFetch,
  OVERSIGHT_FEDERAL_REPORTS_URL,
  parseOversightFederalReports,
  toInstituteDocument,
  type AcquisitionLane,
  type OpenRecommendationWalk,
} from '@/lib/institute/acquired-pain-points';
import { resolveOversightStatedAgency } from '@/lib/institute/oig-stated-agency';
import { reportCronOutcome } from '@/lib/cron-self-report';
import { gaoLaneCounts, gaoRssLaneComplete, decideGaoRunOutcome, GaoRunIssues } from '@/lib/institute/gao-run-outcome';
import {
  GAO_SOURCE_KEY,
  measureGaoHeldPopulation,
  measureGaoResolutionRate,
  stampGaoInstance,
  sourceAdvanceWithoutHeldAlert,
  type GaoAlertCandidate,
} from '@/lib/institute/gao-instance';
import { encodeGaoClocks, classifyGaoFreshness, type GaoClocks } from '@/lib/institute/source-clocks';
import { sendOpsAlert } from '@/lib/ops-alert';
import { shouldSendAlert, fingerprint } from '@/lib/ops-alert-dedup';
import CODES from '@/data/agency-toptier-codes.json';
import { hasValidCronSecret } from '@/lib/cron/cron-request-auth';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
export const maxDuration = 300;

function sb() {
  return createClient(process.env.NEXT_PUBLIC_SUPABASE_URL!, process.env.SUPABASE_SERVICE_ROLE_KEY!);
}

async function dispatchAlerts(db: ReturnType<typeof sb>, alerts: GaoAlertCandidate[]) {
  const fired: string[] = [];
  for (const a of alerts) {
    const fp = fingerprint(a.fingerprintParts);
    const gate = await shouldSendAlert(db, `institute_gao:${a.kind}`, fp);
    if (!gate.send) continue;
    await sendOpsAlert({
      subject: a.subject,
      html: a.bodyLines.map((l) => `<p>${l}</p>`).join(''),
      dedupe: { key: `institute_gao:${a.kind}`, fingerprint: fp },
    });
    fired.push(a.kind);
  }
  return fired;
}

async function lookupHeldIgIds(
  db: SupabaseClient,
  numbers: string[],
): Promise<{ ids: Set<string>; error: string | null }> {
  if (numbers.length === 0) return { ids: new Set(), error: null };
  const { data, error } = await db.from('institute_sources')
    .select('document_number')
    .eq('source_type', 'ig_report')
    .in('document_number', numbers)
    .limit(numbers.length);
  if (error) return { ids: new Set(), error: error.message };
  return { ids: new Set((data ?? []).map((row) => row.document_number)), error: null };
}

function acquisitionSummary(lanes: AcquisitionLane[], openRecs: OpenRecommendationWalk) {
  return {
    cap: ACQUISITION_NEW_ROW_CAP,
    pageCap: ACQUISITION_PAGE_CAP,
    openRecommendations: {
      pagesFetched: openRecs.pagesFetched,
      stop: openRecs.stop,
    },
    lanes: lanes.map((lane) => ({
      name: lane.name,
      ok: lane.ok,
      httpStatus: lane.httpStatus,
      error: lane.error,
      documents: lane.documents.length,
      painPointCandidates: lane.documents.filter((doc) => doc.statesProblem).length,
    })),
  };
}

export async function GET(request: NextRequest) {
  const isVercelCron = hasValidCronSecret(request);
  const authHeader = request.headers.get('authorization');
  const hasSecret = Boolean(process.env.CRON_SECRET) && hasValidCronSecret(request);
  const { searchParams } = new URL(request.url);
  const hasPassword = Boolean(process.env.ADMIN_PASSWORD)
    && searchParams.get('password') === process.env.ADMIN_PASSWORD;
  if (!isVercelCron && !hasSecret && !hasPassword) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  }

  const mode = searchParams.get('mode') === 'preview' ? 'preview' : 'execute';
  const budgetMs = Number.parseInt(searchParams.get('budgetMs') || '240000', 10);
  const started = Date.now();
  const pollAt = new Date().toISOString();
  const db = sb();
  const names = Object.keys(CODES as Record<string, unknown>);

  // Prior instance state (for degradation + source-advance-without-held).
  const { data: priorInst, error: priorInstErr } = await db.from('data_source_instances')
    .select('last_source_advance, held_population, notes')
    .eq('source_key', GAO_SOURCE_KEY)
    .maybeSingle();
  if (priorInstErr) {
    console.error('[institute-gao-sync] prior instance read failed:', priorInstErr.message);
  }
  const priorSourceAdvance = (priorInst?.last_source_advance as string) ?? null;
  const priorResolutionRate = await measureGaoResolutionRate(db);

  // ── 1. POLL ──────────────────────────────────────────────────────────────
  let docs: Awaited<ReturnType<typeof fetchGaoReports>> = [];
  try {
    docs = await fetchGaoReports();
  } catch (e) {
    const message = e instanceof Error ? e.message : String(e);
    const held = await measureGaoHeldPopulation(db);
    let alertsFired: string[] = [];
    try {
      const stamped = await stampGaoInstance(db, {
        pollAt, pollOk: false, verifiedComplete: false, dataAdvanced: false,
        sourceAdvanceAt: null, heldPopulation: held, priorResolutionRate,
      });
      alertsFired = await dispatchAlerts(db, stamped.alerts);
    } catch (stampErr) {
      console.error('[institute-gao-sync] stamp after poll failure:', stampErr);
    }
    if (mode !== 'preview') {
      await reportCronOutcome('institute-gao-sync', 'error', `source_fetch_failed: ${message}`);
    }
    return NextResponse.json({
      success: false, pollOk: false, status: 'ingest_broken',
      reason: 'source_fetch_failed', error: message,
      documentsSeen: null, evidenceInserted: 0, intelligenceChanges: 0,
      sourceWatermark: null,
      alertsFired,
      note: 'Source fetch failed. This is NOT "0 new reports" and NOT upstream_quiet.',
    }, { status: 502 });
  }

  if (docs.length === 0) {
    const held = await measureGaoHeldPopulation(db);
    let alertsFired: string[] = [];
    try {
      const stamped = await stampGaoInstance(db, {
        pollAt, pollOk: false, verifiedComplete: false, dataAdvanced: false,
        sourceAdvanceAt: null, heldPopulation: held, priorResolutionRate,
        // pollOk=false because a real GAO feed always carries items — treat as failure.
      });
      // Override alert kind to poll_failure semantics via extra candidate.
      alertsFired = await dispatchAlerts(db, [
        ...stamped.alerts,
        {
          kind: 'poll_failure',
          fingerprintParts: [GAO_SOURCE_KEY, 'feed_parsed_zero', pollAt.slice(0, 10)],
          subject: '[GAO] Feed parsed zero documents',
          bodyLines: [
            'The feed responded but yielded no parseable documents.',
            'A real GAO feed always carries items — this is a parse/shape failure.',
          ],
        },
      ]);
    } catch (stampErr) {
      console.error('[institute-gao-sync] stamp after empty feed:', stampErr);
    }
    if (mode !== 'preview') {
      await reportCronOutcome('institute-gao-sync', 'error', 'feed_parsed_zero_documents');
    }
    return NextResponse.json({
      success: false, pollOk: true, feedMalformed: true, status: 'ingest_broken',
      reason: 'feed_parsed_zero_documents',
      documentsSeen: 0, evidenceInserted: 0, intelligenceChanges: 0,
      sourceWatermark: null, alertsFired,
      note: 'The feed responded but yielded no parseable documents. A real GAO feed always carries items, so this is a parse/shape failure — not a quiet upstream.',
    }, { status: 502 });
  }

  // Open recommendations walk newest-first and stop at the first fully held
  // page, the row cap, or the page cap. Federal reports stay on page 0.
  // A non-2xx or an empty parse is a down source, not "0 new rows".
  const openRecs = await collectOpenRecommendations({
    heldIds: (numbers) => lookupHeldIgIds(db, numbers),
  });
  const federalFetched = await fetchTextSource(OVERSIGHT_FEDERAL_REPORTS_URL);
  const federalLane = laneFromFetch('oversight_federal_reports', federalFetched, parseOversightFederalReports);
  const openLane: AcquisitionLane = {
    name: 'oversight_open_recommendations',
    ok: openRecs.stop !== 'source_down',
    httpStatus: openRecs.httpStatus,
    error: openRecs.stop === 'source_down' ? openRecs.error : null,
    documents: openRecs.documents,
  };
  const oversight = [openLane, federalLane];
  const sourceDown = oversight.filter((lane) => !lane.ok);

  // Watermark comes ONLY from documents we actually parsed — never Mindy time.
  const sourceWatermark = docs.map((d) => d.publicationDate).filter(Boolean).sort().at(-1) ?? null;

  if (mode === 'preview') {
    return NextResponse.json({
      success: sourceDown.length === 0,
      mode, pollOk: true, documentsSeen: docs.length, sourceWatermark,
      acquisition: acquisitionSummary(oversight, openRecs),
      note: sourceDown.length === 0
        ? 'preview — nothing written'
        : 'preview — a source is down, nothing written. This is not "0 new rows".',
    }, { status: sourceDown.length ? 502 : 200 });
  }

  // ── 2. INSTITUTE INGEST + 3. DERIVATION ─────────────────────────────────
  let evidenceInserted = 0, alreadyHeld = 0, resolved = 0, unresolved = 0;
  let painPointsCreated = 0, evidenceOnly = 0, blocked = 0, failed = 0;
  let processed = 0, partial = false, reconcileFailed = 0;
  // Every incomplete-run cause is recorded with its first messages — the reason
  // lands in cron_job_runs.error and the derived_pipeline_failure alert body.
  const issues = new GaoRunIssues();
  for (const lane of sourceDown) issues.add('source_down', `${lane.name}: ${lane.error ?? 'down'}`);

  for (const doc of docs) {
    if (Date.now() - started > budgetMs) {
      partial = true;
      issues.add('budget', `GAO RSS cut at ${processed}/${docs.length} after ${budgetMs}ms budget`);
      break;
    }
    processed++;
    const ing = await ingestInstituteDocument(db, annotateGaoRssDocument(doc), names);
    if (ing.error) { failed++; issues.add('ingest_failed', `${doc.documentNumber}: ${ing.error}`); continue; }
    if (ing.inserted) evidenceInserted++; else alreadyHeld++;
    if (ing.resolution.resolved) resolved++; else unresolved++;

    const der = await deriveFromInstituteSource(db, {
      instituteSourceId: ing.instituteSourceId,
      documentNumber: doc.documentNumber,
      title: doc.title,
      url: doc.url,
      resolution: ing.resolution,
    });
    if (der.outcome === 'pain_point_created') painPointsCreated++;
    else if (der.outcome === 'blocked_history_unavailable') {
      blocked++;
      issues.add('blocked', `${doc.documentNumber}: ${der.outcome}`);
    }
    else if (der.outcome.startsWith('evidence_only')) evidenceOnly++;
  }

  // ── 3b. Reconcile previously-unresolved held rows (phrase-map improvements) ─
  let reconcile = null;
  try {
    // Shares the run budget: a bounded, paged pass that never starves the IG lane
    // by rewriting unchanged rows. A budget cut is an incomplete run (partial).
    reconcile = await reconcileUnresolvedGaoAgencies(db, names, { deadlineMs: started + budgetMs });
    if (reconcile.budgetExhausted) partial = true;
    // Derive for newly resolved rows.
    for (const d of reconcile.details) {
      if (!d.canonicalAgency) continue;
      const { data: row, error: rowErr } = await db.from('institute_sources')
        .select('id,title,source_url,canonical_agency,resolution_method,resolution_confidence,toptier_code')
        .eq('source_type', 'gao_report')
        .eq('document_number', d.documentNumber)
        .maybeSingle();
      if (rowErr) {
        console.error('[institute-gao-sync] reconcile row read failed:', rowErr.message);
        reconcileFailed++;
        issues.add('reconcile_failed', `row read ${d.documentNumber}: ${rowErr.message}`);
        continue;
      }
      if (!row?.canonical_agency) continue;
      const der = await deriveFromInstituteSource(db, {
        instituteSourceId: row.id as string,
        documentNumber: d.documentNumber,
        title: row.title as string,
        url: row.source_url as string,
        resolution: {
          canonicalAgency: row.canonical_agency as string,
          toptierCode: (row.toptier_code as string) ?? null,
          subAgency: null,
          officeCode: null,
          method: (row.resolution_method as 'exact_name' | 'alias' | 'cgac_code' | 'department_of' | 'unresolved') ?? 'alias',
          confidence: (row.resolution_confidence as 'high' | 'medium' | 'unresolved') ?? 'high',
          resolved: true,
          input: row.canonical_agency as string,
          note: 'reconcile',
        },
      });
      if (der.outcome === 'pain_point_created') painPointsCreated++;
    }
  } catch (recErr) {
    // A reconcile exception is a FAILURE, not "blocked history" — counted and
    // reported as itself so blockedNoHistory keeps meaning what it says.
    console.error('[institute-gao-sync] reconcile failed:', recErr);
    reconcileFailed++;
    issues.add('reconcile_failed', recErr instanceof Error ? recErr.message : String(recErr));
  }

  // GAO lane snapshot BEFORE the IG lane touches the shared counters (see gaoRssLaneComplete).
  const gaoLaneClean = gaoRssLaneComplete({ partial, failed, blocked, reconcileFailed });
  const gaoCounts = gaoLaneCounts({ seen: docs.length, processed, inserted: evidenceInserted, held: alreadyHeld, failed });

  // ── 3c. IG open recommendations + federal reports (additive, capped) ────
  // Open-recommendation documents are already the new rows inside the cap.
  // Federal page 0 uses whatever room is left. Neither path updates or deletes.
  let igInserted = 0;
  let igHeldSkipped = openRecs.heldSkipped;
  let igDeferred = openRecs.deferredOverCap;
  const igCandidates = [...openRecs.documents];
  if (federalLane.ok && federalLane.documents.length > 0) {
    const lookup = await lookupHeldIgIds(db, federalLane.documents.map((doc) => doc.documentNumber));
    if (lookup.error) {
      failed++;
      issues.add('held_lookup_failed', lookup.error);
      console.error('[institute-gao-sync] held IG id read failed:', lookup.error);
    } else {
      const room = ACQUISITION_NEW_ROW_CAP - igCandidates.length;
      const batch = capNewAcquisition(federalLane.documents, lookup.ids, Math.max(0, room));
      igHeldSkipped += batch.heldSkipped;
      igDeferred += batch.deferredOverCap;
      igCandidates.push(...batch.selected);
    }
  }
  let igProcessed = 0;
  for (const doc of igCandidates) {
    if (Date.now() - started > budgetMs) {
      partial = true;
      issues.add('budget', `IG lane cut at ${igProcessed}/${igCandidates.length} after ${budgetMs}ms budget`);
      break;
    }
    igProcessed++;
    const resolution = resolveOversightStatedAgency(doc.agencyAsStated);
    const ing = await ingestInstituteDocument(db, toInstituteDocument(doc), names, {
      agencyResolution: resolution,
    });
    if (ing.error) { failed++; issues.add('ingest_failed', `${doc.documentNumber}: ${ing.error}`); continue; }
    if (ing.inserted) { evidenceInserted++; igInserted++; }
    else alreadyHeld++;
    if (!doc.statesProblem || !doc.problem) continue;
    const der = await deriveAcquiredPainPoint(db, {
      instituteSourceId: ing.instituteSourceId,
      documentNumber: doc.documentNumber,
      problem: doc.problem,
      url: doc.url,
      resolution,
      sourceKind: 'ig_report',
    });
    if (der.outcome === 'pain_point_created') painPointsCreated++;
    else if (der.outcome === 'blocked_history_unavailable' || der.outcome === 'blocked_legacy_gao_reinjection') {
      blocked++;
      issues.add('blocked', `${doc.documentNumber}: ${der.outcome}`);
    }
  }

  // ── 4. FIVE CLOCKS on data_source_instances ─────────────────────────────
  const heldPopulation = await measureGaoHeldPopulation(db);
  const resolutionRate = await measureGaoResolutionRate(db);
  const dataAdvanced = evidenceInserted > 0 || painPointsCreated > 0
    || (reconcile?.newlyResolved ?? 0) > 0;
  const freshness = classifyGaoFreshness({
    clocks: {
      lastPoll: pollAt,
      lastSourceAdvance: sourceWatermark,
      lastIntelligenceChange: null,
    },
    now: pollAt,
  });
  // ONE decision drives verifiedComplete, the cron outcome, `success`, `status` and
  // the HTTP status — a budget-cut (partial) run can no longer self-report success.
  const decision = decideGaoRunOutcome({
    partial, failed, blocked, reconcileFailed,
    sourceDown: sourceDown.length,
    evidenceInserted,
    freshnessStatus: freshness.status,
  });
  const { verifiedComplete } = decision;
  const reason = issues.summary();

  const extraAlerts: GaoAlertCandidate[] = [];
  const withoutHeld = sourceAdvanceWithoutHeldAlert({
    priorSourceAdvance,
    newSourceAdvance: sourceWatermark,
    evidenceInserted,
    pollAt,
  });
  if (withoutHeld) extraAlerts.push(withoutHeld);

  let alertsFired: string[] = [];
  let sourceState = 'current';
  try {
    const stamped = await stampGaoInstance(db, {
      pollAt,
      pollOk: true,
      verifiedComplete,
      dataAdvanced,
      sourceAdvanceAt: sourceWatermark,
      heldPopulation,
      resolutionRate,
      priorResolutionRate,
      incompleteReason: reason,
    }, extraAlerts);
    sourceState = stamped.sourceState;
    alertsFired = await dispatchAlerts(db, stamped.alerts);
  } catch (stampErr) {
    console.error('[institute-gao-sync] instance stamp failed:', stampErr);
  }

  // Compat: keep notes sentinel in sync so pre-cutover readers don't go dark.
  // Authority is the instance; this is a mirror only.
  try {
    const { data: newestChange } = await db.from('intelligence_changes')
      .select('changed_at').order('changed_at', { ascending: false }).limit(1).maybeSingle();
    const clocks: GaoClocks = {
      lastPoll: pollAt,
      lastSourceAdvance: sourceWatermark,
      lastIntelligenceChange: (newestChange?.changed_at as string) ?? null,
    };
    const { data: srcRow } = await db.from('data_sources')
      .select('notes').eq('key', GAO_SOURCE_KEY).maybeSingle();
    // The GAO freshness clock follows the GAO lane, not the oversight.gov lanes (gaoRssLaneComplete).
    if (gaoLaneClean) {
      const notes = encodeGaoClocks((srcRow?.notes as string) ?? null, clocks);
      await db.from('data_sources')
        .update({ last_built: pollAt.slice(0, 10), notes })
        .eq('key', GAO_SOURCE_KEY);
    }
  } catch (compatErr) {
    console.error('[institute-gao-sync] notes compat mirror failed:', compatErr);
  }

  // The note always carries the GAO lane's own counts, so a stalled GAO ingest is visible even when the run's listed
  // issues are only the oversight.gov lanes.
  // (Rollout note, #2767: adding this prefix changed the run note's normalized text once, so the dispatcher watchdog
  // re-notified the open institute-gao-sync incident a single time after deploy. Counts are normalized to '#', so it
  // does not re-notify per run.)
  await reportCronOutcome(
    'institute-gao-sync',
    decision.outcome,
    [gaoCounts, reason].filter(Boolean).join('; ') || undefined,
  );

  return NextResponse.json({
    success: decision.success,
    mode, pollOk: true, status: decision.status, partial,
    verifiedComplete,
    reason,
    documentsSeen: docs.length, documentsProcessed: processed, gaoLaneComplete: gaoLaneClean, gaoLane: gaoCounts,
    evidenceInserted, alreadyHeld, resolved, unresolved,
    painPointsCreated, evidenceOnly, blockedNoHistory: blocked, failed, reconcileFailed,
    reconcile,
    clocks: {
      last_poll: pollAt,
      last_successful_check: pollAt,
      last_verified_ingest: verifiedComplete ? pollAt : null,
      last_data_advance: dataAdvanced ? pollAt : null,
      last_source_advance: sourceWatermark,
      held_population: heldPopulation,
      upstream_population: null,
      resolution_rate: resolutionRate,
      source_state: sourceState,
    },
    freshness,
    alertsFired,
    acquisition: {
      ...acquisitionSummary(oversight, openRecs),
      igInserted,
      igHeldSkipped,
      igDeferred,
    },
    elapsedMs: Date.now() - started,
  }, { status: decision.httpStatus });
}
