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
 */
import { NextRequest, NextResponse } from 'next/server';
import { fetchAwardDetailChecked, resolvePiidToId, type AwardDetail, type AwardLookup } from '@/lib/usaspending/award-detail';
import { buildRecordChecksBlock, fetchParentAwardContext } from '@/lib/usaspending/award-detail-context';
import {
  ANNOUNCED_NOT_PUBLISHED_LABEL,
  ANNOUNCED_SOURCE_TAG,
  defaultDodAwardsSource,
  resolveAnnouncedForContract,
} from '@/lib/dod-contracts/lookup';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
export const maxDuration = 20;

// Small in-process cache — award detail is stable; avoids re-hitting USASpending
// on repeat opens of the same award in a session.
const _cache = new Map<string, { at: number; detail: AwardDetail }>();
const TTL = 60 * 60 * 1000; // 1h

/**
 * Time limit for the main award-detail fetch. The award itself is the answer the
 * caller came for: a stalled USAspending call must never hold the response until
 * the platform's 20 s FUNCTION_INVOCATION_TIMEOUT.  Under the route's maxDuration
 * (20 s) so the route returns its own 504 with a clear message, not the platform's.
 */
const AWARD_DETAIL_TIMEOUT_MS = 15_000;

/** fetchAwardDetailChecked with an AbortController race — resolves 'timeout' when the upstream stalls. */
async function fetchAwardDetailBounded(
  id: string,
  timeoutMs: number = AWARD_DETAIL_TIMEOUT_MS,
): Promise<AwardLookup<AwardDetail> | { state: 'timeout' }> {
  const controller = new AbortController();
  const timedFetch = ((input: Parameters<typeof fetch>[0], init?: RequestInit) =>
    fetch(input, { ...init, signal: controller.signal })) as typeof fetch;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timedOut = new Promise<{ state: 'timeout' }>((resolve) => {
    timer = setTimeout(() => { controller.abort(); resolve({ state: 'timeout' }); }, timeoutMs);
  });
  try {
    return await Promise.race([fetchAwardDetailChecked(id, timedFetch), timedOut]);
  } finally {
    clearTimeout(timer);
  }
}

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
      result_state: r.result_state,
      incomplete_reason: r.incomplete_reason ?? null,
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
    const record_checks = buildRecordChecksBlock(cached.detail.recordChecks);
    const parent_award = await fetchParentAwardContext({
      id: cached.detail.parentIdvId,
      piid: cached.detail.parentIdvPiid,
      selfId: cached.detail.generatedId,
    });
    return NextResponse.json({ success: true, cached: true, detail: cached.detail, record_checks, parent_award });
  }

  const result = await fetchAwardDetailBounded(id);
  if (result.state === 'timeout') {
    return NextResponse.json({ success: false, error: 'Award detail is taking too long to retrieve from USASpending. Please try again in a moment.' }, { status: 504 });
  }
  const detail = result.state === 'found' ? result.value : null;
  if (!detail) {
    const notFound = NextResponse.json({ success: false, error: 'Award not found on USASpending' }, { status: 404 });
    return wantAnnounced ? announcedResponse(piid!, notFound) : notFound;
  }

  _cache.set(id, { at: Date.now(), detail });
  const record_checks = buildRecordChecksBlock(detail.recordChecks);
  const parent_award = await fetchParentAwardContext({
    id: detail.parentIdvId,
    piid: detail.parentIdvPiid,
    selfId: detail.generatedId,
  });
  return NextResponse.json({ success: true, detail, record_checks, parent_award });
}
