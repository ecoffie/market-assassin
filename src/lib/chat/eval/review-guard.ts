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

export const TOO_MANY_REQUESTS = 'Too many requests, try again shortly.';
const NO_STORE = { 'cache-control': 'private, no-store' };

/** JSON response for every review route: never cached by the browser or a shared proxy. */
export function reviewJson(body: unknown, status = 200, headers: Record<string, string> = {}): NextResponse {
  return NextResponse.json(body, { status, headers: { ...NO_STORE, ...headers } });
}

export type ReviewRoute = keyof typeof REVIEW_RATE_LIMITS;
export type ReviewGate = { ok: true; actorEmail: string } | { ok: false; response: NextResponse };

export async function reviewerGate(req: NextRequest, route: ReviewRoute): Promise<ReviewGate> {
  const { limit, windowSeconds } = REVIEW_RATE_LIMITS[route];
  const rl = await checkRateLimit(`ask-mindy-review:${route}:${getClientIP(req)}`, limit, windowSeconds);
  if (!rl.allowed) {
    // The page reads `message`; rateLimitResponse's own body says `error`. Carry both, keep its rate-limit headers.
    const headers = Object.fromEntries(rateLimitResponse(rl).headers.entries());
    return { ok: false, response: reviewJson({ success: false, message: TOO_MANY_REQUESTS, error: TOO_MANY_REQUESTS }, 429, headers) };
  }
  const auth = await reviewerAuth(req);
  if (!auth.ok) {
    return { ok: false, response: reviewJson({ success: false, message: auth.message }, auth.status) };
  }
  return { ok: true, actorEmail: auth.actorEmail };
}
