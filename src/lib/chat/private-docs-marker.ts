/**
 * "Has this conversation read the user's private pursuit documents?" Once it has, web search stays off for the rest
 * of the conversation, because the history the client sends back may carry private excerpts.
 *
 * Primary record: trace.private_docs_read on the persisted assistant row (insertExchangeMessages).
 * Fallback record: a KV key, written only when that row could not be persisted with the marker, so a failed write
 * can never turn web search back on. Every failed lookup answers TRUE (fail closed).
 */
import type { InsertExchangeResult } from './insert-exchange-messages';

/**
 * No expiry: the key is written only when the marked row could not be stored (rare), and a conversation resumed
 * months later from client history must still keep web search off. Session ids are UUIDs, which Postgres compares
 * case-insensitively, so the key is lower-cased to address the same conversation however the id is spelled.
 */
export const privateDocsKvKey = (sessionId: string) => `chat:private-docs-read:${sessionId.toLowerCase()}`;

export async function hasPrivateDocsMarker(
  sessionId: string,
  deps: { dbHasMarker: (sessionId: string) => Promise<boolean>; kvGet: (key: string) => Promise<unknown> },
): Promise<boolean> {
  try {
    if (await deps.dbHasMarker(sessionId)) return true;
  } catch {
    return true;
  }
  try {
    return (await deps.kvGet(privateDocsKvKey(sessionId))) != null;
  } catch {
    return true;
  }
}

const DEFAULT_MARKER_WAIT_MS = 3000;

async function raceWithTimeout<T>(promise: Promise<T>, timeoutMs: number): Promise<{ timedOut: true } | { timedOut: false; value: T }> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      promise.then((value) => ({ timedOut: false as const, value })),
      new Promise<{ timedOut: true }>((resolve) => {
        timer = setTimeout(() => resolve({ timedOut: true }), timeoutMs);
      }),
    ]);
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
}

async function boundedKvWrite(writeFallbackMarker: () => Promise<unknown>, timeoutMs: number): Promise<boolean> {
  try {
    const raced = await raceWithTimeout(
      Promise.resolve().then(() => writeFallbackMarker()),
      timeoutMs,
    );
    return !raced.timedOut;
  } catch (err) {
    console.error('[chat] watchdog private-docs fallback marker write failed:', err instanceof Error ? err.message : String(err));
    return false;
  }
}

/**
 * Bounded guard run by the stream watchdog (and stream error handler) before sending `done` (#3111).
 * Ensures a fast follow-up turn cannot race ahead of the private_docs_read marker:
 * - If an exchange persist is already in flight, awaits it up to timeoutMs; if it hangs, writes the KV fallback.
 * - If the watchdog fired mid-stream before persist started, writes the KV fallback directly before `done`.
 * Never throws; returns `{ durable: false }` only if every durable write failed or timed out.
 */
export async function awaitPrivateDocsMarkerBeforeDone(opts: {
  privateDocsRead: boolean;
  pendingPersist: Promise<InsertExchangeResult> | null;
  writeFallbackMarker: () => Promise<unknown>;
  timeoutMs?: number;
}): Promise<{ durable: boolean }> {
  if (!opts.privateDocsRead) return { durable: true };
  const timeoutMs = opts.timeoutMs ?? DEFAULT_MARKER_WAIT_MS;
  if (opts.pendingPersist) {
    try {
      const raced = await raceWithTimeout(opts.pendingPersist, timeoutMs);
      if (!raced.timedOut) {
        return { durable: raced.value.privateDocsMarkerDurable };
      }
    } catch (err) {
      console.error('[chat] watchdog pending persist failed:', err instanceof Error ? err.message : String(err));
    }
    const fallbackOk = await boundedKvWrite(opts.writeFallbackMarker, Math.min(1500, timeoutMs));
    return { durable: fallbackOk };
  }
  const fallbackOk = await boundedKvWrite(opts.writeFallbackMarker, timeoutMs);
  return { durable: fallbackOk };
}
