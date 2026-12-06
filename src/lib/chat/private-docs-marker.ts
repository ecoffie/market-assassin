/**
 * "Has this conversation read the user's private pursuit documents?" Once it has, web search stays off for the rest
 * of the conversation, because the history the client sends back may carry private excerpts.
 *
 * Primary record: trace.private_docs_read on the persisted assistant row (insertExchangeMessages).
 * Fallback record: a KV key, written only when that row could not be persisted with the marker, so a failed write
 * can never turn web search back on. Every failed lookup answers TRUE (fail closed).
 */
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
