/**
 * Supabase implementation of ReviewDb (service role, server only) for /api/admin/ask-mindy-review/**.
 * Reads mindy_chat_messages / mindy_chat_sessions the same way the quality-sample cron does; writes only
 * ask_mindy_answer_labels (migration 20261213_ask_mindy_eval_loop_tables.sql).
 */
import { getWriteClient } from '@/lib/supabase/server-clients';
import type { MessageRow, QueryResult, SessionRow } from './quality-sample';
import type { LabelRow, QualityResultRow, ReviewDb } from './review-queue';

type Q<T> = PromiseLike<QueryResult<T>>;
const MSG_COLS = 'id, session_id, role, content, created_at, trace';
const LABEL_COLS = 'id, message_id, labelled_at, verdict, taxonomy_version, failure_class, earliest_wrong_step, source, superseded_by';

export function supabaseReviewDb(): ReviewDb {
  const sb = getWriteClient(); // primary: a label write is read back at once
  return {
    evidenceAnswers: (from) => sb.from('mindy_chat_messages').select(MSG_COLS)
      .eq('role', 'assistant').gte('created_at', from).not('trace->evidence', 'is', null)
      .order('created_at', { ascending: false }).limit(1000) as unknown as Q<MessageRow>,
    answersByIds: (ids, from) => sb.from('mindy_chat_messages').select(MSG_COLS)
      .in('id', ids).eq('role', 'assistant').gte('created_at', from).not('trace->evidence', 'is', null)
      .limit(1000) as unknown as Q<MessageRow>,
    sessions: (ids) => sb.from('mindy_chat_sessions').select('id, user_email').in('id', ids).limit(1000) as unknown as Q<SessionRow>,
    questions: (ids, from) => sb.from('mindy_chat_messages').select(MSG_COLS)
      .in('session_id', ids).eq('role', 'user').gte('created_at', from)
      .order('created_at', { ascending: false }).limit(1000) as unknown as Q<MessageRow>,
    sampleResults: (ids) => sb.from('ask_mindy_quality_sample_results')
      .select('message_id, failed, unknown_reason, evidence_truncated, deterministic_flags')
      .in('message_id', ids).limit(1000) as unknown as Q<QualityResultRow>,
    labels: ({ messageIds, since }) => {
      let q = sb.from('ask_mindy_answer_labels').select(LABEL_COLS);
      if (messageIds) q = q.in('message_id', messageIds);
      if (since) q = q.gte('labelled_at', since);
      return q.order('labelled_at', { ascending: true }).limit(1000) as unknown as Q<LabelRow>;
    },
    insertLabel: (row) => sb.from('ask_mindy_answer_labels').insert(row).select('id').single() as unknown as PromiseLike<{ data: { id: number } | null; error: { message: string } | null }>,
    supersede: (messageId, newId) => sb.from('ask_mindy_answer_labels').update({ superseded_by: newId })
      .eq('message_id', messageId).is('superseded_by', null).neq('id', newId) as unknown as PromiseLike<{ error: { message: string } | null }>,
  };
}
