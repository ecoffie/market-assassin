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
import { NextRequest, NextResponse } from 'next/server';
import { endTermIfUnchanged, getAmbassador, listAmbassadors, markTermNoticeSent, termStatus } from '@/lib/ambassadors/store';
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

/**
 * After this run revoked Pro, give the ambassador grant back ONLY if the row now holds a NEWER approval (the
 * re-approval granted Pro before our revoke removed it). A removal, or another run that ended this term, gets
 * nothing back. Returns an error line, or null.
 */
async function restoreIfReapproved(email: string, selectedDecidedAt: string): Promise<string | null> {
  let current;
  try { current = await getAmbassador(email); } catch (err) {
    return `${email}: Pro revoked and the row is unreadable; restore not attempted: ${(err as Error).message}`;
  }
  if (!current || current.status !== 'approved' || current.decided_at === selectedDecidedAt) return null;
  const restore = await applyMemberGrant({ targetEmail: email, actorEmail: ACTOR, tier: 'pro', action: 'grant', sendWelcome: false, grantSource: 'comp', note: AMBASSADOR_GRANT_NOTE });
  return restore.success ? null : `${email}: re-approved during the run and the Pro restore FAILED: ${restore.error || restore.message}`;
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
  const errors: string[] = [];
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

      const paid = await resolvePaidStatus(row.email);
      if (paid.kind === 'unknown') {
        errors.push(`${row.email}: paid status unknown (${paid.failures.join(', ') || 'unreadable'}), Pro not revoked`);
        continue;
      }
      let otherGrants;
      try { otherGrants = await liveNonAmbassadorGrants(row.email); } catch (err) {
        errors.push(`${row.email}: ${(err as Error).message}, Pro not revoked`);
        continue;
      }
      const keepReasons = [
        ...(proFromAnotherSource(paid) ? [`${paid.kind}: ${paid.sources.join(', ')}`] : []),
        ...otherGrants.map((g) => `${g.tier} grant ${g.grant_source || 'manual'} by ${g.actor_email || 'unknown'}`),
      ];
      const keepsPro = keepReasons.length > 0;
      let revoked = false;
      if (!keepsPro) {
        const grant = await applyMemberGrant({ targetEmail: row.email, actorEmail: ACTOR, tier: 'pro', action: 'revoke', sendWelcome: false, note: 'Ambassador twelve-month term ended' });
        if (!grant.success) { errors.push(`${row.email}: revoke failed: ${grant.error || grant.message}`); continue; }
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
          const restoreErr = await restoreIfReapproved(row.email, selectedDecidedAt);
          if (restoreErr) errors.push(restoreErr);
          continue;
        }
      }
      try {
        const done = await endTermIfUnchanged(row.email, selectedDecidedAt, ACTOR, keepsPro ? `Twelve-month term ended; Pro kept (${keepReasons.join('; ')})` : 'Twelve-month term ended');
        if (!done) {
          superseded.push(row.email);
          if (revoked) {
            const restoreErr = await restoreIfReapproved(row.email, selectedDecidedAt);
            if (restoreErr) errors.push(restoreErr);
          }
          continue;
        }
        ended.push(row.email);
        if (keepsPro) keptPro.push(row.email);
      } catch (err) {
        errors.push(`${row.email}: ${(err as Error).message}`);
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
    message: `${preview ? 'Preview: ' : ''}${approved.length} approved · ${noticed.length} term notices · ${ended.length} terms ended${errors.length ? ` · ${errors.length} errors` : ''}`,
    data: { preview, approved: approved.length, noticed, ended, keptPro, superseded },
    errors: errors.length ? errors : undefined,
  };
  return NextResponse.json(body, { status: errors.length ? 500 : 200 });
}
