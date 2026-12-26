/**
 * /api/app/award-detail?id=<generated_internal_id> | ?piid=<contract number> — one award for the app's award panel.
 *
 * Postgres only. The award is the stored row (src/lib/awards/award-row.ts), the same read MCP get_award_detail uses
 * (rule 9). A row is a normal answer dated by `as_of`; a field it does not hold stays blank. Nothing here calls
 * USAspending or BigQuery: a stale or missing row is fixed in the ingest.
 *
 *   200 { success: true, detail, as_of, copy_note, record_checks, parent_award, announcement? }
 *   200 { success: true, detail: null, announced: { award, related, result_state, label, ... } } — not in the copy, but a
 *        DoD announcement names it (opt-in, `announced=1` with a `piid`; the shared resolveAnnouncedForContract decision)
 *   404 { success: false, not_in_copy: true, as_of, error }     — "Not in the copy as of <date>"; the key is saved for the
 *        next ingest. Plus announced_check: 'unavailable' when the announcement check could not run.
 *   409 { success: false, ambiguous: true, candidates, candidates_total, piid_matches } — several awards; choose (#3465)
 *   409 { success: false, narrowing_excluded_all: true, piid_matches }                  — none fit the filters given
 *   503 { success: false, unavailable: true }                                           — the table could not be read
 * Optional narrowing params (same as the MCP tool): parent_piid, agency, recipient, recipient_uei.
 */
import { NextRequest, NextResponse } from 'next/server';
import { AWARD_COPY_SCOPE, notInAwardCopy, readAward } from '@/lib/awards/award-row';
import { buildRecordChecksBlock, fetchParentAwardContext } from '@/lib/usaspending/award-detail-context';
import { ANNOUNCED_NOT_IN_COPY_LABEL, ANNOUNCED_SOURCE_TAG, defaultDodAwardsSource } from '@/lib/dod-contracts/lookup';
import { timedAnnouncementForAward, timedResolveAnnounced, type DodSourceFor } from '@/lib/dod-contracts/timed-check';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
export const maxDuration = 20;
const dodSource: DodSourceFor = (signal) => defaultDodAwardsSource({ signal });

/** The award is not in the copy: a DoD announcement may still name it. */
async function announcedResponse(piid: string, miss: Record<string, unknown>): Promise<NextResponse> {
  const r = await timedResolveAnnounced(dodSource, piid);
  if (r.check === 'unavailable') {
    console.error('[award-detail] announced awards unavailable:', r.unavailable_reason);
    return NextResponse.json({
      ...miss, announced_check: 'unavailable', error: `${miss.error} Announced Defense awards could not be checked right now.`,
    }, { status: 404 });
  }
  if (!r.result_state) return NextResponse.json(miss, { status: 404 });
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
      label: ANNOUNCED_NOT_IN_COPY_LABEL,
      source: ANNOUNCED_SOURCE_TAG,
    },
  });
}

export async function GET(request: NextRequest) {
  const q = request.nextUrl.searchParams;
  const id = q.get('id');
  const piid = q.get('piid');
  if (!id && !piid) return NextResponse.json({ success: false, error: 'id or piid is required' }, { status: 400 });

  const r = await readAward({
    id, piid, parentPiid: q.get('parent_piid'), agency: q.get('agency'), recipient: q.get('recipient'), recipientUei: q.get('recipient_uei'),
  }, 'app');

  switch (r.state) {
    case 'unavailable':
      console.error('[award-detail] award row unreadable:', r.reason);
      return NextResponse.json({ success: false, unavailable: true, error: 'This award could not be read right now. Try again.' }, { status: 503 });
    case 'ambiguous':
      return NextResponse.json({
        success: false,
        ambiguous: true,
        capped: false,
        piid_matches: r.matched,
        candidates_total: r.candidates.length,
        // Every candidate, never a first page (Codex on #3471): the app chooser has no pagination.
        candidates: r.candidates,
        as_of: r.asOf,
        error: `Contract number ${piid} names ${r.candidates.length} different awards. Choose one.`,
      }, { status: 409 });
    case 'excluded':
      // Filters removed every award the copy holds for this number (Reviewer A on #3471): say so, and never fall back to
      // announced awards, which could only attach an unrelated record.
      return NextResponse.json({
        success: false,
        narrowing_excluded_all: true,
        piid_matches: r.matched,
        error: `Contract number ${piid} matched ${r.matched} award${r.matched === 1 ? '' : 's'}, but none fit the filters given.`,
      }, { status: 409 });
    case 'not_in_copy': {
      const miss = { success: false, not_in_copy: true, as_of: r.asOf, error: `${notInAwardCopy(r.asOf)} ${AWARD_COPY_SCOPE}` };
      return piid && q.get('announced') === '1' ? announcedResponse(piid, miss) : NextResponse.json(miss, { status: 404 });
    }
  }

  const detail = r.award;
  const [announcement, parent_award] = await Promise.all([
    timedAnnouncementForAward(dodSource, detail, piid || detail.awardId),
    fetchParentAwardContext({ id: detail.parentIdvId, piid: detail.parentIdvPiid, selfId: detail.generatedId }, { surface: 'app' }),
  ]);
  return NextResponse.json({
    success: true,
    detail,
    as_of: r.asOf,
    copy_note: r.note,
    record_checks: buildRecordChecksBlock(detail.recordChecks),
    parent_award,
    ...(announcement.check === 'not_applicable' ? {} : { announcement }),
  });
}
