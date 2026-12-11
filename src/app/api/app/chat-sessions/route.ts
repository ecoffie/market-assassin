/**
 * /api/app/chat-sessions — Mindy Chat conversation history.
 *
 * GET ?email=                  → list the user's conversations (newest first)
 * GET ?email=&sessionId=<uuid> → load one conversation's full messages
 * DELETE { email, sessionId }  → delete a conversation
 * PATCH { email, sessionId, pinned } → pin / unpin a conversation (pinned_at, guarded by pin_changed_at)
 *
 * The chat exchange itself is persisted by /api/app/chat (persistExchange),
 * which auto-creates a mindy_chat_sessions row + appends messages. This
 * endpoint just reads/manages that history for the sidebar.
 *
 * Auth: MI session via verifyUserOwnsEmail (same as the chat + rag-doc).
 */
import { researchTagFromTrace } from '@/lib/chat/research-mode-tag';
import { NextRequest, NextResponse } from 'next/server';
import { createClient } from '@supabase/supabase-js';
import { verifyUserOwnsEmail } from '@/lib/api-auth';
import { canUseAskMindy } from '@/lib/access/chat-access';
import { shadowEntitlement } from '@/lib/entitlements/shadow';
import { isViewPreambleTitle, sessionTitleFrom } from '@/lib/chat/view-preamble';
import { ledgerFromTrace } from '@/lib/chat/ledger-persistence';
import { askMindyRecipesEnabledFor } from '@/lib/ask-mindy/flags';

/** Same shape as a stored market report id (src/app/reports/[id]/pdf/route.ts ID_RE). */
const REPORT_ID_RE = /^[A-Za-z0-9_-]{16,64}$/;

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

// eslint-disable-next-line @typescript-eslint/no-explicit-any
let _supabase: any = null;
function getSupabase() {
  if (!_supabase) {
    _supabase = createClient(
      process.env.NEXT_PUBLIC_SUPABASE_URL!,
      process.env.SUPABASE_SERVICE_ROLE_KEY!,
    );
  }
  return _supabase;
}

export async function GET(request: NextRequest) {
  const email = (request.nextUrl.searchParams.get('email') || '').trim();
  const sessionId = (request.nextUrl.searchParams.get('sessionId') || '').trim();
  if (!email) return NextResponse.json({ error: 'email required' }, { status: 400 });

  const auth = await verifyUserOwnsEmail(request, email);
  if (!auth.authenticated || !auth.email) {
    return NextResponse.json({ error: auth.error || 'Unauthorized' }, { status: 401 });
  }
  // Pro gate — Mindy Chat is paid; this lists/loads chat sessions.
  const chatPro = await canUseAskMindy(auth.email);
  shadowEntitlement({ route: 'app/chat-sessions GET', capability: 'chat.ask', email: auth.email, identityVerified: true, currentAllow: chatPro });
  if (!chatPro) {
    return NextResponse.json({ error: 'pro_required', upgrade: true }, { status: 403 });
  }
  const userEmail = auth.email.toLowerCase();
  const supabase = getSupabase();

  // Load one conversation's messages.
  if (sessionId) {
    if (!UUID_RE.test(sessionId)) {
      return NextResponse.json({ error: 'sessionId must be a uuid' }, { status: 400 });
    }
    // Ownership check.
    const { data: session, error: sessionErr } = await supabase
      .from('mindy_chat_sessions')
      .select('id, user_email, title')
      .eq('id', sessionId)
      .maybeSingle();
    if (sessionErr) console.error('[chat-sessions] session query error:', sessionErr.message);
    if (!session || session.user_email?.toLowerCase() !== userEmail) {
      return NextResponse.json({ error: 'conversation not found' }, { status: 404 });
    }
    const { data: messages, error } = await supabase
      .from('mindy_chat_messages')
      // truncation-ok: scoped to ONE session_id — a single conversation's messages, not a fleet population.
      .select('id, role, content, cited_sources, created_at, trace')
      .eq('session_id', sessionId)
      .order('created_at', { ascending: true });
    if (error) {
      return NextResponse.json({ error: error.message }, { status: 500 });
    }
    // Older Map conversations were titled from the Map view preamble; show the customer's first question.
    const firstUser = (messages || []).find((m: { role: string }) => m.role === 'user') as { content?: string } | undefined;
    const title = isViewPreambleTitle(session.title) ? (sessionTitleFrom(firstUser?.content || '') || null) : session.title;
    // Project only deliverable ids (and, under ASK_MINDY_RECIPES, the signed source ledger) from trace — never the
    // rest of the planner/tool trace. Ownership was checked above, so a ledger is only ever returned to its owner.
    const withLedger = askMindyRecipesEnabledFor(auth.email);
    const projected = (messages || []).map((m: {
      id: string; role: string; content: string; cited_sources?: unknown; created_at: string;
      trace?: { deliverables?: { files?: unknown; pdf_note?: string }; market_report?: { report_id?: unknown; title?: unknown } } | null;
    }) => {
      // A packaged market report: its id and title only (the Map re-opens it from the hosted page, so its
      // report card, preview and Export come back with the conversation). Never the url or html.
      const mr = m.trace?.market_report;
      const marketReport = mr && typeof mr.report_id === 'string' && REPORT_ID_RE.test(mr.report_id)
        ? { report_id: mr.report_id, title: typeof mr.title === 'string' ? mr.title.slice(0, 160) : '' }
        : null;
      const raw = m.trace?.deliverables;
      const files = Array.isArray(raw?.files)
        ? raw!.files!.filter((f): f is { format: string; document_id: string; file_name?: string; version?: number } =>
            !!f && typeof f === 'object' && typeof (f as { document_id?: unknown }).document_id === 'string'
            && typeof (f as { format?: unknown }).format === 'string')
        : null;
      const ledger = withLedger && m.role === 'assistant' ? ledgerFromTrace(m.trace) : null;
      // A research-mode answer (beta): its tag label only, so a reopened answer keeps "Research · Beta".
      const researchMode = m.role === 'assistant' ? researchTagFromTrace(m.trace) : null;
      const { trace: _omit, ...rest } = m;
      return {
        ...rest,
        ...(ledger ? { sources: ledger } : {}),
        ...(files && files.length
          ? { deliverables: { files, ...(typeof raw?.pdf_note === 'string' ? { pdf_note: raw.pdf_note } : {}) } }
          : {}),
        ...(marketReport ? { market_report: marketReport } : {}),
        ...(researchMode ? { research_mode: researchMode } : {}),
      };
    });
    return NextResponse.json({
      success: true,
      session: { id: session.id, title },
      messages: projected,
    });
  }

  // List the user's conversations.
  const listed = await listSessions(supabase, userEmail);
  if ('error' in listed) {
    return NextResponse.json({ error: listed.error }, { status: 500 });
  }
  return NextResponse.json({ success: true, sessions: await repairPreambleTitles(supabase, listed.sessions) });
}

/**
 * Conversations returned by the list. Pins are capped at MAX_PINNED (enforced by PATCH), and pinned rows sort
 * first in the query, so every pinned row is always inside this window: nothing pinned can be dropped.
 */
const LIST_LIMIT = 120;
/** Most conversations one user can pin. */
const MAX_PINNED = 20;
const PIN_LIMIT_MESSAGE = `You can pin up to ${MAX_PINNED} conversations. Unpin one first.`;

/**
 * True when PostgREST/Postgres says pinned_at does not exist yet (migration 20261205 not applied).
 * The error must NAME pinned_at: 42703 / PGRST204 alone only say "some column is missing", and treating another
 * missing column as "pinning unavailable" would hide a real server error behind a 409 / a silent fallback.
 */
function isPinnedColumnMissing(err: { code?: string; message?: string; details?: string; hint?: string } | null | undefined): boolean {
  if (!err) return false;
  const text = [err.message, err.details, err.hint].filter(Boolean).join(' ');
  if (!/pinned_at/i.test(text)) return false;
  return err.code === '42703' || err.code === 'PGRST204' || /(does not exist|could not find|schema cache)/i.test(text);
}

/**
 * ONE query: pinned first (pinned_at desc, nulls last), then updated_at desc, limit LIST_LIMIT. The window is
 * then returned newest-updated first (the order every consumer already expects; the /app panel splits
 * Pinned/Recents itself, the Map ignores pinned_at). If pinned_at does not exist yet, retries without it and
 * lists everything as unpinned: the history list never fails over it.
 */
async function listSessions(
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  supabase: any,
  userEmail: string,
): Promise<{ sessions: SessionRow[] } | { error: string }> {
  // #3111 / #2091: exclude explicit 0-message stub sessions in the DB query BEFORE .limit(LIST_LIMIT)
  // so failed first-turn stubs never crowd out older valid conversations, while preserving NULL counts.
  const { data, error } = await supabase
    .from('mindy_chat_sessions')
    .select('id, title, message_count, updated_at, pinned_at')
    .eq('user_email', userEmail)
    .or('message_count.is.null,message_count.neq.0')
    .order('pinned_at', { ascending: false, nullsFirst: false })
    .order('updated_at', { ascending: false })
    .limit(LIST_LIMIT);
  if (error) {
    if (!isPinnedColumnMissing(error)) return { error: error.message };
    console.warn('[chat-sessions] pinned_at column missing; listing all conversations as unpinned:', error.message);
    const { data: legacy, error: legacyErr } = await supabase
      .from('mindy_chat_sessions')
      .select('id, title, message_count, updated_at')
      .eq('user_email', userEmail)
      .or('message_count.is.null,message_count.neq.0')
      .order('updated_at', { ascending: false })
      .limit(LIST_LIMIT);
    if (legacyErr) return { error: legacyErr.message };
    // #3111: hide explicit 0-message stub sessions (never coalesce null/unknown to 0).
    return { sessions: ((legacy || []) as SessionRow[]).filter((s) => s.message_count !== 0).map((s) => ({ ...s, pinned_at: null })) };
  }
  const rows = ((data || []) as SessionRow[]).filter((s) => s.message_count !== 0).map((s) => ({ ...s, pinned_at: s.pinned_at ?? null }));
  rows.sort((a, b) => String(b.updated_at).localeCompare(String(a.updated_at)));
  return { sessions: rows };
}

/** Parse the PATCH body without throwing: a non-null object with string email/sessionId and boolean pinned. */
function parsePinBody(raw: unknown): { email: string; sessionId: string; pinned: boolean } | { error: string } {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return { error: 'body must be a JSON object' };
  const b = raw as Record<string, unknown>;
  if (typeof b.email !== 'string' || typeof b.sessionId !== 'string') return { error: 'email and sessionId required' };
  const email = b.email.trim();
  const sessionId = b.sessionId.trim();
  if (!email || !sessionId) return { error: 'email and sessionId required' };
  if (typeof b.pinned !== 'boolean') return { error: 'pinned must be true or false' };
  if (!UUID_RE.test(sessionId)) return { error: 'sessionId must be a uuid' };
  return { email, sessionId, pinned: b.pinned };
}

const PINNING_UNAVAILABLE = {
  error: 'pinning_unavailable',
  detail: 'pinned_at column is missing; migration 20261205_mindy_chat_sessions_pinned has not been applied',
};

/**
 * True when the error says the pin_changed_at compare-and-set column does not exist yet (migration
 * 20261211_mindy_chat_sessions_pin_changed_at not applied, or rolled back). Like isPinnedColumnMissing, the error must
 * NAME the column, so an unrelated missing column is never mistaken for "no compare-and-set yet".
 */
function isPinChangedColumnMissing(err: { code?: string; message?: string; details?: string; hint?: string } | null | undefined): boolean {
  if (!err) return false;
  const text = [err.message, err.details, err.hint].filter(Boolean).join(' ');
  if (!/pin_changed_at/i.test(text)) return false;
  return err.code === '42703' || err.code === 'PGRST204' || /(does not exist|could not find|schema cache)/i.test(text);
}

const PIN_COLUMNS = 'id, title, message_count, updated_at, pinned_at';
const PIN_CONFLICT_MESSAGE = 'That pin change was superseded by a newer one. Reload to see the current state.';

/**
 * PATCH { email, sessionId, pinned } — pin (pinned_at = now) or unpin (pinned_at = null) one conversation.
 * Verified identity + the same Ask Mindy entitlement as GET; the row must be the caller's (filtered like DELETE).
 * 404 when no row of theirs matched; 409 pin_limit at MAX_PINNED; 503 when the pin count can't be established;
 * 409 pinning_unavailable when the pinned_at column does not exist yet; 409 pin_conflict when a newer pin change
 * already landed (see the compare-and-set below).
 *
 * Compare-and-set (#3025 P1-1). Aborting a client request does not cancel its Postgres statement, so an original
 * pin that timed out at the gateway can still be queued when the retry and a later unpin have already committed;
 * it would commit last and re-pin. Every PATCH is stamped with the time the server RECEIVED it, and the UPDATE only
 * matches a row whose pin_changed_at is older than that stamp. Postgres evaluates that predicate when the statement
 * actually runs (re-checking it after any row-lock wait), so a late statement carries its early stamp, loses to the
 * newer change, and matches no row. The stamp is taken before any await, from one server clock, so the client needs
 * no new field. When pin_changed_at does not exist yet the write falls back to the unguarded update.
 */
export async function PATCH(request: NextRequest) {
  const receivedAt = new Date().toISOString();
  let raw: unknown = null;
  try { raw = await request.json(); } catch { raw = null; }
  const parsed = parsePinBody(raw);
  if ('error' in parsed) return NextResponse.json({ error: parsed.error }, { status: 400 });
  const { email, sessionId, pinned } = parsed;

  const auth = await verifyUserOwnsEmail(request, email);
  if (!auth.authenticated || !auth.email) {
    return NextResponse.json({ error: auth.error || 'Unauthorized' }, { status: 401 });
  }
  // Same Pro gate as GET — Ask Mindy history is a paid surface.
  const chatPro = await canUseAskMindy(auth.email);
  shadowEntitlement({ route: 'app/chat-sessions PATCH', capability: 'chat.ask', email: auth.email, identityVerified: true, currentAllow: chatPro });
  if (!chatPro) {
    return NextResponse.json({ error: 'pro_required', upgrade: true }, { status: 403 });
  }
  const userEmail = auth.email.toLowerCase();
  const supabase = getSupabase();

  if (pinned) {
    // Other pinned conversations of the caller (re-pinning an already-pinned one never trips the cap).
    // MAX_PINNED is a SOFT cap: count-then-update is not atomic, so overlapping pin requests can exceed it by
    // a few. That is harmless — the single history query's LIST_LIMIT (120) window still keeps every pinned
    // row visible — so no DB function or constraint enforces it.
    // A GET with count, NOT `head: true`: a HEAD error response has no body, so supabase-js reports it as
    // `{ message: '' }` and isPinnedColumnMissing could never see "pinned_at" (500 instead of the 409 below).
    // count:'exact' is the total of all matches whatever the limit; limit(1) only keeps the body tiny.
    const { count, error: countErr } = await supabase
      .from('mindy_chat_sessions')
      .select('id', { count: 'exact' })
      .eq('user_email', userEmail)
      .not('pinned_at', 'is', null)
      .neq('id', sessionId)
      .limit(1);
    if (countErr) {
      if (isPinnedColumnMissing(countErr)) return NextResponse.json(PINNING_UNAVAILABLE, { status: 409 });
      return NextResponse.json({ error: countErr.message }, { status: 500 });
    }
    // An unknown count is not zero: refuse rather than risk passing the cap.
    if (typeof count !== 'number') {
      return NextResponse.json({ error: 'pin_count_unavailable', message: "Couldn't check your pinned conversations. Try again." }, { status: 503 });
    }
    if (count >= MAX_PINNED) {
      return NextResponse.json({ error: 'pin_limit', message: PIN_LIMIT_MESSAGE }, { status: 409 });
    }
  }

  const pinnedAt = pinned ? receivedAt : null;
  // Update only if owned (both filters on the same statement, like DELETE), and only if no NEWER pin change has
  // landed (pin_changed_at is NULL for a never-changed row). Strict `<`: the same instant is not "newer".
  let result = await supabase
    .from('mindy_chat_sessions')
    .update({ pinned_at: pinnedAt, pin_changed_at: receivedAt }, { count: 'exact' })
    .eq('id', sessionId)
    .eq('user_email', userEmail)
    .or(`pin_changed_at.is.null,pin_changed_at.lt.${receivedAt}`)
    // truncation-ok: keyed by the primary key `id`, so this returns at most one row.
    .select(PIN_COLUMNS);
  let guarded = true;
  if (result.error && isPinChangedColumnMissing(result.error)) {
    // Migration 20261211 is not applied (or was rolled back): pin exactly as before, without the guard.
    guarded = false;
    result = await supabase
      .from('mindy_chat_sessions')
      .update({ pinned_at: pinnedAt }, { count: 'exact' })
      .eq('id', sessionId)
      .eq('user_email', userEmail)
      // truncation-ok: keyed by the primary key `id`, so this returns at most one row.
      .select(PIN_COLUMNS);
  }
  const { data, error, count } = result;
  if (error) {
    if (isPinnedColumnMissing(error)) return NextResponse.json(PINNING_UNAVAILABLE, { status: 409 });
    return NextResponse.json({ error: error.message }, { status: 500 });
  }
  const rows = Array.isArray(data) ? (data as SessionRow[]) : [];
  // The returned rows decide ownership; a non-null count that disagrees with them is surfaced, never coerced.
  if (count !== null && count !== undefined && count !== rows.length) {
    console.error('[chat-sessions] pin update count mismatch', { count, returned: rows.length });
  }
  if (rows.length === 0) {
    // Not the caller's, or (guarded) a newer pin change won. Read the row again to tell which.
    if (!guarded) return NextResponse.json({ error: 'conversation not found' }, { status: 404 });
    const { data: current, error: currentErr } = await supabase
      .from('mindy_chat_sessions')
      .select(PIN_COLUMNS)
      .eq('id', sessionId)
      .eq('user_email', userEmail)
      // truncation-ok: keyed by the primary key `id`, so this returns at most one row.
      .limit(1);
    if (currentErr) return NextResponse.json({ error: currentErr.message }, { status: 500 });
    const row = Array.isArray(current) ? (current[0] as SessionRow | undefined) : undefined;
    if (!row) return NextResponse.json({ error: 'conversation not found' }, { status: 404 });
    // A superseded request whose outcome is already the current state (a retry that lost the race to its own
    // original, a double click) is a success; the row is returned as it stands.
    if (Boolean(row.pinned_at) === pinned) return NextResponse.json({ success: true, session: row });
    console.warn('[chat-sessions] stale pin write refused (a newer pin change already landed)', { sessionId, pinned, receivedAt });
    return NextResponse.json({ error: 'pin_conflict', message: PIN_CONFLICT_MESSAGE, session: row }, { status: 409 });
  }
  return NextResponse.json({ success: true, session: rows[0] });
}

export async function DELETE(request: NextRequest) {
  let body: { email?: string; sessionId?: string } = {};
  try { body = await request.json(); } catch { /* empty */ }
  const email = (body.email || '').trim();
  const sessionId = (body.sessionId || '').trim();
  if (!email || !sessionId) {
    return NextResponse.json({ error: 'email and sessionId required' }, { status: 400 });
  }

  const auth = await verifyUserOwnsEmail(request, email);
  if (!auth.authenticated || !auth.email) {
    return NextResponse.json({ error: auth.error || 'Unauthorized' }, { status: 401 });
  }
  const supabase = getSupabase();

  // Delete only if owned. Messages cascade (ON DELETE CASCADE).
  const { error } = await supabase
    .from('mindy_chat_sessions')
    .delete()
    .eq('id', sessionId)
    .eq('user_email', auth.email.toLowerCase());
  if (error) {
    return NextResponse.json({ error: error.message }, { status: 500 });
  }
  return NextResponse.json({ success: true });
}

const TITLE_REPAIR_PAGE = 1000;
const TITLE_REPAIR_MAX_PAGES = 5;

type SessionRow = { id: string; title: string | null; message_count: number; updated_at: string; pinned_at?: string | null };

/**
 * Conversations started from the Map before 2026-11-17 were titled with the first 60 characters of the
 * stored message, which is the Map view preamble, not the customer's question. Re-title those at read time
 * from the conversation's first user message (stored rows are not rewritten). A failed lookup leaves the
 * title empty ("Untitled") rather than showing the preamble.
 */
async function repairPreambleTitles(
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  supabase: any,
  sessions: SessionRow[],
): Promise<SessionRow[]> {
  const bad = sessions.filter((s) => isViewPreambleTitle(s.title)).map((s) => s.id);
  if (!bad.length) return sessions;
  const firstQuestion = new Map<string, string>();
  // Paged (PostgREST caps a response at 1,000 rows and long conversations have many user turns); stops as
  // soon as every affected conversation has its first question. Ordered by created_at, id so pages are stable.
  for (let page = 0; page < TITLE_REPAIR_MAX_PAGES && firstQuestion.size < bad.length; page++) {
    const from = page * TITLE_REPAIR_PAGE;
    const { data, error } = await supabase
      .from('mindy_chat_messages')
      .select('session_id, content, created_at')
      .in('session_id', bad) // a fixed set, so offsets stay valid across pages
      .eq('role', 'user')
      .order('created_at', { ascending: true })
      .order('id', { ascending: true })
      .range(from, from + TITLE_REPAIR_PAGE - 1);
    if (error) { console.error('[chat-sessions] title repair query error:', error.message); break; }
    const rows = (data || []) as Array<{ session_id: string; content: string }>;
    for (const row of rows) {
      if (firstQuestion.has(row.session_id)) continue;
      const t = sessionTitleFrom(row.content || '');
      if (t) firstQuestion.set(row.session_id, t);
    }
    if (rows.length < TITLE_REPAIR_PAGE) break;
  }
  return sessions.map((s) => (isViewPreambleTitle(s.title) ? { ...s, title: firstQuestion.get(s.id) ?? null } : s));
}
