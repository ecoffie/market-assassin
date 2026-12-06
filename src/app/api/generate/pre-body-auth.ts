import type { NextRequest } from 'next/server';
import { emailActionVerificationSecrets } from '@/lib/email-action-secret';

export const SIGNED_LINK_MAX_AGE_SECONDS = 86400;
export const SIGNED_LINK_MAX_BODY_BYTES = 256 * 1024;
export const SIGNED_LINK_BODY_TIMEOUT_MS = 5_000;

/**
 * Cheap pre-body check for the signed-link auth flow (`?token=<32 hex>&ts=<epoch>`).
 * Returns false immediately (so the route can answer 401 without touching `request.body`)
 * unless viable signed-link query parameters and a verification secret exist.
 */
export function hasViableSignedLinkParams(
  request: NextRequest,
  nowSeconds = Math.floor(Date.now() / 1000),
): boolean {
  const token = request.nextUrl.searchParams.get('token');
  const ts = request.nextUrl.searchParams.get('ts');
  if (!token || !ts) return false;
  if (!/^[0-9a-f]{32}$/i.test(token)) return false;
  if (!/^\d+$/.test(ts)) return false;
  const tsNum = Number.parseInt(ts, 10);
  if (!Number.isFinite(tsNum) || nowSeconds - tsNum > SIGNED_LINK_MAX_AGE_SECONDS) return false;
  return emailActionVerificationSecrets().length > 0;
}

/**
 * Bounded body reader for the signed-link fallback path (where the claimed email is in the body).
 * Caps both total bytes and wall-clock time so a forged signed-link query with a stalled or huge
 * body stream fails closed (returns null → 401) instead of hanging or exhausting memory.
 */
export async function readBoundedBodyText(
  request: Pick<Request, 'headers' | 'body'>,
  opts: { maxBytes?: number; timeoutMs?: number } = {},
): Promise<string | null> {
  const maxBytes = opts.maxBytes ?? SIGNED_LINK_MAX_BODY_BYTES;
  const timeoutMs = opts.timeoutMs ?? SIGNED_LINK_BODY_TIMEOUT_MS;

  const contentLengthHeader = request.headers.get('content-length');
  if (contentLengthHeader !== null) {
    const declared = Number(contentLengthHeader);
    if (Number.isFinite(declared) && declared > maxBytes) return null;
  }

  if (!request.body) return '';

  const reader = request.body.getReader();
  const chunks: Uint8Array[] = [];
  let totalBytes = 0;
  let timedOut = false;
  let timer: ReturnType<typeof setTimeout> | null = null;

  const timeoutPromise = new Promise<{ done: true; value: undefined; timedOut: true }>((resolve) => {
    timer = setTimeout(() => {
      timedOut = true;
      resolve({ done: true, value: undefined, timedOut: true });
    }, timeoutMs);
  });

  try {
    while (true) {
      const next = await Promise.race([
        reader.read().then((r) => ({ ...r, timedOut: false as const })),
        timeoutPromise,
      ]);
      if (next.timedOut || timedOut) {
        await reader.cancel().catch(() => {});
        return null;
      }
      if (next.done) break;
      if (next.value) {
        totalBytes += next.value.byteLength;
        if (totalBytes > maxBytes) {
          await reader.cancel().catch(() => {});
          return null;
        }
        chunks.push(next.value);
      }
    }
    const merged = new Uint8Array(totalBytes);
    let offset = 0;
    for (const chunk of chunks) {
      merged.set(chunk, offset);
      offset += chunk.byteLength;
    }
    return new TextDecoder().decode(merged);
  } catch {
    await reader.cancel().catch(() => {});
    return null;
  } finally {
    if (timer) clearTimeout(timer);
    try { reader.releaseLock(); } catch {}
  }
}
