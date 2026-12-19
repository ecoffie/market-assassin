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
 */
import { NextRequest, NextResponse } from 'next/server';
import { fetchAwardDetail, resolvePiidToId, type AwardDetail } from '@/lib/usaspending/award-detail';
import { buildRecordChecksBlock, fetchParentAwardContext } from '@/lib/usaspending/award-detail-context';
import {
  ANNOUNCED_NOT_PUBLISHED_LABEL,
  ANNOUNCED_SOURCE_TAG,
  defaultDodAwardsSource,
  resolveAnnouncedForContract,
} from '@/lib/dod-contracts/lookup';
import { announcementForAward, type AwardAnnouncement } from '@/lib/dod-contracts/award-fill';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
export const maxDuration = 20;

// Small in-process cache — award detail is stable; avoids re-hitting USASpending
// on repeat opens of the same award in a session.
// announcement: the block, null when not a Defense award, or undefined when the check could not run (retried on the
// next open instead of being cached as "no announcement").
const _cache = new Map<string, { at: number; detail: AwardDetail; announcement: AwardAnnouncement | null | undefined }>();

/** The DoD announcement beside a Defense award; null when not a Defense award. A failed check is still reported. */
async function announcementBlock(detail: AwardDetail, piid: string | null): Promise<AwardAnnouncement | null> {
  try {
    const block = await announcementForAward(defaultDodAwardsSource(), detail, piid || detail.awardId);
    return block.check === 'not_applicable' ? null : block;
  } catch (err) {
    console.error('[award-detail] DoD announcement check failed:', err);
    return null;
  }
}
const TTL = 60 * 60 * 1000; // 1h

async function announcedResponse(piid: string, notFound: NextResponse): Promise<NextResponse> {
  const r = await resolveAnnouncedForContract(defaultDodAwardsSource(), piid);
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
  let id = request.nextUrl.searchParams.get('id');
  const piid = request.nextUrl.searchParams.get('piid');
  const wantAnnounced = request.nextUrl.searchParams.get('announced') === '1' && !!piid;
  if (!id && piid) id = await resolvePiidToId(piid);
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

  const detail = await fetchAwardDetail(id);
  if (!detail) {
    const notFound = NextResponse.json({ success: false, error: 'Award not found on USASpending' }, { status: 404 });
    return wantAnnounced ? announcedResponse(piid!, notFound) : notFound;
  }

  const announcement = await announcementBlock(detail, piid);
  // An unavailable check is not cached, so the next open retries it.
  _cache.set(id, { at: Date.now(), detail, announcement: announcement?.check === 'unavailable' ? undefined : announcement });
  const record_checks = buildRecordChecksBlock(detail.recordChecks);
  const parent_award = await fetchParentAwardContext({
    id: detail.parentIdvId,
    piid: detail.parentIdvPiid,
    selfId: detail.generatedId,
  });
  return NextResponse.json({ success: true, detail, record_checks, parent_award, ...(announcement ? { announcement } : {}) });
}
