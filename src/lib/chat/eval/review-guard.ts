/**
 * The one gate in front of every /api/admin/ask-mindy-review route: a per-IP rate limit first (so an unauthenticated
 * caller is throttled before any auth work), then reviewerAuth (session or 2FA only; a password is never accepted).
 */
import { NextResponse, type NextRequest } from 'next/server';
import { checkRateLimit, getClientIP, rateLimitResponse } from '@/lib/rate-limit';
import { reviewerAuth } from './review-queue';

export const REVIEW_RATE_LIMITS = {
  queue: { limit: 30, windowSeconds: 60 },
  labels: { limit: 60, windowSeconds: 60 },
  export: { limit: 10, windowSeconds: 60 },
} as const;

export type ReviewRoute = keyof typeof REVIEW_RATE_LIMITS;
export type ReviewGate = { ok: true; actorEmail: string } | { ok: false; response: NextResponse };

export async function reviewerGate(req: NextRequest, route: ReviewRoute): Promise<ReviewGate> {
  const { limit, windowSeconds } = REVIEW_RATE_LIMITS[route];
  const rl = await checkRateLimit(`ask-mindy-review:${route}:${getClientIP(req)}`, limit, windowSeconds);
  if (!rl.allowed) return { ok: false, response: rateLimitResponse(rl) };
  const auth = await reviewerAuth(req);
  if (!auth.ok) {
    return { ok: false, response: NextResponse.json({ success: false, message: auth.message }, { status: auth.status, headers: { 'cache-control': 'private, no-store' } }) };
  }
  return { ok: true, actorEmail: auth.actorEmail };
}
