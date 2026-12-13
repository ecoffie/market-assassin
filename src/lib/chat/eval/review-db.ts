/**
 * Supabase implementation of ReviewDb (service role, server only) for /api/admin/ask-mindy-review/**.
 * Reads mindy_chat_messages / mindy_chat_sessions the same way the quality-sample cron does; writes only
 * ask_mindy_answer_labels (migration 20261213_ask_mindy_eval_loop_tables.sql).
 */
import { getWriteClient } from '@/lib/supabase/server-clients';
import type { MessageRow, QueryResult, SessionRow } from './quality-sample';
import type { LabelRow, QualityResultRow, ReviewDb } from './review-queue';

type Q<T> = PromiseLike<QueryResult<T>>;
type Err = { message: string };
const MSG_COLS = 'id, session_id, role, content, created_at, trace';
const LABEL_COLS = 'id, message_id, labelled_at, verdict, taxonomy_version, failure_class, earliest_wrong_step, source, superseded_by';

/** Ids per `.in(...)` request: 100 uuids is ~4 KB of URL, well under the PostgREST / gateway GET limit. */
export const IN_CHUNK = 100;
/** PostgREST's max rows per response. A page this long may have more behind it. */
export const PAGE = 1000;
/** Pages read for one query before giving up loudly (100,000 rows): a runaway is an error, never a quiet cut. */
export const MAX_PAGES = 100;

export function chunk<T>(xs: readonly T[], n: number = IN_CHUNK): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < xs.length; i += n) out.push(xs.slice(i, i + n));
  return out;
}

const readFailed = (e: unknown): Err => ({ message: (e instanceof Error ? e.message : typeof e === 'string' ? e : (e as Err | null)?.message)?.trim() || 'read failed (no reason given)' });

/** Await a single (unpaged) statement; a thrown error or an empty error message becomes a readable one. */
async function guarded<R extends { error: Err | null }>(q: () => PromiseLike<R>): Promise<R | { data: null; error: Err }> {
  try {
    const r = await q();
    return r.error ? { ...r, error: readFailed(r.error) } : r;
  } catch (e) { return { data: null, error: readFailed(e) }; }
}

/** Every row of an ordered query: page with `.range()` until a short page. Over MAX_PAGES it is an error, not a truncation. */
async function allPages<T>(page: (from: number, to: number) => PromiseLike<{ data: T[] | null; error: Err | null }>): Promise<QueryResult<T>> {
  const rows: T[] = [];
  for (let i = 0; i < MAX_PAGES; i++) {
    let r: { data: T[] | null; error: Err | null };
    try { r = await page(i * PAGE, (i + 1) * PAGE - 1); } catch (e) { return { data: null, error: readFailed(e) }; }
    if (r.error) return { data: null, error: readFailed(r.error) }; // an empty PostgREST message must never reach the caller as ''
    const got = r.data ?? [];
    rows.push(...got);
    if (got.length < PAGE) return { data: rows, error: null };
  }
  return { data: null, error: { message: `more than ${MAX_PAGES * PAGE} rows; refusing to return a partial read` } };
}

/** Run `one` for each chunk of `ids` and concatenate; the first error wins (never a partial result). */
async function overChunks<T>(ids: readonly string[], one: (ids: string[]) => Promise<QueryResult<T>>): Promise<QueryResult<T>> {
  const rows: T[] = [];
  for (const c of chunk(ids)) {
    const r = await one(c);
    if (r.error) return { data: null, error: r.error };
    rows.push(...(r.data ?? []));
  }
  return { data: rows, error: null };
}

export function supabaseReviewDb(): ReviewDb {
  const sb = getWriteClient(); // primary: a label write is read back at once
  return {
    // The whole retention window, paged (never a newest-1,000 cut): past MAX_PAGES it is an error, not a partial read.
    evidenceAnswers: (from) => allPages<MessageRow>((a, b) => sb.from('mindy_chat_messages').select(MSG_COLS)
      .eq('role', 'assistant').gte('created_at', from).not('trace->evidence', 'is', null)
      .order('created_at', { ascending: false }).order('id', { ascending: false }).range(a, b) as unknown as Q<MessageRow>),
    answersByIds: (ids, from) => overChunks<MessageRow>(ids, (c) => allPages<MessageRow>((a, b) => sb.from('mindy_chat_messages').select(MSG_COLS)
      .in('id', c).eq('role', 'assistant').gte('created_at', from).not('trace->evidence', 'is', null)
      .order('created_at', { ascending: false }).order('id', { ascending: false }).range(a, b) as unknown as Q<MessageRow>)),
    sessions: (ids) => overChunks<SessionRow>(ids, (c) => allPages<SessionRow>((a, b) => sb.from('mindy_chat_sessions').select('id, user_email')
      .in('id', c).order('id', { ascending: true }).range(a, b) as unknown as Q<SessionRow>)),
    questions: async (ids, from) => {
      const r = await overChunks<MessageRow>(ids, (c) => allPages<MessageRow>((a, b) => sb.from('mindy_chat_messages').select(MSG_COLS)
        .in('session_id', c).eq('role', 'user').gte('created_at', from)
        .order('created_at', { ascending: false }).order('id', { ascending: false }).range(a, b) as unknown as Q<MessageRow>));
      return r.data ? { data: r.data.sort((x, y) => y.created_at.localeCompare(x.created_at) || y.id.localeCompare(x.id)), error: null } : r;
    },
    sampleResults: (ids) => overChunks<QualityResultRow>(ids, (c) => allPages<QualityResultRow>((a, b) => sb.from('ask_mindy_quality_sample_results')
      .select('message_id, failed, unknown_reason, evidence_truncated, deterministic_flags')
      .in('message_id', c).order('message_id', { ascending: true }).range(a, b) as unknown as Q<QualityResultRow>)),
    labels: async ({ messageIds, since }) => {
      const read = (c: string[] | null) => allPages<LabelRow>((a, b) => {
        let q = sb.from('ask_mindy_answer_labels').select(LABEL_COLS);
        if (c) q = q.in('message_id', c);
        if (since) q = q.gte('labelled_at', since);
        return q.order('labelled_at', { ascending: true }).order('id', { ascending: true }).range(a, b) as unknown as Q<LabelRow>;
      });
      const r = messageIds ? await overChunks<LabelRow>(messageIds, (c) => read(c)) : await read(null);
      return r.data ? { data: r.data.sort((x, y) => x.labelled_at.localeCompare(y.labelled_at) || x.id - y.id), error: null } : r;
    },
    insertLabel: (row) => guarded(() => sb.from('ask_mindy_answer_labels').insert(row).select('id').single() as unknown as PromiseLike<{ data: { id: number } | null; error: { message: string } | null }>),
    // Only an OLDER row is ever superseded by a newer one: two concurrent saves can then never point at each other.
    supersede: (messageId, newId) => guarded(() => sb.from('ask_mindy_answer_labels').update({ superseded_by: newId })
      .eq('message_id', messageId).is('superseded_by', null).lt('id', newId) as unknown as PromiseLike<{ error: { message: string } | null }>),
  };
}
