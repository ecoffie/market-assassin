/**
 * Plan-card copy for a Team pool (pure; safe in client components). The numbers come from
 * /api/app/billing/subscriptions `teamPool` (src/lib/mcp/credit-account.ts). Only known numbers
 * are shown: an unknown allowance renders no line at all, never "0".
 */
export interface TeamPoolCopyInput {
  orgName: string;
  seats: number | null;
  /** Configured monthly allowance (before any promo multiplier). */
  monthlyCredits: number | null;
  /** This month's allowance as actually granted (e.g. doubled by the Mindy Day promo). */
  thisMonthCredits: number | null;
  balance: number | null;
}

/** "Monthly MCP credits: 3,000 a month, shared by your team across 2 seats." */
export function teamPoolCreditsLine(pool: TeamPoolCopyInput): string | null {
  const monthly = pool.thisMonthCredits ?? pool.monthlyCredits;
  if (!monthly) return null;
  const seats = pool.seats && pool.seats > 1 ? ` across ${pool.seats} seats` : '';
  const promo = pool.thisMonthCredits && pool.monthlyCredits && pool.thisMonthCredits > pool.monthlyCredits
    ? ` (includes your Mindy Day bonus; normally ${pool.monthlyCredits.toLocaleString('en-US')})`
    : '';
  return `Monthly MCP credits: ${monthly.toLocaleString('en-US')} a month, shared by your team${seats}${promo}.`;
}
