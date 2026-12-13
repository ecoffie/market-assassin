/**
 * GET /api/admin/ask-mindy-review/export — the human labels as label-mine's export (LabelExportRow[],
 * src/lib/evals/label-mine.ts), for `mine-failures.mts --from-labels`. Only labels whose message is still eligible
 * and unpurged are exported (re-checked live); the rest are counted in `withheld`. No owner address, no reviewer.
 *
 * Auth: a signed-in admin's own session (Supabase Bearer or 2FA). A request carrying a password (header or URL) → 403 whatever its value; per-IP rate limited.
 * Response: the JSON array itself (save it to a file outside the repo), with counts in x-labels / x-withheld headers.
 */
import type { NextRequest } from 'next/server';
import { buildExport } from '@/lib/chat/eval/review-queue';
import { supabaseReviewDb } from '@/lib/chat/eval/review-db';
import { reviewerGate, reviewJson } from '@/lib/chat/eval/review-guard';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
export const maxDuration = 120;

export async function GET(req: NextRequest) {
  const auth = await reviewerGate(req, 'export');
  if (!auth.ok) return auth.response;
  try {
    const r = await buildExport(supabaseReviewDb(), { now: new Date() });
    if (!r.ok) return reviewJson({ success: false, message: `Export unavailable: ${r.error}` }, 500);
    return reviewJson(r.rows, 200, { 'x-labels': String(r.labels), 'x-withheld': String(r.withheld) });
  } catch (e) {
    return reviewJson({ success: false, message: `Export unavailable: ${String((e as Error)?.message || e).slice(0, 120)}` }, 500);
  }
}
