/**
 * The signed-in user's plan + credit balance, for header chips and the pricing page.
 *
 * Tier logic mirrors /api/access/check (verifyMIAccess, promoted to 'pro' by resolveAccess trials).
 * Credits come from mcp_credit_balance. A failed read is `null` ("unknown"), never 0 — a missing row
 * is a real 0 (no credits yet).
 */
import { verifyMIAccess } from '@/lib/api-auth';
import { resolveAccess } from '@/lib/access/resolve-access';
import { getWriteClient } from '@/lib/supabase/server-clients';
import { resolvePayer } from '@/lib/mcp/payer';

export type PlanId = 'free' | 'pro' | 'team' | 'enterprise';

export const PLAN_LABEL: Record<PlanId, string> = {
  free: 'Free',
  pro: 'Pro',
  team: 'Team',
  enterprise: 'Enterprise',
};

/** "Team (2 seats)" when the Team seat count is known; the plain plan label otherwise. */
export function planLabelFor(plan: PlanId, seats: number | null | undefined): string {
  // tier-display-ok: plan label only.
  if (plan === 'team' && typeof seats === 'number' && seats > 1) return `${PLAN_LABEL.team} (${seats} seats)`;
  return PLAN_LABEL[plan];
}

export async function resolvePlan(email: string): Promise<PlanId> {
  const [access, resolved] = await Promise.all([verifyMIAccess(email, true), resolveAccess(email)]);
  let tier = access.tier;
  // tier-display-ok: plan chip + pricing label only, not a gate; promotes to Pro and never lowers Team/Enterprise.
  if (resolved.level === 'pro' && tier !== 'team' && tier !== 'enterprise') tier = 'pro';
  // A seat in an ACTIVE pooled Team subscription is Team, even when the user_profiles.access_team
  // flag was never written (invited members never get it; a buyer whose checkout flag write failed).
  // tier-display-ok: plan label only, not a gate; never lowers Enterprise.
  if (tier !== 'team' && tier !== 'enterprise' && await hasActiveTeamSeat(email)) tier = 'team';
  return tier === 'none' ? 'free' : tier;
}

/**
 * True when this person holds an explicit Team seat (team_owner / team_member) in an org whose
 * multi-seat subscription is active — i.e. their MCP calls bill a Team pool (resolvePayer).
 * A failed lookup is false: the plan label then falls back to the flags, as before.
 */
export async function hasActiveTeamSeat(email: string): Promise<boolean> {
  try {
    const payer = await resolvePayer(email);
    return payer.kind === 'pool' || payer.kind === 'selection_required' || payer.kind === 'pool_unavailable';
  } catch {
    return false;
  }
}

export async function readCreditBalance(email: string): Promise<number | null> {
  try {
    const { data, error } = await getWriteClient()
      .from('mcp_credit_balance')
      .select('balance')
      .eq('user_email', email.toLowerCase())
      .maybeSingle();
    if (error) return null;
    return typeof data?.balance === 'number' ? data.balance : 0;
  } catch {
    return null;
  }
}
