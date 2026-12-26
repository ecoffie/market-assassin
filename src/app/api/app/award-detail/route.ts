/**
 * /api/app/award-detail?id=<generated_internal_id> — the shared award-detail
 * endpoint (#50). Returns the full USASpending Contract Summary for one award:
 * obligated→ceiling, parent IDV, period of performance, recipient detail. Used by
 * Sport/Market Research drill-down (#51) and Proposal Assist grounding (#52).
 *
 * Announced Defense awards (opt-in, `announced=1` with a `piid`): DoD announces contracts weeks before USASpending
 * publishes them. When USASpending has nothing for the contract number, the route answers with the announced award from
 * the same shared decision the MCP get_award_detail tool uses (resolveAnnouncedForContract, rule 9):
 *   200 { success: true, detail: null, announced: { award, related, result_state, label, ... } }  — found (or partial)
 *   404 { success: false, announced_check: 'unavailable', ... }                                    — check could not run
 *   404 (as before)                                                                                 — checked, nothing announced
 * It is opt-in because older callers read `success` as "a USASpending record is in `detail`".
 *
 * A Defense award that IS on USAspending also carries `announcement` (the shared announcementForAward decision, also in
 * MCP get_award_detail as dod_announcement): the matching DoD announcement beside the record, each field with the
 * record's value first and the announcement's beside it, labelled with its source; only empty record fields are filled,
 * never an amount. Read-time display only.
 *
 * Shared contract numbers (#3465): a task-order PIID can name many awards. The route never picks one:
 *   409 { success: false, ambiguous: true, capped, candidates, candidates_total, piid_matches }  — several awards; choose
 *   409 { success: false, ambiguous: false, capped: true, candidates, ... }                      — search capped, 0-1 left
 *   503 { success: false, unavailable: true }                                                    — USAspending failed
 * Optional narrowing params (same as the MCP tool): parent_piid, agency, recipient, recipient_uei. The announced-award
 * fallback runs only on a confirmed miss, never on an ambiguous or capped number.
 */
import { NextRequest, NextResponse } from 'next/server';
import { resolvePiidToIdChecked, type AwardDetail } from '@/lib/usaspending/award-detail';
import { fetchAwardDetailOrWarehouse, INTERACTIVE_PIID_SEARCH_BUDGET_MS, RETRY_REFUSAL_WITHIN_MS } from '@/lib/usaspending/award-warehouse';
import { buildRecordChecksBlock, fetchParentAwardContext } from '@/lib/usaspending/award-detail-context';
import { ANNOUNCED_NOT_PUBLISHED_LABEL, ANNOUNCED_SOURCE_TAG, defaultDodAwardsSource } from '@/lib/dod-contracts/lookup';
import type { AwardAnnouncement } from '@/lib/dod-contracts/award-fill';
import { timedAnnouncementForAward, timedResolveAnnounced, type DodSourceFor } from '@/lib/dod-contracts/timed-check';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
export const maxDuration = 35;
// Worst case: PIID search budget (12s) + detail (8s) + DoD check (2.5s) + parent lookup (4s) = 26.5s (30.5s with a retried refusal), inside maxDuration,
// so a slow upstream answers "unavailable" from this route instead of a platform FUNCTION_INVOCATION_TIMEOUT. The DoD
// check's box (DOD_CHECK_TIMEOUT_MS) and its cancellation are shared with MCP get_award_detail (timed-check.ts, rule 9).
const dodSource: DodSourceFor = (signal) => defaultDodAwardsSource({ signal });

// Small in-process cache — award detail is stable; avoids re-hitting USASpending
// on repeat opens of the same award in a session.
// announcement: the block, null when not a Defense award, or undefined when the check could not run (retried on the
// next open instead of being cached as "no announcement").
const _cache = new Map<string, { at: number; detail: AwardDetail; announcement: AwardAnnouncement | null | undefined }>();

/** The DoD announcement beside a Defense award; null when not a Defense award. A failed check is still reported. */
async function announcementBlock(detail: AwardDetail, piid: string | null): Promise<AwardAnnouncement | null> {
  // Time-boxed like the USAspending calls: a slow check reads as unavailable (never cached), never a platform 504.
  // Unknown is not "not applicable": null is cached for an hour as no announcement, so a failed check on a Defense
  // award (or one we cannot classify) is reported, never cached, and retried on the next open.
  const block = await timedAnnouncementForAward(dodSource, detail, piid || detail.awardId);
  return block.check === 'not_applicable' ? null : block;
}
const TTL = 60 * 60 * 1000; // 1h

async function announcedResponse(piid: string, notFound: NextResponse): Promise<NextResponse> {
  const r = await timedResolveAnnounced(dodSource, piid);
  if (r.check === 'unavailable') {
    console.error('[award-detail] announced awards unavailable:', r.unavailable_reason);
    return NextResponse.json({
      success: false,
      announced_check: 'unavailable',
      error: 'This award is not on USASpending, and announced Defense awards could not be checked right now.',
    }, { status: 404 });
  }
  if (!r.result_state) return notFound;
  return NextResponse.json({
    success: true,
    detail: null,
    announced: {
      award: r.announced,
      related: r.related,
      shared: r.shared ?? [],
      result_state: r.result_state,
      incomplete_reason: r.incomplete_reason ?? null,
      ...(r.unmatched_corrections?.length ? { unmatched_corrections: r.unmatched_corrections } : {}),
      label: ANNOUNCED_NOT_PUBLISHED_LABEL,
      source: ANNOUNCED_SOURCE_TAG,
    },
  });
}

export async function GET(request: NextRequest) {
  // Accept EITHER a generated_internal_id (`id`) OR a raw display PIID (`piid`).
  // Surfaces that only carry the PIID (Expiring Contracts) pass piid; we resolve
  // it to the generated id first (#53).
  const q = request.nextUrl.searchParams;
  let id = q.get('id');
  const piid = q.get('piid');
  const wantAnnounced = q.get('announced') === '1' && !!piid;
  if (!id && piid) {
    const search = () => resolvePiidToIdChecked(piid, fetch, {
      parentPiid: q.get('parent_piid'), agency: q.get('agency'), recipient: q.get('recipient'), recipientUei: q.get('recipient_uei'),
    }, { budgetMs: INTERACTIVE_PIID_SEARCH_BUDGET_MS });
    const startedAt = Date.now();
    let r = await search();
    // One more try after a quick refusal (a 403 or 5xx), as MCP get_award_detail does. Never after a long wait.
    if (r.state === 'unavailable' && !r.timedOut && Date.now() - startedAt < RETRY_REFUSAL_WITHIN_MS) r = await search();
    if (r.state === 'ambiguous' || r.state === 'capped') {
      return NextResponse.json({
        success: false,
        ambiguous: r.state === 'ambiguous',
        capped: r.state === 'capped' || (r.state === 'ambiguous' && r.capped),
        piid_matches: r.matched,
        candidates_total: r.candidates.length,
        // Every candidate, never a first page (Codex on #3471): the app chooser has no pagination, so a truncated list
        // would hide the award the user means. The search itself bounds this (PIID_SEARCH_PAGE_SIZE x MAX_PAGES per group).
        candidates: r.candidates,
        error: r.state === 'ambiguous'
          ? `Contract number ${piid} names ${r.candidates.length} different awards. Choose one.`
          : `Contract number ${piid} matched more awards than the search returns; narrow it with the parent vehicle.`,
      }, { status: 409 });
    }
    if (r.state === 'unavailable') {
      console.error('[award-detail] USASpending unavailable:', r.reason);
      return NextResponse.json({ success: false, unavailable: true, error: 'USASpending could not be reached. Try again.' }, { status: 503 });
    }
    if (r.state === 'not_found' && r.matched > 0) {
      // Filters removed every award of a contract number USAspending HAS (Reviewer A on #3471): say so, and never fall
      // back to announced awards, which could only attach an unrelated record.
      return NextResponse.json({
        success: false,
        narrowing_excluded_all: true,
        piid_matches: r.matched,
        error: `Contract number ${piid} matched ${r.matched} award${r.matched === 1 ? '' : 's'}, but none fit the filters given.`,
      }, { status: 409 });
    }
    id = r.state === 'found' ? r.value : null;
  }
  if (!id) {
    const notFound = NextResponse.json({ success: false, error: piid ? 'Could not resolve this award on USASpending' : 'id or piid is required' }, { status: piid ? 404 : 400 });
    return wantAnnounced ? announcedResponse(piid!, notFound) : notFound;
  }

  const cached = _cache.get(id);
  if (cached && Date.now() - cached.at < TTL) {
    if (cached.announcement === undefined) {
      // The last check could not run: retry it now (Codex P2 on #3364), and report "unavailable" again if it still fails.
      const retried = await announcementBlock(cached.detail, piid);
      cached.announcement = retried?.check === 'unavailable' ? undefined : retried;
      if (retried?.check === 'unavailable') {
        const record_checks = buildRecordChecksBlock(cached.detail.recordChecks);
        const parent_award = await fetchParentAwardContext({ id: cached.detail.parentIdvId, piid: cached.detail.parentIdvPiid, selfId: cached.detail.generatedId });
        return NextResponse.json({ success: true, cached: true, detail: cached.detail, record_checks, parent_award, announcement: retried });
      }
    }
    const record_checks = buildRecordChecksBlock(cached.detail.recordChecks);
    const parent_award = await fetchParentAwardContext({
      id: cached.detail.parentIdvId,
      piid: cached.detail.parentIdvPiid,
      selfId: cached.detail.generatedId,
    });
    return NextResponse.json({ success: true, cached: true, detail: cached.detail, record_checks, parent_award, ...(cached.announcement ? { announcement: cached.announcement } : {}) });
  }

  // Live first, then Mindy's weekly warehouse (labelled in detail.dataSource). When neither answers, an upstream 5xx is UNAVAILABLE (503, retry), never "not found" plus an announced
  // fallback (Reviewer B P3 on #3471).
  const checked = await fetchAwardDetailOrWarehouse(id);
  if (checked.state === 'unavailable') {
    console.error('[award-detail] USASpending unavailable:', checked.reason);
    return NextResponse.json({ success: false, unavailable: true, error: 'USASpending could not be reached. Try again.' }, { status: 503 });
  }
  if (checked.state === 'not_found') {
    const notFound = NextResponse.json({ success: false, error: 'Award not found on USASpending' }, { status: 404 });
    return wantAnnounced ? announcedResponse(piid!, notFound) : notFound;
  }
  const detail = checked.value;

  const announcement = await announcementBlock(detail, piid);
  // An unavailable check is not cached, so the next open retries it. Nor is a warehouse answer: the next open asks live.
  if (detail.dataSource !== 'mindy_warehouse') _cache.set(id, { at: Date.now(), detail, announcement: announcement?.check === 'unavailable' ? undefined : announcement });
  const record_checks = buildRecordChecksBlock(detail.recordChecks);
  const parent_award = await fetchParentAwardContext({
    id: detail.parentIdvId,
    piid: detail.parentIdvPiid,
    selfId: detail.generatedId,
  });
  return NextResponse.json({ success: true, detail, record_checks, parent_award, ...(announcement ? { announcement } : {}) });
}
