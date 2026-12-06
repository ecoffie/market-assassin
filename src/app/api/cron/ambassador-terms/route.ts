/**
 * /api/cron/ambassador-terms — ends each Mindy Ambassador's term at twelve months.
 *
 * Owner, 2026-11-16: "end at 12". Daily. For every APPROVED ambassador, counted from `decided_at`:
 *   - day >= TERM_NOTICE_DAY (335) and no notice yet → email "your term ends on <date>", once.
 *   - day >= TERM_DAYS (365) → revoke the Pro grant (the same path as the admin Remove button)
 *     and mark the row `ended`, which also stops the zero-cost MCP calls.
 * A failed revoke leaves the row `approved` so tomorrow's run retries it, and the run returns 500
 * so `cron_job_runs.http_status` shows the failure. `?preview=1` reports what it would do.
 *
 * PAID PRO IS NEVER REMOVED (Reviewer B on #2084; owner rule: entitlements are the union of their
 * sources and paid access is never removed without the customer's instruction). The ambassador
 * grant and a paid Pro share the same gate, so before revoking, the job asks resolvePaidStatus
 * whether the account holds Pro from another source. If it does (a live paid or prepaid plan, a
 * trial, or complimentary access), the term still ends (the zero-cost calls stop) but the Pro gate
 * is left alone. If that answer is unknown, nothing is revoked or ended and tomorrow's run retries.
 *
 * ONLY THE TERM'S OWN GRANT IS REVOKED (Release Bay on #2084). Paid status says whether the shared gate is live,
 * not which grant keeps it live, so the job also reads the grant audit log (liveNonAmbassadorGrants): a staff,
 * manual, comp or paid grant still live since the last revoke keeps Pro. An unreadable log revokes nothing.
 *
 * A RE-APPROVAL DURING THE RUN WINS (Release Bay on #2084). The job re-reads the row before revoking and ends it
 * with an atomic compare-and-set on (status, decided_at). If a re-approval lands after the revoke, the CAS fails
 * and the job restores the ambassador grant it just removed.
 *
 * Registered as a `cron_jobs` row (dispatcher), not vercel.json:
 * supabase/migrations/20261116_ambassador_terms_cron.sql.
 */
import { randomUUID } from 'node:crypto';
import { NextRequest, NextResponse } from 'next/server';
import {
  clearPendingTermRevoke,
  endTermIfUnchanged,
  getAmbassador,
  isPendingTermRevokeStale,
  listAmbassadors,
  listPendingTermRevokes,
  markPendingTermRevokeRestoreAttempted,
  markTermNoticeSent,
  ownsPendingTermRevoke,
  recordPendingTermRevoke,
  termStatus,
  type PendingTermRevokePhase,
} from '@/lib/ambassadors/store';
import { sendTermEndingEmail } from '@/lib/ambassadors/emails';
import { AMBASSADOR_GRANT_NOTE, applyMemberGrant, liveNonAmbassadorGrants } from '@/lib/admin/member-grants';
import { hasValidCronSecret } from '@/lib/cron/cron-request-auth';
import { hasLiveProGrant, resolvePaidStatus, type PaidSource, type PaidStatus, type PaidStatusKind } from '@/lib/entitlements/paid-status';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
export const maxDuration = 120;

const ACTOR = 'ambassador-term-job';

/** Paid-status kinds that mean the account holds Pro from a source other than the ambassador grant. */
const KEEPS_PRO: ReadonlySet<PaidStatusKind> = new Set<PaidStatusKind>(['active_paid', 'prepaid', 'trial', 'complimentary']);
/**
 * The only sources that do NOT carry Pro. The headline `kind` collapses sources by precedence (a trial plus a
 * credit top-up reads `paid_credits`), so the job also keeps Pro whenever ANY other source is present
 * (Codex pre-check on #2084). Unlisted or future sources keep Pro: never remove access on a guess.
 */
const NON_PRO_SOURCES: ReadonlySet<PaidSource> = new Set<PaidSource>(['credit_purchase', 'promotional_credits', 'expired_subscription']);

function proFromAnotherSource(paid: PaidStatus): boolean {
  return KEEPS_PRO.has(paid.kind) || paid.sources.some((s) => !NON_PRO_SOURCES.has(s));
}

type ReconcileOutcome =
  | { status: 'restored'; error: null }
  | { status: 'not_approved'; error: null }
  | { status: 'same_term'; error: null }
  | { status: 'error'; error: string };

async function checkExternalProSources(email: string): Promise<{ ok: true; keepReasons: string[] } | { ok: false; error: string }> {
  const paid = await resolvePaidStatus(email);
  if (paid.kind === 'unknown') {
    return { ok: false, error: `${email}: paid status unknown (${paid.failures.join(', ') || 'unreadable'}), Pro not revoked` };
  }
  let otherGrants;
  try { otherGrants = await liveNonAmbassadorGrants(email); } catch (err) {
    return { ok: false, error: `${email}: ${(err as Error).message}, Pro not revoked` };
  }
  return {
    ok: true,
    keepReasons: [
      ...(proFromAnotherSource(paid) ? [`${paid.kind}: ${paid.sources.join(', ')}`] : []),
      ...otherGrants.map((g) => `${g.tier} grant ${g.grant_source || 'manual'} by ${g.actor_email || 'unknown'}`),
    ],
  };
}

/**
 * Compensate a renewal-recovery Pro restore that may have landed after a concurrent admin removal.
 * Always rechecks external Pro sources first (fail closed on unknown) so paid/staff Pro is never revoked.
 */
async function undoRestoreIfNoExternalPro(email: string): Promise<ReconcileOutcome> {
  const ext = await checkExternalProSources(email);
  if (!ext.ok) return { status: 'error', error: ext.error };
  if (ext.keepReasons.length > 0) return { status: 'not_approved', error: null };
  const undo = await applyMemberGrant({ targetEmail: email, actorEmail: ACTOR, tier: 'pro', action: 'revoke', sendWelcome: false, note: 'Ambassador removed during renewal recovery' });
  if (!undo.success) {
    return { status: 'error', error: `${email}: removed during renewal recovery and undo-revoke FAILED: ${undo.error || undo.message}` };
  }
  // Read back BOTH gates (KV + profile flag), matching the main revoke path: applyMemberGrant can return success
  // while a profile flag still grants Pro, so never clear the WAL marker until Pro is confirmed absent.
  let stillLive: boolean;
  try { stillLive = await hasLiveProGrant(email); } catch { stillLive = true; }
  if (stillLive) {
    return { status: 'error', error: `${email}: Pro still live after renewal-recovery undo-revoke (retrying next tick)` };
  }
  return { status: 'not_approved', error: null };
}

/**
 * After this run revoked Pro (or on a subsequent tick reconciling a write-ahead pending revoke), give the ambassador
 * grant back ONLY if the row now holds a NEWER approval (`status === 'approved'` and `decided_at !== selectedDecidedAt`).
 * Before granting Pro, persists durable phase `'restore_attempted'` on the WAL marker so that if an admin removes
 * the ambassador and the immediate check/undo fails (or the process crashes), the next tick STILL sees that a restore
 * may have landed, rechecks external Pro sources, and retries the compensating revoke instead of blindly clearing.
 */
async function restoreIfReapproved(
  email: string,
  selectedDecidedAt: string,
  runId: string,
  phase: PendingTermRevokePhase = 'revoke',
): Promise<ReconcileOutcome> {
  let current;
  try { current = await getAmbassador(email); } catch (err) {
    return { status: 'error', error: `${email}: Pro revoked and the row is unreadable; restore deferred to next tick: ${(err as Error).message}` };
  }
  if (!current || current.status !== 'approved') {
    if (phase === 'restore_attempted') return undoRestoreIfNoExternalPro(email);
    return { status: 'not_approved', error: null };
  }
  if (current.decided_at === selectedDecidedAt) return { status: 'same_term', error: null };
  if (phase !== 'restore_attempted') {
    try {
      const marked = await markPendingTermRevokeRestoreAttempted(email, runId);
      if (!marked) {
        return { status: 'error', error: `${email}: pending-revoke marker missing or superseded before restore; retry next tick` };
      }
    } catch (err) {
      return { status: 'error', error: `${email}: failed to persist restore recovery phase: ${(err as Error).message}` };
    }
  }
  const restore = await applyMemberGrant({ targetEmail: email, actorEmail: ACTOR, tier: 'pro', action: 'grant', sendWelcome: false, grantSource: 'comp', note: AMBASSADOR_GRANT_NOTE });
  if (!restore.success) {
    return { status: 'error', error: `${email}: re-approved during the run and the Pro restore FAILED: ${restore.error || restore.message}` };
  }
  // Re-read after restoring (Codex on #2084): if an admin removed the ambassador while our restore grant was in
  // flight, undo the restore ONLY after verifying no paid/staff Pro source is live (fail closed on unknown).
  let after;
  try { after = await getAmbassador(email); } catch (err) {
    return { status: 'error', error: `${email}: restored Pro after renewal, but post-restore read failed: ${(err as Error).message}` };
  }
  if (!after || after.status !== 'approved') {
    return undoRestoreIfNoExternalPro(email);
  }
  return { status: 'restored', error: null };
}

async function clearPendingOrRecordError(email: string, expectedRunId: string, errors: string[]): Promise<void> {
  try {
    await clearPendingTermRevoke(email, expectedRunId);
  } catch (err) {
    errors.push(`${email}: pending-revoke clear failed (will retry next tick): ${(err as Error).message}`);
  }
}

export async function GET(request: NextRequest) {
  if (!hasValidCronSecret(request)) {
    return NextResponse.json({ error: 'unauthorized' }, { status: 401 });
  }

  const preview = request.nextUrl.searchParams.get('preview') === '1';
  const now = new Date();
  let approved;
  try {
    approved = await listAmbassadors('approved');
  } catch (err) {
    return NextResponse.json({ success: false, message: (err as Error).message }, { status: 500 });
  }

  const noticed: string[] = [];
  const ended: string[] = [];
  const keptPro: string[] = [];
  const superseded: string[] = [];
  const restored: string[] = [];
  const errors: string[] = [];

  // Reconcile any interrupted term-revoke WAL markers BEFORE the day-365 loop (Reviewer B on #2084):
  // if a prior tick's final CAS threw during a KV outage while an admin concurrently renewed the ambassador,
  // the renewed row is no longer due below, so recovery must run here regardless of `termStatus`.
  // Any stale `phase: 'revoke'` marker whose expired term is still approved (`same_term`) is recorded here
  // so this tick can atomically reclaim it below without ever overwriting an in-flight `restore_attempted`
  // or another overlapping run's marker.
  const reclaimableRevokes = new Map<string, { runId: string; selectedDecidedAt: string }>();
  if (!preview) {
    let pendingRevokes;
    try {
      pendingRevokes = await listPendingTermRevokes();
    } catch (err) {
      return NextResponse.json({ success: false, message: (err as Error).message }, { status: 500 });
    }
    for (const pending of pendingRevokes) {
      if (!isPendingTermRevokeStale(pending, now.getTime())) {
        // Owner's lease is still live: do NOT restore, reclaim, or clear its marker while it may still be
        // revoking Pro (otherwise clearing the marker could strand an in-flight revoke after a renewal).
        errors.push(`${pending.email}: pending term-revoke still within active lease; deferring recovery`);
        continue;
      }
      const phase = pending.phase ?? 'revoke';
      const outcome = await restoreIfReapproved(pending.email, pending.selected_decided_at, pending.run_id, phase);
      if (outcome.status === 'restored') {
        restored.push(pending.email);
        await clearPendingOrRecordError(pending.email, pending.run_id, errors);
      } else if (outcome.status === 'not_approved') {
        await clearPendingOrRecordError(pending.email, pending.run_id, errors);
      } else if (outcome.status === 'error') {
        errors.push(outcome.error);
      } else if (outcome.status === 'same_term' && phase === 'revoke') {
        reclaimableRevokes.set(pending.email.trim().toLowerCase(), {
          runId: pending.run_id,
          selectedDecidedAt: pending.selected_decided_at,
        });
      }
      // status === 'same_term': stale revoke marker is reclaimable in the expiry loop below.
    }
  }

  for (const row of approved) {
    const t = termStatus(row.decided_at, now);
    if (!t || t.due === 'none') continue;

    if (t.due === 'end') {
      if (preview) { ended.push(row.email); continue; }
      const selectedDecidedAt = row.decided_at as string;
      // Re-read before touching access: a re-approval or removal since the list was read wins.
      let fresh;
      try { fresh = await getAmbassador(row.email); } catch (err) { errors.push(`${row.email}: ${(err as Error).message}`); continue; }
      if (!fresh || fresh.status !== 'approved' || fresh.decided_at !== selectedDecidedAt) { superseded.push(row.email); continue; }

      const ext = await checkExternalProSources(row.email);
      if (!ext.ok) { errors.push(ext.error); continue; }
      const keepReasons = ext.keepReasons;
      const keepsPro = keepReasons.length > 0;
      let revoked = false;
      const runId = randomUUID();
      let pendingRecorded = false;
      if (!keepsPro) {
        // Persist a write-ahead recovery marker keyed by this run's unique runId BEFORE revoking Pro.
        // If KV fails on the final CAS after revoke, this durable marker ensures the next tick reconciles a
        // concurrent renewal even though the renewed row is no longer at day 365, and an overlapping run
        // cannot clear this run's marker.
        try {
          const claimed = await recordPendingTermRevoke(
            row.email,
            selectedDecidedAt,
            runId,
            reclaimableRevokes.get(row.email.trim().toLowerCase()),
            now.getTime(),
          );
          if (!claimed) {
            errors.push(`${row.email}: pending term-revoke recovery already in progress; Pro not revoked`);
            continue;
          }
          pendingRecorded = true;
        } catch (err) {
          errors.push(`${row.email}: ${(err as Error).message}, Pro not revoked`);
          continue;
        }
        // Fence the entitlement mutation by current lease ownership (Reviewer B on #2084):
        // even if this run stalled past the lease and another tick reclaimed, closed the old term, and
        // cleared the marker before we resumed, verify we still own our (runId, selectedDecidedAt) revoke
        // lease right before touching Pro.
        let stillOwns: boolean;
        try {
          stillOwns = await ownsPendingTermRevoke(row.email, runId, selectedDecidedAt);
        } catch (err) {
          errors.push(`${row.email}: ${(err as Error).message}, Pro not revoked`);
          continue;
        }
        if (!stillOwns) {
          errors.push(`${row.email}: pending term-revoke ownership lost before revoke; Pro not revoked`);
          continue;
        }
        const grant = await applyMemberGrant({ targetEmail: row.email, actorEmail: ACTOR, tier: 'pro', action: 'revoke', sendWelcome: false, note: 'Ambassador twelve-month term ended' });
        if (!grant.success) {
          errors.push(`${row.email}: revoke failed: ${grant.error || grant.message}`);
          // A partial revoke may have removed one gate while a renewal landed; reconcile now, or leave WAL for retry.
          const outcome = await restoreIfReapproved(row.email, selectedDecidedAt, runId, 'revoke');
          if (outcome.status === 'restored') {
            restored.push(row.email);
            await clearPendingOrRecordError(row.email, runId, errors);
          } else if (outcome.status === 'not_approved') {
            await clearPendingOrRecordError(row.email, runId, errors);
          } else if (outcome.status === 'error') {
            errors.push(outcome.error);
          }
          continue;
        }
        revoked = true;
        // Read back BOTH gates (KV + profile flag). applyMemberGrant reports success when only the KV delete
        // landed, and a surviving profile flag still grants Pro; ending the term then would strand it forever
        // (Codex pre-check on #2084). Still live, or unreadable → leave the row approved for the next run.
        let stillLive: boolean;
        try { stillLive = await hasLiveProGrant(row.email); } catch { stillLive = true; }
        if (stillLive) {
          errors.push(`${row.email}: Pro still live after revoke, term not ended (retrying next run)`);
          // A renewal saved during the revoke would be skipped by every later run (its term is current), so
          // restore its grant now rather than wait for a CAS this path never reaches (Codex on #2084).
          const outcome = await restoreIfReapproved(row.email, selectedDecidedAt, runId, 'revoke');
          if (outcome.status === 'restored') {
            restored.push(row.email);
            await clearPendingOrRecordError(row.email, runId, errors);
          } else if (outcome.status === 'not_approved') {
            await clearPendingOrRecordError(row.email, runId, errors);
          } else if (outcome.status === 'error') {
            errors.push(outcome.error);
          }
          continue;
        }
      }
      try {
        const done = await endTermIfUnchanged(row.email, selectedDecidedAt, ACTOR, keepsPro ? `Twelve-month term ended; Pro kept (${keepReasons.join('; ')})` : 'Twelve-month term ended');
        if (!done) {
          superseded.push(row.email);
          if (revoked) {
            const outcome = await restoreIfReapproved(row.email, selectedDecidedAt, runId, 'revoke');
            if (outcome.status === 'restored') {
              restored.push(row.email);
              await clearPendingOrRecordError(row.email, runId, errors);
            } else if (outcome.status === 'not_approved') {
              await clearPendingOrRecordError(row.email, runId, errors);
            } else if (outcome.status === 'error') {
              errors.push(outcome.error);
            }
          }
          continue;
        }
        if (pendingRecorded) await clearPendingOrRecordError(row.email, runId, errors);
        ended.push(row.email);
        if (keepsPro) keptPro.push(row.email);
      } catch (err) {
        errors.push(`${row.email}: ${(err as Error).message}`);
        // Indeterminate CAS (Reviewer B on #2084): attempt immediate renewal reconciliation; if KV stays down or
        // restore fails, the WAL marker recorded before revoke remains so the next tick retries recovery.
        if (revoked) {
          const outcome = await restoreIfReapproved(row.email, selectedDecidedAt, runId, 'revoke');
          if (outcome.status === 'restored') {
            restored.push(row.email);
            superseded.push(row.email);
            await clearPendingOrRecordError(row.email, runId, errors);
          } else if (outcome.status === 'not_approved') {
            await clearPendingOrRecordError(row.email, runId, errors);
          } else if (outcome.status === 'error') {
            errors.push(outcome.error);
          }
        }
      }
      continue;
    }

    // due === 'notice'
    if (row.term_notice_sent_at) continue;
    if (preview) { noticed.push(row.email); continue; }
    const sent = await sendTermEndingEmail(row.email, row.name, t.endsAt);
    if (!sent) { errors.push(`${row.email}: term notice email not sent`); continue; }
    try {
      await markTermNoticeSent(row.email);
      noticed.push(row.email);
    } catch (err) {
      errors.push(`${row.email}: notice sent but not recorded: ${(err as Error).message}`);
    }
  }

  const body = {
    success: errors.length === 0,
    message: `${preview ? 'Preview: ' : ''}${approved.length} approved · ${noticed.length} term notices · ${ended.length} terms ended${restored.length ? ` · ${restored.length} restored` : ''}${errors.length ? ` · ${errors.length} errors` : ''}`,
    data: { preview, approved: approved.length, noticed, ended, keptPro, superseded, restored },
    errors: errors.length ? errors : undefined,
  };
  return NextResponse.json(body, { status: errors.length ? 500 : 200 });
}
