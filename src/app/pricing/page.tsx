/**
 * /pricing — Mindy pricing page.
 *
 * Target: replace the getmindy.ai/pricing 404 with a real conversion
 * surface. The wedge is honest pricing transparency — GovWin charges
 * $15K-$50K/yr because they sell to enterprise primes. Mindy is
 * $149/mo because we built for the 1-25 person small business that
 * never could afford enterprise market intel.
 *
 * Server component shell (metadata + JSON-LD). The visible page is SimplePricing:
 * Pro / Team / Enterprise, 14-day trial, no Free plan (Nov 2026). The credit-only
 * MCP plans keep the UnifiedPricing surface at /mcp/pricing.
 *
 * Schema: Organization @id is shared with the Mindy landing page so
 * Google consolidates brand entity. SoftwareApplication offers
 * exactly mirror the visible price cards. FAQPage mirrors the
 * visible FAQ. NO aggregateRating — adding fake reviews is a Google
 * penalty risk and we don't have real ones yet.
 */
import type { Metadata } from 'next';
import { isTeamSeatPricingEnabled } from '@/lib/public-site/team-seat-pricing';
import { teamSeatPlan } from '@/lib/billing/team-seat-plans';
import { siteShareImages } from '@/lib/seo/share-image';
import SimplePricing from '@/components/public-site/pricing/SimplePricing';
import PricingInAction from '@/components/public-site/pricing/PricingInAction';
import { appPricingFaqs } from '@/components/public-site/pricing/faqs';
// Server component, so the credit constants are imported directly — the same values
// /api/mcp/catalog serves as `tierCredits` and the grant cron actually pays out.
import { PRO_MONTHLY_CREDITS, SUBSCRIPTION_PLANS, TEAM_MONTHLY_CREDITS } from '@/lib/mcp/packages';
// Corpus counts come from ONE place — see the file header for why (they were hand-typed
// in 32 spots and every one understated the real table by 4.3x).
import { forecastsLabel } from '@/lib/marketing-stats';
import { mindyDayPromoLine } from '@/lib/billing/mindy-day-annual-promo';

// The Mindy Day promo line is a SERVER-side date check, so the page re-renders every 5 minutes
// (ISR) instead of freezing whatever was true at build time. The line therefore appears and
// disappears within 5 minutes of the window's edges (Nov 28 / Dec 6 00:00 New York).
export const revalidate = 300;

// Checkout links live in src/components/public-site/pricing/app-plan-links.ts.
// FAQ is mirrored in JSON-LD below — same list the page renders.
const faqs = appPricingFaqs({ proCredits: PRO_MONTHLY_CREDITS, teamCredits: TEAM_MONTHLY_CREDITS });

// Credit-only plans for the "Only need Mindy in your AI?" dropdown — the same ladder
// /mcp/pricing sells (Agency is not advertised there either).
const creditPlans = SUBSCRIPTION_PLANS.filter((p) => p.id !== 'agency').map((p) => ({
  id: p.id, label: p.label, credits: p.creditsPerMonth,
  monthlyUsd: p.monthly.usd, monthlyHref: p.monthly.checkoutUrl,
  annualPerMonthUsd: p.annual?.usdPerMonth ?? null, annualHref: p.annual?.checkoutUrl ?? null,
}));

// Team's entry price: the 2-user seat plan when the seat picker is on, else the old $499 Team.
const TEAM_FROM_USD = teamSeatPlan(2)?.monthlyUsd ?? 249;
const TEAM_LD_USD = isTeamSeatPricingEnabled() ? TEAM_FROM_USD : 499;

const PRICING_SHARE_TITLE = 'Mindy Pricing — Pro, Team and Enterprise. 14-day free trial.';
const PRICING_SHARE_DESCRIPTION =
  'Same federal market intelligence as the $15K/yr enterprise tools, at a price small business can actually pay.';

export const metadata: Metadata = {
  title: 'Pricing — Pro, Team and Enterprise | Mindy',
  // Search snippet follows what /pricing actually shows: with the Team seat picker on, Team starts
  // at $249/mo for 2 users and yearly is paid up front (no trial), so only Pro claims the trial.
  // "Save on yearly plans" stays true through the Mindy Day week (2 months free) and after (33%).
  description: isTeamSeatPricingEnabled()
    ? `Pro at $149/mo with a 14-day free trial. Team from $${TEAM_FROM_USD}/mo for 2 users. Save on yearly plans. GovWin runs $15K–$50K/yr.`
    : 'Pro at $149/mo, Team at $499/mo, both with a 14-day free trial. Save on yearly plans. GovWin runs $15K–$50K/yr.',
  alternates: {
    canonical: 'https://getmindy.ai/pricing',
  },
  keywords: [
    'mindy pricing',
    'federal market intelligence pricing',
    'govcon software pricing',
    'cheap govwin alternative',
    'small business federal contracting tools',
  ],
  openGraph: {
    title: PRICING_SHARE_TITLE,
    description: PRICING_SHARE_DESCRIPTION,
    type: 'website',
    url: 'https://getmindy.ai/pricing',
    images: siteShareImages(),
  },
  // Own X card: without it the page inherits the root layout's "Meet Mindy." title.
  twitter: {
    card: 'summary_large_image',
    title: PRICING_SHARE_TITLE,
    description: PRICING_SHARE_DESCRIPTION,
    images: siteShareImages(),
  },
};

export default function PricingPage() {
  const promoLine = mindyDayPromoLine(new Date(), { proCredits: PRO_MONTHLY_CREDITS, teamCredits: TEAM_MONTHLY_CREDITS });
  // JSON-LD graph. Organization @id matches the landing + comparison
  // pages so Google consolidates brand entity. SoftwareApplication
  // offers mirror the visible price cards (Pro, Team; Enterprise is quote-only).
  // FAQPage mirrors the visible FAQ. No aggregateRating — penalty risk.
  const jsonLd = {
    '@context': 'https://schema.org',
    '@graph': [
      {
        '@type': 'Organization',
        '@id': 'https://getmindy.ai/#organization',
        name: 'Mindy',
        alternateName: 'Mindy AI',
        url: 'https://getmindy.ai',
        logo: 'https://getmindy.ai/icon.png',
        description: 'AI-powered federal market intelligence for small business contractors.',
        email: 'admin@getmindy.ai',
        sameAs: ['https://govcongiants.org'],
      },
      {
        '@type': 'SoftwareApplication',
        '@id': 'https://getmindy.ai/#software',
        name: 'Mindy',
        applicationCategory: 'BusinessApplication',
        operatingSystem: 'Web',
        description:
          `Federal market intelligence platform for small business contractors. Daily opportunity briefings, recompete alerts, competitor tracking, and ${forecastsLabel} agency forecasts.`,
        offers: [
          {
            '@type': 'Offer',
            name: 'Pro',
            price: '149',
            priceCurrency: 'USD',
            priceSpecification: {
              '@type': 'UnitPriceSpecification',
              price: '149',
              priceCurrency: 'USD',
              unitCode: 'MON',
            },
          },
          {
            '@type': 'Offer',
            name: 'Team',
            price: String(TEAM_LD_USD),
            priceCurrency: 'USD',
            priceSpecification: {
              '@type': 'UnitPriceSpecification',
              price: String(TEAM_LD_USD),
              priceCurrency: 'USD',
              unitCode: 'MON',
            },
          },
        ],
      },
      {
        '@type': 'FAQPage',
        '@id': 'https://getmindy.ai/pricing#faq',
        mainEntity: faqs.map((f) => ({
          '@type': 'Question',
          name: f.q,
          acceptedAnswer: { '@type': 'Answer', text: f.a },
        })),
      },
    ],
  };

  return (
    <>
      <script
        type="application/ld+json"
        dangerouslySetInnerHTML={{ __html: JSON.stringify(jsonLd) }}
      />
      <SimplePricing proCredits={PRO_MONTHLY_CREDITS} teamCredits={TEAM_MONTHLY_CREDITS} forecastsLabel={forecastsLabel} faqs={faqs} creditPlans={creditPlans} promoLine={promoLine} />
      <PricingInAction />
    </>
  );
}
