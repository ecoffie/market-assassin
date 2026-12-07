/**
 * Metered tool execution — the credit-aware wrapper the hosted MCP route calls.
 *
 * Phase 1 Slice 3. Wraps the transport-agnostic runMcpTool (Slice 2) with the
 * "debit on success only" flow:
 *   1. pre-check balance (priced tools) → reject empties BEFORE running (top-up msg)
 *   2. run the tool
 *   3. success → atomic debit; failure → debit 0
 * Every outcome writes a mcp_call_log row. Free tools (get_balance) skip billing.
 */
import { refundAmbassadorCall, reserveAmbassadorCall, type AmbassadorReservation } from '@/lib/ambassadors/store';
import { creditsFor, isMcpTool, isProprietaryTool, PROPRIETARY_TOOLS, runMcpTool, type McpToolContext } from './tool-registry';
import { getBalance, debitCredits, logCall, type CallStatus } from './credits';
import { isFreeDocumentContinuation } from './doc-continuation';
import { resolvePayer, debitResolvedPayer, isChargeable, getPoolBalance, type PayerResolution } from './payer';
import { alertDebitFailed } from './debit-failure-alert';
import { recordSearchAxes } from '@/lib/search-history';
import { AUTORECHARGE_SIGNAL_FLOOR } from './autorecharge';
import { mcpFlags } from './flags';
import { isProTool, isProForMcp } from './entitlements';
import { evaluateExtractionGuard } from './extraction-guard';
import { classifyBillingOutcome, creditsForOutcome, isBillable, preflightPaidInput } from './credit-integrity';
import type { UnrecognizedParam } from './unknown-params';
import { blockedOutcome, classifyCallOutcome, errorOutcome } from './call-outcome';
import { recordPaywallAttempt, paywallMessage, RESUME_BASE } from './paywall';
import {
  buildInsufficientCreditsRefusal,
  buildRequiresProRefusal,
  type CommercialRefusal,
} from './commercial-refusal';
import { neutralInsufficientCreditsMessage, NEUTRAL_REQUIRES_PRO_MESSAGE } from './chatgpt-refusals';
import { shadowEntitlement } from '@/lib/entitlements/shadow';

export interface MeteredContext extends McpToolContext {
  /** The verified key id, for the call log / ledger attribution. */
  apiKeyId?: string | null;
  /**
   * Which MCP surface the call arrived on. Absent = the Claude/general edge, whose
   * behaviour is unchanged. 'chatgpt' = the /chatgpt/mcp profile: billing is identical
   * (same payer resolution, same pre-check, same debit) but a refusal never saves a
   * purchase retry (recordPaywallAttempt) and never carries purchase copy or a
   * continue_url. Owner decision 2, tasks/chatgpt-plugin-path-a.md.
   */
  channel?: 'chatgpt';
  /** Argument names the transport received that the tool does not declare (never passed to it). */
  unrecognizedParams?: readonly UnrecognizedParam[];
}

export type MeteredError = {
  code: string;
  message: string;
  /** Machine-readable commercial gate — present for insufficient_credits / requires_pro. */
  commercial?: CommercialRefusal;
};

export interface PoolFunding { kind: 'pool'; orgId: string; orgName: string | null }

export type MeteredOutcome =
  // `needsRecharge` = the post-debit balance dipped under AUTORECHARGE_SIGNAL_FLOOR, so
  // the transport should fire maybeAutoRecharge() (post-response, via after()). It's just
  // a numeric signal here — the engine decides whether the user actually has it enabled.
  // `funding` = who paid (or would have paid): present only for a TEAM pool, so the
  // transport never shows a pooled caller a personal top-up link.
  | { ok: true; result: Record<string, unknown>; creditsCharged: number; balance: number | null; needsRecharge: boolean; funding?: PoolFunding }
  | { ok: false; error: MeteredError; creditsCharged: 0; balance?: number };

export async function runMeteredTool(
  name: string,
  args: Record<string, unknown>,
  ctx: MeteredContext,
): Promise<MeteredOutcome> {
  if (!isMcpTool(name)) {
    return { ok: false, error: { code: 'unknown_tool', message: `Unknown tool: ${name}` }, creditsCharged: 0 };
  }

  // Per-call price, decided before anything runs: equal to the tool's credit price except
  //   - a verified get_solicitation_documents continuation, which is free (doc-continuation.ts), and
  //   - an APPROVED Mindy Ambassador within their monthly cap (owner decisions 2026-11-12 "free
  //     Pro" and 2026-11-16 "max at 5,000"). Their covered calls run and are logged like anyone's,
  //     with 0 credits charged; past the cap they bill normally. Approval and the usage counter live
  //     in Vercel KV (src/lib/ambassadors/store.ts); any read error bills normally.
  const listPrice = creditsFor(name);
  const freeContinuation = isFreeDocumentContinuation(name, args, ctx.userEmail);
  // A call that is already free never counts against an ambassador's cap. A covered call RESERVES
  // its price on the month's counter now (atomic, so parallel calls cannot overshoot the cap) and
  // the reservation is refunded below unless the call ends as a successful free call
  // (Reviewer B on #2084).
  const reservation = freeContinuation ? null : await reserveAmbassadorCall(ctx.userEmail, listPrice);
  const usage = { keep: false };
  try {
    return await meterCall(name, args, ctx, { listPrice, cost: reservation || freeContinuation ? 0 : listPrice, reservation, usage });
  } finally {
    if (reservation && !usage.keep) await refundAmbassadorCall(reservation);
  }
}

async function meterCall(
  name: string,
  args: Record<string, unknown>,
  ctx: MeteredContext,
  pricing: { listPrice: number; cost: number; reservation: AmbassadorReservation | null; usage: { keep: boolean } },
): Promise<MeteredOutcome> {
  const { listPrice, cost, reservation, usage } = pricing;

  // Credit integrity — refuse a call that cannot perform its paid job BEFORE anything
  // else (tier gate, paywall capture, payer lookup): an invalid request is not a sale.
  const rejection = preflightPaidInput(name, args, ctx.unrecognizedParams);
  if (rejection) {
    await logCall({ userEmail: ctx.userEmail, toolName: name, status: 'rejected_invalid_input', creditsCharged: 0, apiKeyId: ctx.apiKeyId, channel: ctx.channel, outcome: blockedOutcome('invalid_input') });
    return { ok: false, error: { code: rejection.code, message: rejection.message }, creditsCharged: 0 };
  }

  // 0) Tier gate — Pro-only tools require a Pro subscription. Flag-gated (off by
  // default → zero behavior change). A denied call is NOT charged and does NOT throw:
  // the agent gets a clear `requires_pro` message it can relay, not a mid-run crash.
  // The `gated` log row is the upsell queue (who hit the wall = who to convert).
  if (mcpFlags.enforceTiers && isProTool(name)) {
    const pro = await isProForMcp(ctx.userEmail);
    shadowEntitlement({ route: `mcp/${name}`, capability: 'mcp.playbook', email: ctx.userEmail, identityVerified: true, currentAllow: pro });
    if (!pro) {
      await logCall({ userEmail: ctx.userEmail, toolName: name, status: 'gated', creditsCharged: 0, apiKeyId: ctx.apiKeyId, channel: ctx.channel, outcome: blockedOutcome('requires_pro') });
      // ChatGPT channel: no saved purchase retry, no purchase copy.
      const gatedAttemptId = ctx.channel === 'chatgpt'
        ? null
        : await recordPaywallAttempt({
          userEmail: ctx.userEmail,
          toolName: name,
          args,
          reason: 'requires_pro',
        });
      const continueUrl = gatedAttemptId ? `${RESUME_BASE}?attempt=${gatedAttemptId}` : null;
      const message = ctx.channel === 'chatgpt'
        ? NEUTRAL_REQUIRES_PRO_MESSAGE
        : paywallMessage({
          toolName: name,
          reason: 'requires_pro',
          attemptId: gatedAttemptId,
          userEmail: ctx.userEmail,
        });
      return {
        ok: false,
        error: {
          code: 'requires_pro',
          message,
          commercial: buildRequiresProRefusal({ toolName: name, message, continueUrl }),
        },
        creditsCharged: 0,
      };
    }
  }

  // 0.5) Extraction guard (Layers A+B) — protect the proprietary corpora from bulk
  // export. Runs ONLY when flagged on AND only for proprietary tools (zero cost/latency
  // otherwise). LOG-ONLY by default: a violation writes a `shadow_*` call-log row but the
  // call still runs, so we measure real impact before enforcing. With extractionEnforce
  // on, a violation is blocked with a clean, non-charged error (never a mid-run crash) —
  // same shape as the tier gate above.
  if (mcpFlags.extractionGuard && isProprietaryTool(name)) {
    const verdict = await evaluateExtractionGuard(ctx.userEmail, Array.from(PROPRIETARY_TOOLS));
    if (verdict) {
      const enforce = mcpFlags.extractionEnforce;
      await logCall({
        userEmail: ctx.userEmail,
        toolName: name,
        status: (enforce ? verdict.status : `shadow_${verdict.status}`) as CallStatus,
        creditsCharged: 0,
        apiKeyId: ctx.apiKeyId,
        channel: ctx.channel,
        // A shadow row is an annotation beside the real call's row (the call still runs
        // and logs its own outcome) — only an ENFORCED block is an outcome.
        ...(enforce ? { outcome: blockedOutcome(verdict.status) } : {}),
      });
      if (enforce) {
        return { ok: false, error: { code: verdict.code, message: verdict.message }, creditsCharged: 0 };
      }
      // log-only: fall through and run the call exactly as before.
    }
  }

  // ── WHO PAYS (PR 4A wiring) ────────────────────────────────────────────────
  // Resolved ONCE per call, before the pre-check, so the balance we gate on and the
  // balance we debit are the SAME payer. Resolving twice could gate on personal and
  // debit a pool (or vice versa) if membership changed mid-call.
  //
  // ⚠️ TODAY THIS ALWAYS RESOLVES `personal`: production has ZERO pools, and
  // `resolvePayer` only returns `pool` when an eligible org already HAS one. So this
  // wiring is observable-behaviour-neutral by construction — it puts the resolver in
  // the real call path so we can prove it is there, before PR 4B introduces money
  // into a pool. That ordering is deliberate: prove the seam, then fund it.
  //
  // A non-chargeable outcome (unavailable / pool_unavailable / selection_required)
  // must NOT fall through to a personal charge — that is the billing invariant this
  // resolver exists to enforce. It is surfaced as a refusal that charges nothing.
  const payer: PayerResolution = cost > 0
    ? await resolvePayer(ctx.userEmail)
    : { kind: 'personal' }; // free tools never bill; skip the lookup entirely.

  if (cost > 0 && !isChargeable(payer)) {
    await logCall({ userEmail: ctx.userEmail, toolName: name, status: 'failed', creditsCharged: 0, apiKeyId: ctx.apiKeyId, channel: ctx.channel, outcome: blockedOutcome('billing_account_unresolved') });
    return {
      ok: false,
      error: {
        code: 'billing_account_unresolved',
        message: payer.kind === 'selection_required'
          ? 'This account belongs to more than one Mindy team, so we could not tell which one to bill. Nothing was charged.'
          : 'We could not determine the billing account for this request. Nothing was charged.',
      },
      creditsCharged: 0,
    };
  }

  // 1) Pre-check — reject an empty balance before doing any work.
  if (cost > 0) {
    // Gate on the RESOLVED payer's balance. With no pools this is getBalance(), the
    // exact call this line made before.
    //
    // A balance READ failure is not a zero balance: refuse with billing_unavailable
    // (retryable, nothing run, nothing charged, no paywall attempt) instead of showing a
    // paying customer the "buy credits" refusal.
    let balance: number;
    try {
      balance = payer.kind === 'pool'
        ? await getPoolBalance(payer.poolId!)
        : await getBalance(ctx.userEmail);
    } catch (err) {
      console.error('[mcp/metered] balance read failed:', err instanceof Error ? err.message : err);
      await logCall({ userEmail: ctx.userEmail, toolName: name, status: 'failed', creditsCharged: 0, apiKeyId: ctx.apiKeyId, channel: ctx.channel, outcome: blockedOutcome('billing_unavailable') });
      return {
        ok: false,
        error: {
          code: 'billing_unavailable',
          message: 'We could not check your credit balance just now, so this request did not run. Nothing was charged. Please try again in a moment.',
        },
        creditsCharged: 0,
      };
    }
    if (balance < cost && payer.kind === 'pool') {
      // A pooled member's calls bill the TEAM pool, and nothing ever falls back to their
      // personal balance. So the personal paywall (buy credits for yourself) would sell
      // them credits this call can never use. Point them at the pool's owner instead.
      await logCall({ userEmail: ctx.userEmail, toolName: name, status: 'rejected_no_credits', creditsCharged: 0, apiKeyId: ctx.apiKeyId, channel: ctx.channel, outcome: blockedOutcome('insufficient_credits') });
      return {
        ok: false,
        error: {
          code: 'team_pool_insufficient_credits',
          message:
            `Your team's shared credits${payer.orgName ? ` (${payer.orgName})` : ''} are too low for this request ` +
            `(${cost} needed, ${balance} left). The pool refills at the start of next month; ask your team owner ` +
            'about adding credits. Nothing was charged.',
        },
        creditsCharged: 0,
        balance,
      };
    }
    if (balance < cost) {
      await logCall({ userEmail: ctx.userEmail, toolName: name, status: 'rejected_no_credits', creditsCharged: 0, apiKeyId: ctx.apiKeyId, channel: ctx.channel, outcome: blockedOutcome('insufficient_credits') });
      // Save the request so it can be run verbatim after they upgrade, and so
      // "wanted another report but did not buy" is countable rather than inferred.
      // ChatGPT channel: no saved purchase retry, no purchase copy (owner decision 2).
      const attemptId = ctx.channel === 'chatgpt'
        ? null
        : await recordPaywallAttempt({
          userEmail: ctx.userEmail,
          toolName: name,
          args,
          reason: 'insufficient_credits',
          creditsRequired: cost,
          balanceAtAttempt: balance,
        });
      const continueUrl = attemptId ? `${RESUME_BASE}?attempt=${attemptId}` : null;
      const message = ctx.channel === 'chatgpt' ? neutralInsufficientCreditsMessage(cost, balance) : paywallMessage({
        toolName: name,
        reason: 'insufficient_credits',
        creditsRequired: cost,
        balance,
        attemptId,
        // Threads the buyer into checkout so a purchase FROM THE CHAT credits
        // this account (via /mcp/continue → server-side session), not a wrong identity.
        userEmail: ctx.userEmail,
      });
      return {
        ok: false,
        error: {
          code: 'insufficient_credits',
          message,
          commercial: buildInsufficientCreditsRefusal({
            toolName: name,
            requiredCredits: cost,
            availableCredits: balance,
            message,
            continueUrl,
          }),
        },
        creditsCharged: 0,
        balance,
      };
    }
  }

  // 2) Run the tool.
  const startedAt = Date.now();
  let result: Record<string, unknown>;
  try {
    const run = await runMcpTool(name, args, ctx);
    result = run.result;
  } catch (err) {
    const latencyMs = Date.now() - startedAt;
    await logCall({ userEmail: ctx.userEmail, toolName: name, status: 'failed', creditsCharged: 0, latencyMs, apiKeyId: ctx.apiKeyId, channel: ctx.channel, outcome: errorOutcome() });
    return { ok: false, error: { code: 'tool_error', message: err instanceof Error ? err.message : String(err) }, creditsCharged: 0 };
  }
  const latencyMs = Date.now() - startedAt;

  // What the caller SEARCHED FOR (distinct from mcp_call_log, which records that a
  // tool ran and what it cost). One place covers every MCP search tool, because they
  // all pass through here. Fire-and-forget; a logging miss must not affect the call.
  recordMcpSearch(name, args, ctx.userEmail);

  // What the call actually produced, read from structured fields only (never from
  // "it didn't throw"). Computed once; written on every row below.
  const telemetry = classifyCallOutcome(result);

  // 3) Free tool or waived-price call → no billing. (Never trips auto-recharge.)
  // - Genuinely free tools (basePrice <= 0, e.g. get_balance): log 'failed' when degraded so status-based
  //   monitoring sees the outage (Codex on #2998).
  // - Priced tools waived to 0 (approved Ambassadors or free document continuations): log the same status as
  //   paid callers ('success' when billable, 'uncharged' when degraded+ungrounded / nonbillable) so Ambassador
  //   telemetry never skews 'failed' rates relative to other callers (#3074).
  if (cost <= 0) {
    const freeStatus: CallStatus = listPrice <= 0
      ? (telemetry.outcome === 'degraded' ? 'failed' : 'success')
      : (isBillable(classifyBillingOutcome(result)) ? 'success' : 'uncharged');
    // Only a successful free call keeps its ambassador reservation; degraded/non-billable exits refund it.
    if (freeStatus === 'success' && reservation) usage.keep = true;
    await logCall({ userEmail: ctx.userEmail, toolName: name, status: freeStatus, creditsCharged: 0, latencyMs, apiKeyId: ctx.apiKeyId, channel: ctx.channel, outcome: telemetry });
    return { ok: true, result, creditsCharged: 0, balance: null, needsRecharge: false };
  }

  // ── DO NOT CHARGE FOR A DEGRADED, EMPTY RESULT (DEFECT-7, Eric 2026-08-24) ──────────────
  // "If a paid tool fails because Mindy's upstream integration is degraded, I would not charge
  // the user for the failed lookup."
  //
  // The gap this closes: a tool that CATCHES its own upstream failure and returns
  // `_meta.degraded = true` RESOLVES normally, so the catch above never fires and the debit
  // ran anyway. Measured on lookup_sam_entity: every SAM key unusable → the user was charged
  // 5 credits for a result containing no entity at all.
  //
  // Deliberately NARROW — degraded AND ungrounded. A degraded call that still returned real
  // data (partial/stale but useful) is worth paying for; an honest "we found nothing because
  // WE were broken" is not. A genuine no-match (degraded=false, grounded=false) still bills:
  // "this company is not registered" is a real, useful answer that cost us a live call.
  // Logged as 'uncharged' — the existing CallStatus for exactly this (ran, deliberately not
  // billed), rather than inventing a new status the dashboards do not know how to read.
  // Credit integrity: the billing decision reads a STRUCTURED terminal state
  // (credit-integrity.ts) — DEFECT-7's degraded+ungrounded rule, plus a tool's explicit
  // `_meta.billing_outcome` (e.g. market-report `measurement_failure`, which can be
  // grounded on optional sections while the REQUIRED measurement failed). Nothing has
  // been debited yet, so a non-billable outcome is simply never charged — no refund.
  const billingOutcome = classifyBillingOutcome(result);
  if (!isBillable(billingOutcome)) {
    await logCall({ userEmail: ctx.userEmail, toolName: name, status: 'uncharged', creditsCharged: 0, latencyMs, apiKeyId: ctx.apiKeyId, channel: ctx.channel, outcome: telemetry });
    // Report the balance of the payer that WOULD have paid — a pooled member's personal
    // balance is not the number that governs their calls.
    // The result is already produced; a failed balance re-read must not discard it.
    // null = unknown (the transport omits the credit footer), never a fabricated 0.
    const payerBalance = await (payer.kind === 'pool' ? getPoolBalance(payer.poolId!) : getBalance(ctx.userEmail))
      .catch((err: unknown) => {
        console.error('[mcp/metered] post-call balance read failed:', err instanceof Error ? err.message : err);
        return null;
      });
    return { ok: true, result, creditsCharged: 0, balance: payerBalance, needsRecharge: false, funding: poolFunding(payer) };
  }

  // 3) Priced tool → debit the RESOLVED payer on success (atomic).
  // With zero pools this is byte-for-byte the previous `debitCredits` call. `charge` equals
  // `cost` except for a `billable_candidate` outcome, which bills the tool's reduced price
  // (CANDIDATE_CREDITS — e.g. capability_market_match 10 instead of 50).
  const charge = creditsForOutcome(name, billingOutcome, cost);
  // A failed DEBIT must not discard a result that already exists. If the RPC errors
  // (timeout, connection reset) the result is delivered, nothing is claimed as charged,
  // and the row is logged `uncharged` + error_code `debit_failed` so it can be
  // reconciled against mcp_credit_ledger (the RPC may have committed before the error;
  // the ledger is the source of truth for that). Without this the exception escaped,
  // the customer lost the finished result, and a retry re-ran the upstream work.
  let debit: Awaited<ReturnType<typeof debitResolvedPayer>>;
  try {
    debit = await debitResolvedPayer(
    ctx.userEmail, charge,
    // ChatGPT-originated personal debits are ATTRIBUTED (p_channel) so auto-recharge can
    // exclude them: a balance ChatGPT drained must never charge the user's card. Only the
    // 'chatgpt' channel adds the key — the Claude path's meta is unchanged.
    {
      reason: 'tool_call',
      toolName: name,
      apiKeyId: ctx.apiKeyId,
      ...(ctx.channel === 'chatgpt' ? { channel: 'chatgpt' as const } : {}),
    },
    payer,
  );
  } catch (err) {
    console.error('[mcp/metered] debit failed after tool success:', name, err instanceof Error ? err.message : err);
    // A debit outage would otherwise make every paid call free with no signal (Reviewer A, #1972): post a deduped ops
    // alert (one per tool per hour) so it is seen and reconciled. Never throws; bounded so the result is not held up.
    await alertDebitFailed({ toolName: name, error: err instanceof Error ? err.message : String(err), charge, payer: payer.kind, channel: ctx.channel ?? null });
    await logCall({ userEmail: ctx.userEmail, toolName: name, status: 'uncharged', creditsCharged: 0, latencyMs, apiKeyId: ctx.apiKeyId, channel: ctx.channel, outcome: { ...telemetry, errorCode: 'debit_failed' } });
    return { ok: true, result, creditsCharged: 0, balance: null, needsRecharge: false, funding: poolFunding(payer) };
  }
  // Auto-recharge is a PERSONAL card mandate. A low POOL must never trigger it: that
  // would charge an individual's card for their employer's shared allowance.
  const recharge = (bal: number) => debit.payer === 'personal' && bal < AUTORECHARGE_SIGNAL_FLOOR;
  if (debit.ok) {
    await logCall({ userEmail: ctx.userEmail, toolName: name, status: 'success', creditsCharged: charge, latencyMs, apiKeyId: ctx.apiKeyId, channel: ctx.channel, outcome: telemetry });
    return { ok: true, result, creditsCharged: charge, balance: debit.newBalance, needsRecharge: recharge(debit.newBalance), funding: poolFunding(payer) };
  }

  // Edge race: balance dropped below cost between pre-check and debit (concurrent
  // calls at a near-empty balance). The result is already produced — deliver it, but
  // charge 0 and mark it uncharged for reconciliation. Balance is never negative.
  await logCall({ userEmail: ctx.userEmail, toolName: name, status: 'uncharged', creditsCharged: 0, latencyMs, apiKeyId: ctx.apiKeyId, channel: ctx.channel, outcome: telemetry });
  return { ok: true, result, creditsCharged: 0, balance: debit.newBalance, needsRecharge: recharge(debit.newBalance), funding: poolFunding(payer) };
}

function poolFunding(payer: PayerResolution): PoolFunding | undefined {
  return payer.kind === 'pool' && payer.orgId ? { kind: 'pool', orgId: payer.orgId, orgName: payer.orgName ?? null } : undefined;
}

/**
 * Extract the search axes from an MCP tool's args and log them.
 *
 * Deliberately shallow: only the well-known arg names every search-ish tool shares.
 * Guessing at bespoke shapes would fill the table with noise, and this exists to
 * answer one question — which axes do customers actually search? — not to mirror
 * every tool's input.
 */
function recordMcpSearch(toolName: string, args: Record<string, unknown>, userEmail: string): void {
  const str = (v: unknown): string | undefined => {
    if (typeof v === 'string' && v.trim()) return v.trim();
    if (Array.isArray(v) && v.length) return v.filter((x) => typeof x === 'string').join(',') || undefined;
    return undefined;
  };
  const axes = {
    keyword: str(args.keyword) ?? str(args.keywords) ?? str(args.query) ?? str(args.q),
    naics: str(args.naics) ?? str(args.naics_codes),
    psc: str(args.psc) ?? str(args.psc_codes),
    agency: str(args.agency),
    company: str(args.company) ?? str(args.contractor) ?? str(args.recipient_name),
    set_aside: str(args.set_aside),
  };
  if (!Object.values(axes).some(Boolean)) return; // not a search-shaped call
  recordSearchAxes(userEmail, 'mcp', axes, { tool: toolName });
}
