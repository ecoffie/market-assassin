/**
 * Inserts one Ask Mindy exchange (user row + assistant row) into mindy_chat_messages,
 * and coordinates mindy_chat_sessions bookkeeping so message_count never drifts on a failed insert.
 *
 * The trace column is additive (migration 20261114_ask_mindy_execution_trace). If the insert with the trace is
 * rejected, it is retried so the conversation itself is never lost to a telemetry column.
 *
 * Fail closed for private documents: trace.private_docs_read is what keeps web search off for the rest of the
 * conversation (sessionHasReadPrivateDocs). A turn that read private documents is retried with ONLY that marker as
 * its trace, and is never written without it: a marker-less row would let the next turn search the web while private
 * excerpts are still in the history. If the marker retry also fails, onPrivateDocsMarkerLost writes the fallback
 * marker (KV) that the lookup also reads (private-docs-marker.ts). If all three writes fail (triple failure),
 * privateDocsMarkerDurable is false so the route warns the user and clears client history (#3111).
 */
type InsertResult = { error: { code?: string; message: string } | null };
export interface MessagesTable {
  insert(rows: Record<string, unknown>[]): PromiseLike<InsertResult>;
}

export interface InsertExchangeResult {
  /** True when the user + assistant rows were inserted into mindy_chat_messages. */
  messagesPersisted: boolean;
  /**
   * For a private-docs turn (trace.private_docs_read === true): true when the marker is durable
   * in either mindy_chat_messages.trace or the KV fallback; false on triple failure.
   * Always true for turns that did not read private documents.
   */
  privateDocsMarkerDurable: boolean;
}

export const PRIVATE_DOCS_MARKER_UNPERSISTED_CODE = 'private_docs_marker_unpersisted';
export const PRIVATE_DOCS_MARKER_UNPERSISTED_NOTICE =
  'This conversation read your private pursuit documents, and we could not save the conversation lock. Start a new chat before asking questions that search the web.';

function isDuplicateKeyError(err: { code?: string; message?: string } | null | undefined): boolean {
  if (!err) return false;
  return err.code === '23505' || /duplicate key/i.test(String(err.message ?? ''));
}

async function writeFallbackMarker(onPrivateDocsMarkerLost?: () => Promise<unknown>): Promise<boolean> {
  if (!onPrivateDocsMarkerLost) return false;
  try {
    await onPrivateDocsMarkerLost();
    return true;
  } catch (err) {
    console.error('[chat] private-docs fallback marker write failed:', err instanceof Error ? err.message : String(err));
    return false;
  }
}

export async function insertExchangeMessages(
  table: MessagesTable,
  userRow: Record<string, unknown>,
  assistantRow: Record<string, unknown>,
  trace: Record<string, unknown> | undefined,
  /** Writes the fallback private-docs marker (KV) when the row could not be stored with its marker. */
  onPrivateDocsMarkerLost?: () => Promise<unknown>,
): Promise<InsertExchangeResult> {
  const isPrivateDocs = trace?.private_docs_read === true;
  const { error: insertErr } = await table.insert([userRow, trace ? { ...assistantRow, trace } : assistantRow]);
  if (!insertErr) return { messagesPersisted: true, privateDocsMarkerDurable: true };
  console.error('[chat] message insert rejected:', insertErr.message);
  if (!trace) return { messagesPersisted: false, privateDocsMarkerDurable: true };
  if (isPrivateDocs) {
    const { error: markerErr } = await table.insert([userRow, { ...assistantRow, trace: { private_docs_read: true } }]);
    if (!markerErr) return { messagesPersisted: true, privateDocsMarkerDurable: true };
    console.error('[chat] private-docs turn NOT persisted (marker retry rejected):', markerErr.message);
    const fallbackOk = await writeFallbackMarker(onPrivateDocsMarkerLost);
    return { messagesPersisted: false, privateDocsMarkerDurable: fallbackOk };
  }
  const { error: retryErr } = await table.insert([userRow, assistantRow]);
  if (retryErr) console.error('[chat] message insert retry rejected:', retryErr.message);
  return { messagesPersisted: !retryErr, privateDocsMarkerDurable: true };
}

export interface PersistChatExchangeDeps {
  findSession: (sessionId: string) => Promise<{ id: string; user_email?: string | null; message_count: number | null } | null>;
  createSession: (row: {
    id: string;
    user_email: string;
    title: string | null;
    message_count: number;
    created_at: string;
    updated_at: string;
  }) => Promise<InsertResult>;
  /** Exact count of persisted rows in mindy_chat_messages for this session (avoids concurrent undercount). */
  countSessionMessages?: (sessionId: string) => Promise<number | null>;
  updateSessionCount: (sessionId: string, messageCount: number, updatedAt: string) => Promise<unknown>;
  messagesTable: MessagesTable;
  onPrivateDocsMarkerLost?: () => Promise<unknown>;
}

export interface PersistChatExchangeParams {
  email: string;
  sessionId: string;
  title: string | null;
  nowIso: string;
  userRow: Record<string, unknown>;
  assistantRow: Record<string, unknown>;
  trace?: Record<string, unknown>;
}

/**
 * Persists a chat exchange without drifting mindy_chat_sessions.message_count (#3111):
 * - A new session is created with message_count: 0 (required by the FK on mindy_chat_messages.session_id).
 *   A duplicate-key conflict on create means a concurrent first turn created it; we continue to insert messages.
 * - message_count is updated ONLY after the message insert succeeds, using the exact message count when available
 *   so concurrent turns never undercount.
 * - On a failed insert, we never DELETE from mindy_chat_sessions (ON DELETE CASCADE could wipe a concurrent turn's
 *   messages); message_count stays 0 and History hides 0-message sessions.
 * - If session creation fails for a non-duplicate reason on a private-docs turn, the KV fallback marker is still written.
 */
export async function persistChatExchange(
  deps: PersistChatExchangeDeps,
  params: PersistChatExchangeParams,
): Promise<InsertExchangeResult> {
  const isPrivateDocs = params.trace?.private_docs_read === true;
  let existing: { id: string; user_email?: string | null; message_count: number | null } | null = null;
  try {
    existing = await deps.findSession(params.sessionId);
  } catch (err) {
    // Fail closed: never insert messages into a session whose ownership could not be verified.
    console.error('[chat] session query error; refusing message insert:', err instanceof Error ? err.message : String(err));
    const fallbackOk = isPrivateDocs ? await writeFallbackMarker(deps.onPrivateDocsMarkerLost) : true;
    return { messagesPersisted: false, privateDocsMarkerDurable: fallbackOk };
  }

  let duplicateCreate = false;
  if (existing && typeof existing.user_email === 'string' && existing.user_email.trim().toLowerCase() !== params.email.trim().toLowerCase()) {
    console.error('[chat] existing session owned by another account; refusing message insert');
    const fallbackOk = isPrivateDocs ? await writeFallbackMarker(deps.onPrivateDocsMarkerLost) : true;
    return { messagesPersisted: false, privateDocsMarkerDurable: fallbackOk };
  }
  if (!existing) {
    try {
      const { error: createErr } = await deps.createSession({
        id: params.sessionId,
        user_email: params.email,
        title: params.title,
        message_count: 0,
        created_at: params.nowIso,
        updated_at: params.nowIso,
      });
      if (createErr) {
        if (isDuplicateKeyError(createErr)) {
          duplicateCreate = true;
          // Re-verify ownership on a concurrent session-id collision before inserting any message.
          try {
            const raced = await deps.findSession(params.sessionId);
            const owner = typeof raced?.user_email === 'string' ? raced.user_email.trim().toLowerCase() : null;
            if (!raced || (owner !== null && owner !== params.email.trim().toLowerCase())) {
              console.error('[chat] session insert conflict owned by another account; refusing message insert');
              const fallbackOk = isPrivateDocs ? await writeFallbackMarker(deps.onPrivateDocsMarkerLost) : true;
              return { messagesPersisted: false, privateDocsMarkerDurable: fallbackOk };
            }
          } catch (recheckErr) {
            console.error('[chat] session conflict ownership recheck failed:', recheckErr instanceof Error ? recheckErr.message : String(recheckErr));
            const fallbackOk = isPrivateDocs ? await writeFallbackMarker(deps.onPrivateDocsMarkerLost) : true;
            return { messagesPersisted: false, privateDocsMarkerDurable: fallbackOk };
          }
        } else {
          console.error('[chat] session insert rejected:', createErr.message);
          const fallbackOk = isPrivateDocs ? await writeFallbackMarker(deps.onPrivateDocsMarkerLost) : true;
          return { messagesPersisted: false, privateDocsMarkerDurable: fallbackOk };
        }
      }
    } catch (err) {
      console.error('[chat] session insert threw:', err instanceof Error ? err.message : String(err));
      const fallbackOk = isPrivateDocs ? await writeFallbackMarker(deps.onPrivateDocsMarkerLost) : true;
      return { messagesPersisted: false, privateDocsMarkerDurable: fallbackOk };
    }
  }

  let result: InsertExchangeResult;
  try {
    result = await insertExchangeMessages(
      deps.messagesTable,
      params.userRow,
      params.assistantRow,
      params.trace,
      deps.onPrivateDocsMarkerLost,
    );
  } catch (err) {
    console.error('[chat] message insert threw:', err instanceof Error ? err.message : String(err));
    const fallbackOk = isPrivateDocs ? await writeFallbackMarker(deps.onPrivateDocsMarkerLost) : true;
    result = { messagesPersisted: false, privateDocsMarkerDurable: fallbackOk };
  }

  if (result.messagesPersisted) {
    const resolveCount = async (): Promise<number | null> => {
      let count: number | null = null;
      if (deps.countSessionMessages) {
        try {
          count = await deps.countSessionMessages(params.sessionId);
        } catch (err) {
          console.error('[chat] session message count query failed:', err instanceof Error ? err.message : String(err));
        }
      }
      if (count == null && !duplicateCreate) {
        if (existing === null) count = 2;
        else if (typeof existing.message_count === 'number') count = existing.message_count + 2;
      }
      return count;
    };
    let nextCount = await resolveCount();
    if (nextCount != null) {
      let lastErr: unknown = null;
      for (let attempt = 0; attempt < 3; attempt++) {
        if (attempt > 0) {
          // Re-read the exact DB count before retrying so a retry never overwrites a concurrent turn's higher count.
          const refreshed = await resolveCount();
          if (refreshed != null && refreshed > nextCount) nextCount = refreshed;
        }
        try {
          await deps.updateSessionCount(params.sessionId, nextCount, attempt === 0 ? params.nowIso : new Date().toISOString());
          lastErr = null;
          break;
        } catch (err) {
          lastErr = err;
        }
      }
      if (lastErr) {
        console.error('[chat] session count update failed after retries:', lastErr instanceof Error ? lastErr.message : String(lastErr));
      }
    }
  }

  return result;
}
