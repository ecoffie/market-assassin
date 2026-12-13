/**
 * POST /api/admin/ask-mindy-review/labels — record one human verdict on an eligible Ask Mindy answer (W4-1).
 * Body: { message_id, verdict: pass|fail|cannot_verify, failure_class?, earliest_wrong_step?, free_text_reason?, source? }
 *
 * Auth: a signed-in admin's own session (Supabase Bearer or 2FA). A request carrying a password (header or URL) → 403 whatever its value; per-IP rate limited.
 * Stored: an opaque reviewer_handle (never the email), the label validated against the active taxonomy
 * (src/lib/evals/failure-taxonomy.ts), and a ≤500-char note that is rejected when it holds an email/phone/UEI.
 * A re-label inserts a new row and marks the earlier ones `superseded_by` it.
 */
import { NextRequest, NextResponse } from 'next/server';
import { writeLabel, type LabelInput } from '@/lib/chat/eval/review-queue';
import { supabaseReviewDb } from '@/lib/chat/eval/review-db';
import { reviewerGate } from '@/lib/chat/eval/review-guard';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function POST(req: NextRequest) {
  const auth = await reviewerGate(req, 'labels');
  if (!auth.ok) return auth.response;
  const body = (await req.json().catch(() => null)) as LabelInput | null;
  if (!body || typeof body !== 'object') return NextResponse.json({ success: false, message: 'JSON body required' }, { status: 400 });
  try {
    const r = await writeLabel(supabaseReviewDb(), auth.actorEmail, body, { now: new Date() });
    if (!r.ok) return NextResponse.json({ success: false, message: r.error, ...(r.errors ? { errors: r.errors } : {}) }, { status: r.status });
    return NextResponse.json({ success: true, message: 'Label stored', data: { id: r.id } });
  } catch (e) {
    return NextResponse.json({ success: false, message: `Label not stored: ${String((e as Error)?.message || e).slice(0, 120)}` }, { status: 500 });
  }
}
