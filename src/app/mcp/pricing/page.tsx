/**
 * getmindy.ai/mcp/pricing — the MCP credit plans.
 *
 * Credit plans ONLY (Eric 2026-11-16): UnifiedPricing in mcpOnly mode — no app trial hero,
 * no Mindy App tab, no app cards. The app plans live on /pricing, which shows these credit
 * plans as a dropdown.
 *
 * Plan prices + Stripe payment links come from the public /api/mcp/catalog, with a
 * static fallback inside UnifiedPricing that MUST stay in sync with SUBSCRIPTION_PLANS
 * in src/lib/mcp/packages.ts (same fallback this page shipped before the redesign).
 */
import type { Metadata } from 'next';
import UnifiedPricing from '@/components/public-site/pricing/UnifiedPricing';
import { mcpPricingFaqs } from '@/components/public-site/pricing/faqs';
import { PRO_MONTHLY_CREDITS, TEAM_MONTHLY_CREDITS } from '@/lib/mcp/packages';
import { SIGNUP_CREDITS } from '@/lib/mcp/credits';
import { forecastsLabel } from '@/lib/marketing-stats';
import { listPublicMcpTools } from '@/lib/mcp/public-catalog';
import { workupCostFrom, type Tool } from '@/app/mcp/catalog-ui';

/**
 * Server-rendered tool list (name + credits only) from the public registry — the
 * SAME source /api/mcp/catalog serves (listPublicMcpTools → TOOL_CREDITS). Passing
 * it into the page lets every catalog-derived credit estimate (per-task cost,
 * work-up count, etc.) show the real value in the SSR HTML / pre-hydration flash,
 * instead of falling back to a blanket 1-credit-per-tool or hardcoded 30.
 */
function ssrTools(): Tool[] {
  return listPublicMcpTools().map((t) => {
    const fn = t.function as { name: string };
    return { name: fn.name, description: '', credits: (t._credits as number) ?? 0 };
  });
}

/** Work-up cost from the same registry (find_opportunities + incumbent + capable contractors). */
function ssrWorkupCost(): number {
  return workupCostFrom(ssrTools());
}

export const metadata: Metadata = {
  title: 'MCP Credit Pricing — Mindy for Claude, Cursor & any AI agent | Mindy',
  description:
    'Metered federal-contracting credits for any AI agent. Free signup credits, then Entry, Mid, Growth or Agency plans — charged only on successful calls.',
  alternates: { canonical: 'https://getmindy.ai/mcp/pricing' },
};

export default function McpPricingPage() {
  return (
    <UnifiedPricing
      initialTab="mcp"
      mcpOnly
      proCredits={PRO_MONTHLY_CREDITS}
      teamCredits={TEAM_MONTHLY_CREDITS}
      signupCredits={SIGNUP_CREDITS}
      forecastsLabel={forecastsLabel}
      initialTools={ssrTools()}
      initialWorkupCost={ssrWorkupCost()}
      faqs={mcpPricingFaqs({ signupCredits: SIGNUP_CREDITS, proCredits: PRO_MONTHLY_CREDITS, teamCredits: TEAM_MONTHLY_CREDITS })}
    />
  );
}
