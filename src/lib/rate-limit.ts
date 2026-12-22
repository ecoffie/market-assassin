import { kv } from '@vercel/kv';
import { NextResponse } from 'next/server';
import { isKvQuotaError, signalKvFailure } from '@/lib/kv-ops-signal';

export interface RateLimitResult {
  allowed: boolean;
  remaining: number;
  limit: number;
  resetAt: number; // Unix timestamp in seconds; 0 = unknown (rateLimitResponse then omits the reset headers)
  /** True only when KV could not be reached and this result is the allow-by-default fallback. */
  unavailable?: true;
}

// ============================================
// Per-instance fallback limiter (KV failure only)
// ============================================
// When KV errors (outage / Upstash quota), rate limiting used to disappear
// entirely (`allowed: true`). Now each instance keeps its own fixed window with
// the SAME limit/window per key. Weaker than global limiting (N instances ⇒ up to
// N× the limit) but never "unlimited". Bounded: oldest key evicted past the cap.
const LOCAL_WINDOW_MAX_KEYS = 5000;
const localWindows = new Map<string, { count: number; resetAtMs: number }>();

function checkLocalRateLimit(kvKey: string, limit: number, windowSeconds: number): RateLimitResult {
  const now = Date.now();
  let entry = localWindows.get(kvKey);
  if (!entry || now >= entry.resetAtMs) {
    entry = { count: 0, resetAtMs: now + windowSeconds * 1000 };
  }
  entry.count += 1;
  // refresh LRU position
  localWindows.delete(kvKey);
  localWindows.set(kvKey, entry);
  if (localWindows.size > LOCAL_WINDOW_MAX_KEYS) {
    const oldest = localWindows.keys().next().value;
    if (oldest !== undefined) localWindows.delete(oldest);
  }
  return {
    allowed: entry.count <= limit,
    remaining: Math.max(0, limit - entry.count),
    limit,
    resetAt: Math.floor(entry.resetAtMs / 1000),
  };
}

/**
 * Fixed-window rate limiter using Vercel KV.
 * Uses atomic INCR + EXPIRE for race-safe counting.
 */
export async function checkRateLimit(
  key: string,
  limit: number,
  windowSeconds: number
): Promise<RateLimitResult> {
  const kvKey = `rl:${key}`;
  try {
    const count = await kv.incr(kvKey);

    // Set TTL on first hit only
    if (count === 1) {
      await kv.expire(kvKey, windowSeconds);
    }

    const ttl = await kv.ttl(kvKey);
    const resetAt = Math.floor(Date.now() / 1000) + (ttl > 0 ? ttl : windowSeconds);

    return {
      allowed: count <= limit,
      remaining: Math.max(0, limit - count),
      limit,
      resetAt,
    };
  } catch (error) {
    console.warn(`[RateLimit] KV unavailable for ${kvKey}; using per-instance fallback limiter`, error);
    signalKvFailure(
      isKvQuotaError(error) ? 'quota_exceeded' : 'kv_error',
      `rate-limit KV call failed: ${error instanceof Error ? error.message : String(error)}`,
    );
    // `unavailable` tells callers the SHARED limiter could not be reached (the result came from the
    // per-instance fallback), so a fail-closed caller (Vault uploads, VAULT_UPLOAD_LIMIT_FAIL_CLOSED) can refuse.
    return { ...checkLocalRateLimit(kvKey, limit, windowSeconds), unavailable: true };
  }
}

/** 50 report generations per day per email */
export function checkReportRateLimit(email: string): Promise<RateLimitResult> {
  return checkRateLimit(`report:${email.toLowerCase()}`, 50, 86400);
}

/** 10 content generations per day per email (max 300 posts at 30/request) */
export function checkContentRateLimit(email: string): Promise<RateLimitResult> {
  return checkRateLimit(`content:${email.toLowerCase()}`, 10, 86400);
}

/** 30 requests per hour per IP (authenticated fallback) */
export function checkIPRateLimit(ip: string): Promise<RateLimitResult> {
  return checkRateLimit(`ip:${ip}`, 30, 3600);
}

/** 5 requests per hour per IP (unauthenticated users - stricter) */
export function checkUnauthenticatedIPRateLimit(ip: string): Promise<RateLimitResult> {
  return checkRateLimit(`ip:unauth:${ip}`, 5, 3600);
}

/** Get current usage count without incrementing (for usage endpoint). null = the read failed (unknown, never 0). */
export async function getUsageCount(key: string): Promise<number | null> {
  const kvKey = `rl:${key}`;
  try {
    const count = await kv.get<number>(kvKey);
    return count ?? 0;
  } catch (error) {
    console.warn(`[RateLimit] Could not read usage count for ${kvKey}`, error);
    return null;
  }
}

const CONTENT_LIMIT = 10;
const CONTENT_WINDOW_SECONDS = 86400;
const contentKey = (email: string) => `content:${email.toLowerCase()}`;

export interface ContentReservation extends RateLimitResult {
  /** Where the slot was taken: the shared KV counter, or the per-instance fallback (KV failed). null = refused. */
  via: 'kv' | 'local' | null;
}

/**
 * RESERVES one content generation BEFORE the model runs, atomically (Reviewer A on #3054): parallel requests from one
 * account can never all pass, because each takes a slot with INCR and a request past the cap gives its slot back and is
 * refused. A KV failure falls back to the per-instance limiter (as before). Refund the slot with
 * refundContentGeneration when the generation fails or returns no posts, so only successful generations count and the
 * counter never reads above the cap.
 */
export async function reserveContentGeneration(email: string): Promise<ContentReservation> {
  const kvKey = `rl:${contentKey(email)}`;
  try {
    const n = await kv.incr(kvKey);
    if (n === 1) await kv.expire(kvKey, CONTENT_WINDOW_SECONDS);
    const ttl = await kv.ttl(kvKey).catch(() => -1);
    // 0 = the window end is unknown (TTL unreadable): rateLimitResponse then sends no reset time rather than a guess.
    const resetAt = ttl > 0 ? Math.floor(Date.now() / 1000) + ttl : n === 1 ? Math.floor(Date.now() / 1000) + CONTENT_WINDOW_SECONDS : 0;
    if (n > CONTENT_LIMIT) {
      await kv.decr(kvKey).catch(() => undefined);
      return { allowed: false, remaining: 0, limit: CONTENT_LIMIT, resetAt, via: null };
    }
    return { allowed: true, remaining: Math.max(0, CONTENT_LIMIT - n), limit: CONTENT_LIMIT, resetAt, via: 'kv' };
  } catch (error) {
    console.warn(`[RateLimit] KV unavailable for ${kvKey}; using per-instance fallback limiter`, error);
    const local = checkLocalRateLimit(kvKey, CONTENT_LIMIT, CONTENT_WINDOW_SECONDS);
    return { ...local, via: local.allowed ? 'local' : null };
  }
}

/** Gives back a reserved slot (failed or empty generation). Never throws; never takes the counter below 0. */
export async function refundContentGeneration(email: string, reservation: Pick<ContentReservation, 'via'>): Promise<void> {
  const kvKey = `rl:${contentKey(email)}`;
  if (reservation.via === 'local') {
    const entry = localWindows.get(kvKey);
    if (entry && entry.count > 0) entry.count -= 1;
    return;
  }
  if (reservation.via !== 'kv') return;
  try {
    const n = await kv.decr(kvKey);
    if (n < 0) await kv.set(kvKey, 0, { keepTtl: true });
  } catch (error) {
    console.warn(`[RateLimit] Could not refund content generation for ${kvKey}`, error);
  }
}

/** Get report usage for a user */
export async function getReportUsage(email: string): Promise<{ used: number; limit: number; remaining: number; resetAt: number }> {
  const key = `rl:report:${email.toLowerCase()}`;
  const limit = 50;
  let count = 0;
  let resetAt = Math.floor(Date.now() / 1000) + 86400;

  try {
    count = await kv.get<number>(key) ?? 0;
    const ttl = await kv.ttl(key);
    resetAt = ttl > 0 ? Math.floor(Date.now() / 1000) + ttl : resetAt;
  } catch (error) {
    console.warn(`[RateLimit] Could not read report usage for ${key}`, error);
  }

  return {
    used: count,
    limit,
    remaining: Math.max(0, limit - count),
    resetAt,
  };
}

/**
 * Get content generation usage for a user. A failed read is UNKNOWN (used/remaining null, shown as "—"), never 0
 * (Codex on #3054). `used` is clamped to the cap, so the display never reads "11/10".
 *
 * The quota is a 24-hour window that starts at the first generation (the KV key's TTL), not a calendar day. `resetAt`
 * is when that window ends, or null when it is unknown (the TTL could not be read) or no window is running (#3082):
 * never a guessed "24 hours from now".
 */
export async function getContentUsage(email: string): Promise<{ used: number | null; limit: number; remaining: number | null; resetAt: number | null }> {
  const key = `rl:${contentKey(email)}`;
  const limit = CONTENT_LIMIT;
  let count: number;
  let ttl: number | null;
  // #3119: read the count and its TTL in ONE pipeline, so both come from the same window. Read separately, a window
  // that expired between the two reads (and a new one another tab started) showed "none left" with the NEW window's
  // reset time. If the pipeline itself fails, fall back to two reads so a TTL failure still leaves the count known.
  try {
    const [c, t] = await kv.pipeline().get<number>(key).ttl(key).exec<[number | null, number]>();
    count = c ?? 0;
    ttl = typeof t === 'number' ? t : null;
  } catch {
    try {
      count = (await kv.get<number>(key)) ?? 0;
    } catch (error) {
      console.warn(`[RateLimit] Could not read content usage for ${key}`, error);
      return { used: null, limit, remaining: null, resetAt: null };
    }
    ttl = await kv.ttl(key).catch((error: unknown) => {
      console.warn(`[RateLimit] Could not read content window for ${key}`, error);
      return null;
    });
  }
  const resetAt = typeof ttl === 'number' && ttl > 0 ? Math.floor(Date.now() / 1000) + ttl : null;
  return { used: Math.min(count, limit), limit, remaining: Math.max(0, limit - count), resetAt };
}

/** 30 requests per minute per IP (admin endpoints are password-protected) */
export function checkAdminRateLimit(ip: string): Promise<RateLimitResult> {
  return checkRateLimit(`admin:${ip}`, 30, 60);
}

/** Extract client IP from request headers */
export function getClientIP(request: Request): string {
  const forwarded = request.headers.get('x-forwarded-for');
  if (forwarded) {
    return forwarded.split(',')[0].trim();
  }
  return '127.0.0.1';
}

/** Build a 429 response with standard rate-limit headers */
export function rateLimitResponse(result: RateLimitResult): NextResponse {
  const headers: Record<string, string> = {
    'X-RateLimit-Limit': String(result.limit),
    'X-RateLimit-Remaining': String(result.remaining),
  };
  // A known reset time only: an unknown one (resetAt 0) is left out, never guessed (#3082).
  if (result.resetAt > 0) {
    headers['X-RateLimit-Reset'] = String(result.resetAt);
    headers['Retry-After'] = String(Math.max(1, result.resetAt - Math.floor(Date.now() / 1000)));
  }
  return NextResponse.json({ error: 'Too many requests. Please try again later.' }, { status: 429, headers });
}
