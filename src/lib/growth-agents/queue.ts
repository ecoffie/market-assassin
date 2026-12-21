/**
 * Growth agent queue — database reads and writes (service role). Rules live in ./core.ts.
 */
import type { SupabaseClient } from '@supabase/supabase-js';
import { agentMove, canSaveDraft, distinctSolicitationsViewed, MAX_ATTEMPTS, SOLICITATION_VIEW_TOKENS, type Status, type Workflow } from './core';

export interface QueueRow {
  id: number;
  workflow: Workflow;
  stage: string;
  customer_email: string | null;
  stripe_customer: string | null;
  source_event_id: string | null;
  facts: Record<string, unknown>;
  draft: string | null;
  checker_notes: string | null;
  status: Status;
  attempts: number;
  created_at: string;
  updated_at: string;
}

export interface WorkflowState {
  workflow: Workflow;
  mode: string;
  consecutive_failures: number;
  approvals: number;
  rejections: number;
}

/** The one key every growth table uses for a person: trimmed, lower-case (holds and the 72-hour log match on it). */
export const normEmail = (email: string): string => email.trim().toLowerCase();

const Q = 'growth_agent_queue';
const S = 'growth_agent_workflow_state';

export async function listRows(
  sb: SupabaseClient, workflow: string | null, status: string | null, limit = 25, since?: Date
): Promise<QueueRow[]> {
  const n = Number.isFinite(limit) ? Math.min(Math.max(Math.floor(limit), 1), 100) : 25;
  let q = sb.from(Q).select('*').order('created_at', { ascending: true }).limit(n);
  if (since) q = q.gte('created_at', since.toISOString());
  if (workflow) q = q.eq('workflow', workflow);
  if (status) q = q.eq('status', status);
  const { data, error } = await q;
  if (error) throw new Error(`queue read failed: ${error.message}`);
  return (data || []) as QueueRow[];
}

const PAGE = 100;
const MAX_PAGES = 50;

/**
 * Every row created since `since`, oldest first, read in pages of 100 (listRows caps at 100, which would silently
 * drop the newest rows). Throws rather than return a partial list past MAX_PAGES: unknown is never "none".
 */
export async function listAllRowsSince(sb: SupabaseClient, workflow: Workflow, since: Date): Promise<QueueRow[]> {
  const out: QueueRow[] = [];
  for (let page = 0; page < MAX_PAGES; page++) {
    const from = page * PAGE;
    const { data, error } = await sb
      .from(Q)
      .select('*')
      .eq('workflow', workflow)
      .gte('created_at', since.toISOString())
      .order('created_at', { ascending: true })
      .order('id', { ascending: true })
      .range(from, from + PAGE - 1);
    if (error) throw new Error(`queue read failed: ${error.message}`);
    const rows = (data || []) as QueueRow[];
    out.push(...rows);
    if (rows.length < PAGE) return out;
  }
  throw new Error(`queue read stopped at ${MAX_PAGES * PAGE} rows; refusing to act on a partial list`);
}

/**
 * Every row in one status, oldest id first, read in keyset pages (id > last id) so a row moved mid-scan cannot shift
 * the pages. Throws past MAX_PAGES rather than act on a partial list.
 */
export async function listAllWithStatus(sb: SupabaseClient, status: Status): Promise<QueueRow[]> {
  const out: QueueRow[] = [];
  let after = 0;
  for (let page = 0; page < MAX_PAGES; page++) {
    const { data, error } = await sb.from(Q).select('*').eq('status', status).gt('id', after).order('id', { ascending: true }).limit(PAGE);
    if (error) throw new Error(`queue read failed: ${error.message}`);
    const rows = (data || []) as QueueRow[];
    out.push(...rows);
    if (rows.length < PAGE) return out;
    after = rows[rows.length - 1].id;
  }
  throw new Error(`"${status}" rows exceed ${MAX_PAGES * PAGE}; refusing to act on a partial list`);
}

export async function getRow(sb: SupabaseClient, id: number): Promise<QueueRow | null> {
  const { data, error } = await sb.from(Q).select('*').eq('id', id).maybeSingle();
  if (error) throw new Error(`queue read failed: ${error.message}`);
  return (data as QueueRow) ?? null;
}

/** Insert a row; a duplicate trigger (same source event, or an open row for the same stage) is a no-op. */
export async function enqueue(
  sb: SupabaseClient,
  row: { workflow: Workflow; stage: string; customer_email: string | null; stripe_customer: string | null; source_event_id: string; facts: Record<string, unknown> }
): Promise<{ inserted: boolean; id?: number }> {
  const { data, error } = await sb
    .from(Q)
    .insert({ ...row, customer_email: row.customer_email == null ? null : normEmail(row.customer_email) })
    .select('id')
    .maybeSingle();
  if (error) {
    if (error.code === '23505') return { inserted: false }; // unique violation: already queued
    throw new Error(`enqueue failed: ${error.message}`);
  }
  return { inserted: true, id: (data as { id: number } | null)?.id };
}

/** Compare-and-set: update only if the row is still in `from` (a racing job cannot double-move it). */
async function casUpdate(sb: SupabaseClient, id: number, from: string, patch: Record<string, unknown>): Promise<boolean> {
  const { count, error } = await sb
    .from(Q)
    .update({ ...patch, updated_at: new Date().toISOString() }, { count: 'exact' })
    .eq('id', id)
    .eq('status', from);
  if (error) throw new Error(`queue update failed: ${error.message}`);
  return count === 1;
}

export async function saveDraft(sb: SupabaseClient, id: number, draft: string): Promise<{ ok: boolean; error?: string }> {
  const row = await getRow(sb, id);
  if (!row) return { ok: false, error: 'row not found' };
  if (!canSaveDraft(row.status)) return { ok: false, error: `row is "${row.status}", not "new"` };
  const ok = await casUpdate(sb, id, 'new', { draft, status: 'drafted' });
  return ok ? { ok } : { ok: false, error: 'row changed while saving; re-read it' };
}

export async function agentSetStatus(
  sb: SupabaseClient, id: number, to: string, notes: string
): Promise<{ ok: boolean; status?: Status; attempts?: number; alert?: string; error?: string }> {
  const row = await getRow(sb, id);
  if (!row) return { ok: false, error: 'row not found' };
  const move = agentMove(row, to);
  if (!move.ok) return { ok: false, error: move.error };
  const ok = await casUpdate(sb, id, row.status, {
    status: move.status,
    attempts: Math.min(move.attempts, MAX_ATTEMPTS),
    checker_notes: notes.slice(0, 2000),
  });
  if (!ok) return { ok: false, error: 'row changed while updating; re-read it' };
  return { ok: true, status: move.status, attempts: move.attempts, alert: move.alert };
}

export async function setStatusFrom(sb: SupabaseClient, id: number, from: Status, to: Status, notes?: string): Promise<boolean> {
  return casUpdate(sb, id, from, notes === undefined ? { status: to } : { status: to, checker_notes: notes.slice(0, 2000) });
}

/** Is another of this customer's rows mid-send right now? (One email per customer at a time.) */
export async function otherRowSending(sb: SupabaseClient, email: string, id: number): Promise<boolean> {
  const { data, error } = await sb.from(Q).select('id').eq('customer_email', email.toLowerCase()).eq('status', 'sending').neq('id', id).limit(1);
  if (error) throw new Error(`queue read failed: ${error.message}`);
  return (data || []).length > 0;
}

export async function readStates(sb: SupabaseClient): Promise<WorkflowState[]> {
  const { data, error } = await sb.from(S).select('workflow, mode, consecutive_failures, approvals, rejections');
  if (error) throw new Error(`workflow state read failed: ${error.message}`);
  return (data || []) as WorkflowState[];
}

export async function readState(sb: SupabaseClient, workflow: Workflow): Promise<WorkflowState | null> {
  const { data, error } = await sb.from(S).select('workflow, mode, consecutive_failures, approvals, rejections').eq('workflow', workflow).maybeSingle();
  if (error) throw new Error(`workflow state read failed: ${error.message}`);
  return (data as WorkflowState) ?? null;
}

export async function bumpState(sb: SupabaseClient, workflow: Workflow, patch: Partial<Omit<WorkflowState, 'workflow'>>): Promise<void> {
  const { error } = await sb.from(S).update({ ...patch, updated_at: new Date().toISOString() }).eq('workflow', workflow);
  if (error) throw new Error(`workflow state update failed: ${error.message}`);
}

export async function canContact(sb: SupabaseClient, email: string, workflow: Workflow, pastDue: boolean | null): Promise<boolean> {
  const { data, error } = await sb.rpc('growth_agent_can_contact', { p_email: normEmail(email), p_workflow: workflow, p_past_due: pastDue });
  if (error) throw new Error(`suppression check failed: ${error.message}`);
  return data === true;
}

export async function logOutreach(sb: SupabaseClient, row: QueueRow): Promise<void> {
  const { error } = await sb.from('growth_agent_outreach_log').insert({
    customer_email: normEmail(row.customer_email || ''),
    workflow: row.workflow,
    stage: row.stage,
    queue_id: row.id,
  });
  if (error) throw new Error(`outreach log failed: ${error.message}`);
}

/** True when this customer already has a dunning row from the last 10 days (any status). */
export async function hasRecentDunning(sb: SupabaseClient, stripeCustomer: string, now: Date): Promise<boolean> {
  const { data, error } = await sb
    .from(Q)
    .select('id')
    .eq('workflow', 'recovery')
    .eq('stripe_customer', stripeCustomer)
    .like('stage', 'dunning_%')
    .gte('created_at', new Date(now.getTime() - 10 * 86_400_000).toISOString())
    .limit(1);
  if (error) throw new Error(`recent dunning read failed: ${error.message}`);
  return (data || []).length > 0;
}

/** Close every open recovery row for a customer (they paid, or the subscription ended). */
export async function closeOpenRecovery(sb: SupabaseClient, stripeCustomer: string, reason: string): Promise<number> {
  const { count, error } = await sb
    .from(Q)
    .update({ status: 'closed', checker_notes: reason, updated_at: new Date().toISOString() }, { count: 'exact' })
    .eq('workflow', 'recovery')
    .eq('stripe_customer', stripeCustomer)
    .like('stage', 'dunning_%')
    .in('status', ['new', 'drafted', 'spec_passed', 'ready', 'awaiting_approval', 'approved']);
  if (error) throw new Error(`close recovery failed: ${error.message}`);
  if (count === null) throw new Error('close recovery: row count unavailable');
  return count;
}

/** Recent product activity for a person, newest first (event types only). Null = unknown (read failed). */
export async function recentEventTypes(sb: SupabaseClient, email: string, limit = 40): Promise<string[] | null> {
  const { data, error } = await sb
    .from('user_engagement')
    .select('event_type, created_at')
    .eq('user_email', email.toLowerCase())
    .order('created_at', { ascending: false })
    .limit(limit);
  if (error) return null;
  return (data || []).map((r: { event_type: string }) => r.event_type);
}

export async function lastActivityAt(sb: SupabaseClient, email: string): Promise<Date | null | 'unknown'> {
  const { data, error } = await sb
    .from('user_engagement')
    .select('created_at, event_type')
    .eq('user_email', email.toLowerCase())
    .not('event_type', 'like', 'email_%')
    .order('created_at', { ascending: false })
    .limit(1);
  if (error) return 'unknown';
  const at = (data || [])[0]?.created_at;
  return at ? new Date(at) : null;
}

/**
 * Distinct UTC days in the last `days` on which this person used Mindy (non-email product engagement;
 * excludes `email_%` and `link_click` events so clicking tracked email links does not count as product usage).
 * Null when the read fails: unknown, never 0.
 */
export async function activeDaysWithin(sb: SupabaseClient, email: string, days: number, now: Date = new Date()): Promise<number | null> {
  const cutoff = new Date(now.getTime() - days * 86_400_000).toISOString();
  const { data, error } = await sb
    .from('user_engagement')
    .select('created_at, event_type')
    .eq('user_email', email.toLowerCase())
    .not('event_type', 'like', 'email_%')
    .neq('event_type', 'link_click')
    .gte('created_at', cutoff)
    .order('created_at', { ascending: false })
    .limit(1000); // PostgREST cap; a capped read is a lower bound, so it can only miss an offer, never invent one
  if (error) return null;
  return new Set((data || []).map((r: { created_at: string }) => String(r.created_at).slice(0, 10))).size;
}

/**
 * How many OTHER people with this company email domain used Mindy in the last `days` (excludes `email_%` and
 * `link_click` events). Counts only; never returns who. Null when the read fails. The domain must already be a
 * company domain (see companyDomainOf).
 */
export async function coworkersActiveOnDomain(
  sb: SupabaseClient, email: string, domain: string, days = 30, now: Date = new Date(),
): Promise<number | null> {
  if (!/^[a-z0-9.-]+$/.test(domain)) return null;
  const self = email.toLowerCase();
  const cutoff = new Date(now.getTime() - days * 86_400_000).toISOString();
  const { data, error } = await sb
    .from('user_engagement')
    .select('user_email, event_type')
    .like('user_email', `%@${domain}`)
    .not('event_type', 'like', 'email_%')
    .neq('event_type', 'link_click')
    .gte('created_at', cutoff)
    .limit(1000); // PostgREST cap; a lower bound is enough (the rule only needs one coworker)
  if (error) return null;
  const others = new Set((data || []).map((r: { user_email: string }) => String(r.user_email).toLowerCase()).filter((e) => e !== self && e.endsWith(`@${domain}`)));
  return others.size;
}

/** The notice/opportunity id an engagement event carries, under any of the keys the emitters use
 *  (mirrors src/lib/pipeline/discovered-at.ts NOTICE_KEYS). Null when none is present. */
function noticeIdOf(metadata: Record<string, unknown> | null): string | null {
  if (!metadata) return null;
  for (const k of ['notice_id', 'noticeId', 'opportunity_id'] as const) {
    const v = metadata[k];
    if (typeof v === 'string' && v) return v;
  }
  return null;
}

/** The event's `metadata.action` (where the view token lives), or null. */
function actionOf(metadata: Record<string, unknown> | null): string | null {
  const v = metadata?.action;
  return typeof v === 'string' && v ? v : null;
}

/**
 * The DISTINCT solicitations a user has viewed (listing/detail opens carrying a notice id). Null = unknown
 * (the read failed), never 0 — a free-to-trial nudge is never queued on a guess (CLAUDE.md §5).
 * Reads the user's view events (paged past the 1000-row PostgREST cap); distinct notice ids are counted
 * in JS by the pure rule in core.ts. View events are matched on `metadata.action`: every real emitter logs
 * them as `event_type: 'tool_use'` with the view token in the metadata (see SOLICITATION_VIEW_TOKENS).
 */
export async function distinctSolicitationsViewedBy(
  sb: SupabaseClient,
  email: string,
  opts: { viewTokens?: readonly string[]; sinceDays?: number; now?: Date } = {},
): Promise<number | null> {
  const viewTokens = opts.viewTokens ?? SOLICITATION_VIEW_TOKENS;
  const since = opts.sinceDays ?? 90;
  const sinceIso = (opts.now ?? new Date()).toISOString();
  const sinceCutoff = new Date(Date.parse(sinceIso) - since * 86_400_000).toISOString();
  try {
    const events: { metadata: Record<string, unknown> | null }[] = [];
    // Keyset pages on created_at so a view logged mid-scan cannot shift the pages; cap at 5000 (a free user
    // who opened 5000 listings plainly crossed the threshold — the exact count past 3 is not used).
    let after: string | undefined;
    for (let page = 0; page < 50; page++) {
      let q = sb
        .from('user_engagement')
        .select('metadata, created_at')
        .eq('user_email', email.toLowerCase())
        .in('metadata->>action', [...viewTokens])
        .gte('created_at', sinceCutoff)
        .order('created_at', { ascending: false })
        .limit(100);
      if (after) q = q.lt('created_at', after);
      const { data, error } = await q;
      if (error) return null; // read failed → unknown, never 0
      const rows = (data || []) as { metadata: Record<string, unknown> | null; created_at: string }[];
      events.push(...rows.map((r) => ({ metadata: r.metadata })));
      if (rows.length < 100) break;
      after = rows[rows.length - 1].created_at;
      if (events.length >= 5000) break;
    }
    return distinctSolicitationsViewed(
      events.map((e) => ({ action: actionOf(e.metadata), noticeId: noticeIdOf(e.metadata) })),
      viewTokens,
    );
  } catch {
    return null; // a thrown read (network/transport) is unknown too — never nudge on a guess
  }
}
