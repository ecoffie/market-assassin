/**
 * GET /api/admin/ask-mindy-review/queue[?limit=25] — unlabelled, still-eligible Ask Mindy answers for human review
 * (data-loop plan W4-1). Order: quality-sample fails, then unknowns, then a stratified sample of passes, then unscored.
 *
 * Auth: a signed-in admin's own session (Supabase Bearer or 2FA `x-mi-session`). A request carrying a password (header or URL) → 403 whatever its value; per-IP rate limited.
 * Eligibility is re-checked live on every read (src/lib/chat/eval/review-queue.ts). Owners appear only as
 * `account_<n>`. Response: { success, message, data: { items, eligible, labelled, excluded, complete } }.
 */
import { NextRequest, NextResponse } from 'next/server';
import { buildQueue } from '@/lib/chat/eval/review-queue';
import { supabaseReviewDb } from '@/lib/chat/eval/review-db';
import { reviewerGate } from '@/lib/chat/eval/review-guard';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
export const maxDuration = 120;

export async function GET(req: NextRequest) {
  const auth = await reviewerGate(req, 'queue');
  if (!auth.ok) return auth.response;
  const limit = Math.max(1, Math.min(100, Number(req.nextUrl.searchParams.get('limit')) || 25));
  try {
    const q = await buildQueue(supabaseReviewDb(), { now: new Date(), limit });
    if (!q.ok) return NextResponse.json({ success: false, message: `Queue unavailable: ${q.error}` }, { status: 500 });
    const data = { items: q.items, eligible: q.eligible, labelled: q.labelled, complete: q.complete, excluded: q.excluded };
    return NextResponse.json({ success: true, message: `${q.items.length} of ${q.eligible - q.labelled} unlabelled`, data }, { headers: { 'cache-control': 'no-store' } });
  } catch (e) {
    return NextResponse.json({ success: false, message: `Queue unavailable: ${String((e as Error)?.message || e).slice(0, 120)}` }, { status: 500 });
  }
}
