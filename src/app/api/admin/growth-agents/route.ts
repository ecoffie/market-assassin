/**
 * /api/admin/growth-agents — the ONLY door between Hermes agents (ops Mac mini) and Mindy's data for the
 * $1M MRR growth workflows. Agents never get database or Stripe keys; they get these narrow actions.
 *
 * Auth: `Authorization: Bearer $GROWTH_AGENT_OPS_SECRET` (≥ 24 chars). Unset secret = every call refused.
 *
 * GET  ?action=queue&workflow=recovery&status=new[&limit=25]   rows to work on
 * GET  ?action=state                                            mode + counters per workflow
 * GET  ?action=customer&id=cus_...                              live Stripe state (read-only)
 * GET  ?action=can_contact&id=cus_...&workflow=recovery         suppression gate with live past-due state
 * GET  ?action=scorecard                                        Monday collector JSON
 * POST {action:'sweep', inactive?:boolean}                      follow-up triggers, close stale rows
 * POST {action:'save_draft', id, draft}                         writer: new → drafted
 * POST {action:'set_status', id, status, notes}                 checkers: drafted → spec_passed|new, spec_passed → ready|new
 * POST {action:'send_ready'}                                    sender (no LLM): shadow log / ask approval / send
 * POST {action:'reject', id, reason?}                           Co-Pilot rejection relayed by Hermes (agent key)
 * POST {action:'approve', id}                                    HUMAN ONLY: a signed-in admin (Supabase session or
 *                                                                2FA session, verifyAdminAuth). The agent key, or the
 *                                                                shared admin password, can never approve an email.
 * POST {action:'enqueue_content', facts}                        Phase 4 pre-check: queue one content brief
 *
 * Agents can never change a workflow's mode, send directly, or touch rows outside these moves.
 */
import { NextRequest, NextResponse } from 'next/server';
import { getStripe, hasStripe } from '@/lib/stripe';
import { getWriteClient } from '@/lib/supabase/server-clients';
import { isWorkflow, isStatus, parseDraft, typedValuesIn, verifyOpsSecret } from '@/lib/growth-agents/core';
import { agentSetStatus, canContact, enqueue, getRow, listRows, readStates, saveDraft } from '@/lib/growth-agents/queue';
import { readLiveState } from '@/lib/growth-agents/live-state';
import { decide, sendReady, sweep } from '@/lib/growth-agents/ops';
import { verifyAdminAuth } from '@/lib/admin-identity';
import { collectScorecard } from '@/lib/growth-agents/metrics';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
export const maxDuration = 120;

const json = (success: boolean, message: string, data?: unknown, status = 200) =>
  NextResponse.json({ success, message, ...(data === undefined ? {} : { data }) }, { status });

function authorized(req: NextRequest): boolean {
  return verifyOpsSecret(req.headers.get('authorization'), process.env.GROWTH_AGENT_OPS_SECRET);
}

const CUS = /^cus_[A-Za-z0-9]{6,40}$/;

export async function GET(req: NextRequest) {
  if (!authorized(req)) return json(false, 'Unauthorized', undefined, 401);
  const p = req.nextUrl.searchParams;
  const action = p.get('action');
  const sb = getWriteClient();
  try {
    if (action === 'queue') {
      const workflow = p.get('workflow');
      const status = p.get('status');
      if (workflow && !isWorkflow(workflow)) return json(false, 'bad workflow', undefined, 400);
      if (status && !isStatus(status)) return json(false, 'bad status', undefined, 400);
      const rows = await listRows(sb, workflow, status, Number(p.get('limit') || 25));
      return json(true, `${rows.length} rows`, rows);
    }
    if (action === 'state') return json(true, 'ok', await readStates(sb));
    if (!hasStripe()) return json(false, 'Stripe is not configured', undefined, 503);
    const stripe = getStripe();
    if (action === 'customer') {
      const id = p.get('id') || '';
      if (!CUS.test(id)) return json(false, 'id must be a cus_ id', undefined, 400);
      return json(true, 'ok', await readLiveState(stripe, id));
    }
    if (action === 'can_contact') {
      const id = p.get('id') || '';
      const workflow = p.get('workflow');
      if (!CUS.test(id) || !isWorkflow(workflow)) return json(false, 'need id=cus_... and workflow', undefined, 400);
      const live = await readLiveState(stripe, id);
      if (!live.email) return json(true, 'no email on customer', { can_contact: false });
      return json(true, 'ok', { can_contact: await canContact(sb, live.email, workflow, live.pastDue), past_due: live.pastDue });
    }
    if (action === 'scorecard') return json(true, 'ok', await collectScorecard(stripe, sb));
    return json(false, 'Usage: see the header comment of /api/admin/growth-agents/route.ts', undefined, 400);
  } catch (e) {
    return json(false, e instanceof Error ? e.message : 'error', undefined, 500);
  }
}

/**
 * An approval sends a customer email, so it must come from a person: a signed-in admin's own session, never the
 * agent bearer (an agent that holds the key could otherwise approve its own draft) and never the shared password.
 */
async function humanApprover(req: NextRequest): Promise<string | null> {
  const auth = await verifyAdminAuth(req, null, null);
  return auth.ok && (auth.method === 'session' || auth.method === '2fa') ? auth.actorEmail : null;
}

export async function POST(req: NextRequest) {
  let body: Record<string, unknown> = {};
  try { body = await req.json(); } catch { return json(false, 'body must be JSON', undefined, 400); }
  let approver: string | null = null;
  if (body.action === 'approve') {
    approver = await humanApprover(req);
    if (!approver) return json(false, 'approve needs a signed-in admin session; the agent key cannot approve', undefined, 403);
  } else if (!authorized(req)) {
    return json(false, 'Unauthorized', undefined, 401);
  }
  const sb = getWriteClient();
  const id = Number(body.id);
  try {
    switch (body.action) {
      case 'save_draft': {
        const draft = String(body.draft || '');
        if (!Number.isInteger(id)) return json(false, 'id required', undefined, 400);
        if (!parseDraft(draft)) return json(false, 'draft must be "Subject: ...", a blank line, then the body', undefined, 400);
        if (draft.length > 6000) return json(false, 'draft too long', undefined, 400);
        const row = await getRow(sb, id);
        if (row && row.workflow !== 'content') {
          const typed = typedValuesIn(draft);
          if (typed.length) return json(false, `use placeholders, not typed values: ${typed.join(', ')}`, undefined, 400);
        }
        const r = await saveDraft(sb, id, draft);
        return r.ok ? json(true, `#${id} drafted`) : json(false, r.error || 'failed', undefined, 409);
      }
      case 'set_status': {
        if (!Number.isInteger(id)) return json(false, 'id required', undefined, 400);
        const r = await agentSetStatus(sb, id, String(body.status || ''), String(body.notes || ''));
        if (!r.ok) return json(false, r.error || 'failed', undefined, 409);
        return json(true, r.alert ? `#${id} ${r.status}: ${r.alert} — a human must look at it` : `#${id} → ${r.status}`, r);
      }
      case 'enqueue_content': {
        const facts = body.facts;
        if (!facts || typeof facts !== 'object') return json(false, 'facts object required', undefined, 400);
        const day = new Date().toISOString().slice(0, 10);
        const r = await enqueue(sb, { workflow: 'content', stage: 'daily_brief', customer_email: null, stripe_customer: null, source_event_id: `content:${day}`, facts: facts as Record<string, unknown> });
        return json(true, r.inserted ? `content #${r.id} queued` : 'already queued today', r);
      }
    }
    if (!hasStripe()) return json(false, 'Stripe is not configured', undefined, 503);
    const stripe = getStripe();
    switch (body.action) {
      case 'sweep': {
        const r = await sweep(sb, stripe, { inactive: body.inactive === true });
        return json(true, `closed ${r.closed}, queued ${r.queued.length}`, r);
      }
      case 'send_ready': {
        const r = await sendReady(sb, stripe);
        return json(true, r.lines.length ? r.lines.join('\n\n') : '', r);
      }
      case 'approve':
      case 'reject': {
        if (!Number.isInteger(id)) return json(false, 'id required', undefined, 400);
        const r = await decide(sb, stripe, id, body.action === 'approve', String(body.reason || ''), undefined, approver ?? undefined);
        return json(r.ok, r.message, undefined, r.ok ? 200 : 409);
      }
    }
    return json(false, 'unknown action', undefined, 400);
  } catch (e) {
    return json(false, e instanceof Error ? e.message : 'error', undefined, 500);
  }
}
