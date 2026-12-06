/**
 * Inserts one Ask Mindy exchange (user row + assistant row) into mindy_chat_messages.
 *
 * The trace column is additive (migration 20261114_ask_mindy_execution_trace). If the insert with the trace is
 * rejected, it is retried so the conversation itself is never lost to a telemetry column.
 *
 * Fail closed for private documents: trace.private_docs_read is what keeps web search off for the rest of the
 * conversation (sessionHasReadPrivateDocs). A turn that read private documents is retried with ONLY that marker as
 * its trace, and is never written without it: a marker-less row would let the next turn search the web while private
 * excerpts are still in the history. If the marker retry also fails, onPrivateDocsMarkerLost writes the fallback
 * marker (KV) that the lookup also reads (private-docs-marker.ts). (If the trace column itself is missing, the marker lookup errors and answers
 * "read", so web search stays off either way.)
 */
type InsertResult = { error: { message: string } | null };
export interface MessagesTable {
  insert(rows: Record<string, unknown>[]): PromiseLike<InsertResult>;
}

export async function insertExchangeMessages(
  table: MessagesTable,
  userRow: Record<string, unknown>,
  assistantRow: Record<string, unknown>,
  trace: Record<string, unknown> | undefined,
  /** Writes the fallback private-docs marker (KV) when the row could not be stored with its marker. */
  onPrivateDocsMarkerLost?: () => Promise<unknown>,
): Promise<void> {
  const { error: insertErr } = await table.insert([userRow, trace ? { ...assistantRow, trace } : assistantRow]);
  if (!insertErr) return;
  console.error('[chat] message insert rejected:', insertErr.message);
  if (!trace) return;
  if (trace.private_docs_read === true) {
    const { error: markerErr } = await table.insert([userRow, { ...assistantRow, trace: { private_docs_read: true } }]);
    if (!markerErr) return;
    console.error('[chat] private-docs turn NOT persisted (marker retry rejected):', markerErr.message);
    try {
      await onPrivateDocsMarkerLost?.();
    } catch (err) {
      console.error('[chat] private-docs fallback marker write failed:', err instanceof Error ? err.message : String(err));
    }
    return;
  }
  const { error: retryErr } = await table.insert([userRow, assistantRow]);
  if (retryErr) console.error('[chat] message insert retry rejected:', retryErr.message);
}
