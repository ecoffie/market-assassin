/**
 * /contractors/[slug] — federal contractor profile page.
 *
 * Backed by BigQuery `usaspending.recipients` (~317K contractors) with
 * a fallback to the legacy `contractors.json` (~2,768 hand-curated
 * entries) for any slug that doesn't resolve in BQ.
 *
 * SEO model:
 *   - Canonical: https://getmindy.ai/contractors/<slug>
 *   - Schema: Organization (the contractor) + BreadcrumbList
 *   - All sections render server-side, no client JS needed
 *   - Free, no paywall directives. The full award table is the entire
 *     point of ranking for "<contractor> federal contracts".
 *
 * Rendering strategy:
 *   - Top 1,000 contractors by total_obligated → prerendered at build
 *     (covers ~80% of crawl traffic)
 *   - Rest → ISR on first request, revalidate every 7 days
 */
import type { Metadata } from 'next';
import MeetMindyStrip from '@/components/MeetMindyStrip';
import MemberAwareCta from '@/components/MemberAwareCta';
import BackToAppHeader from '@/components/BackToAppHeader';
import Link from 'next/link';
import { notFound, permanentRedirect } from 'next/navigation';
import {
  getYearlyTotalsForRecipient,
  getYearlyByAgencyForRecipient,
  getTopAgenciesForRecipient,
  getTopNaicsForRecipient,
  getRecentAwardsForRecipient,
  getExecutivesForRecipient,
  getSimilarRecipients,
  recipientSlug,
} from '@/lib/bigquery/recipients';
import { ContractorAnalytics } from '@/components/contractors/ContractorAnalytics';
import { AGENCIES_SEO } from '@/data/agencies-seo';
import { recordWarmMiss } from '@/lib/seo/served-slugs';
import { resolveContractorForPage, profileSectionState } from '@/lib/seo/contractor-page-data';
import { coreSectionsUnavailable } from '@/lib/seo/contractor-resolve';
import { SeoTemporarilyUnavailableError, takeSeoColdBudget } from '@/lib/seo/seo-unavailable';
import {
  getSubawardsPaidOutSummary,
  getSubawardsReceivedSummary,
  getTopSubawardeesForPrime,
  getTopPrimesForSubawardee,
} from '@/lib/bigquery/subawards';
import { formatCompanyName as fmtCompanyName } from '@/lib/format-name';
import { formatMoneyCompact as fmtMoney } from '@/lib/format-money';
import { awardHref, servableAwardIds } from '@/lib/seo/award-links';
import { getExpiringRecompetesForUeis } from '@/lib/seo/recompetes';
import { googleRobots } from '@/lib/seo/index-list';
import { endingSoon, loadContractorFacts } from '@/lib/seo/contractor-facts';
import { getUpcomingWork, stillOpen } from '@/lib/seo/contractor-upcoming';
import { EndingContracts, factDate, RecordSections, UpcomingSections } from '@/components/contractors/ContractorFactSections';
import { buildContractorSummary } from '@/lib/seo/contractor-summary';

const SITE_URL = 'https://getmindy.ai';

// ISR-only model. We don't prerender any contractor at build time
// because:
//   1. BQ has 317K recipients — prerendering even the top 1K = 6K BQ
//      jobs at build, slow + costly
//   2. ISR caches at the edge after the first request, so Googlebot
//      and real users get the same cached HTML
//   3. KV cache on the data layer (7-day TTL) absorbs cold-start cost
//
// generateStaticParams returns empty array → all routes render on demand
// the first time Googlebot or a user requests them.
export const revalidate = 604800; // 7 days
export const dynamicParams = true;

export async function generateStaticParams() {
  return [];
}


function fmtDate(value: string | null | undefined): string {
  if (!value) return 'Unknown';
  const d = new Date(value);
  if (Number.isNaN(d.getTime())) return 'Unknown';
  return d.toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' });
}


interface PageProps {
  params: Promise<{ slug: string }>;
}

/**
 * Agencies that have a real `/agencies/[slug]` landing page (~49 of them).
 * Built once at module load; mirrors the same gate in `/naics/[code]`.
 */
const LINKABLE_AGENCIES = new Set(AGENCIES_SEO.map((a) => a.slug));

function agencySlug(name: string): string {
  return name
    .toLowerCase()
    .replace(/&/g, ' and ')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 120);
}

export async function generateMetadata({ params }: PageProps): Promise<Metadata> {
  const { slug } = await params;
  // Same memoized resolution as the page body (one budget unit per request at most), so
  // the <head> can never disagree with the body. Unavailable → the page body throws the 5xx.
  const resolution = await resolveContractorForPage(slug);
  if (resolution.kind !== 'found') {
    return { title: 'Contractor Not Found | Mindy' };
  }
  const recipient = resolution.recipient;
  const displayName = fmtCompanyName(recipient.rollup_name);
  // Front-load the total-obligated figure: it's the distinctive hook that sets
  // a Mindy data page apart from the company's own site / Wikipedia in the SERP
  // and lifts CTR on page-1 impressions. Fall back to generic copy at $0.
  const totalObligated = Number(recipient.total_obligated || 0);
  const title =
    totalObligated > 0
      ? `${displayName} — ${fmtMoney(totalObligated)} in Federal Contracts | Mindy`
      : `${displayName} — Federal Contract Awards & History | Mindy`;
  const description = `${displayName} federal contracting profile: ${fmtMoney(recipient.total_obligated)} across ${Number(recipient.award_count || 0).toLocaleString()} awards from ${Number(recipient.distinct_agency_count || 0)} agencies. UEI, NAICS, recent contracts, year-over-year trends.`;

  // Canonical always points at the rollup's own slug, even when this page
  // was reached via a sibling-UEI slug (which 308s before render anyway).
  return {
    title,
    description,
    // Held from Google only unless the index list names this contractor (src/lib/seo/index-list.ts).
    robots: googleRobots(`/contractors/${recipient.canonical_slug}`),
    alternates: { canonical: `${SITE_URL}/contractors/${recipient.canonical_slug}` },
    openGraph: {
      title,
      description,
      url: `${SITE_URL}/contractors/${recipient.canonical_slug}`,
      type: 'profile',
      siteName: 'Mindy',
    },
    twitter: {
      card: 'summary_large_image',
      title,
      description,
    },
  };
}

export default async function ContractorPage({ params }: PageProps) {
  const { slug } = await params;
  // found / redirect / confirmed-not-found / temporarily-unavailable. A cold cache is
  // NEVER a 404 any more: that is what 404'd valid contractors through July 2026 and let
  // ISR hold each false 404 for 7 days. See src/lib/seo/contractor-resolve.ts.
  const resolution = await resolveContractorForPage(slug);
  if (resolution.kind === 'redirect') permanentRedirect(`/contractors/${resolution.slug}`);
  if (resolution.kind === 'not_found') notFound();
  if (resolution.kind === 'unavailable') throw new SeoTemporarilyUnavailableError(`profile ${slug}: ${resolution.reason}`);
  const recipient = resolution.recipient;
  let needsLiveBq = resolution.liveBq;

  // Same-name orphan that resolved to a higher-spend rollup with a different
  // canonical slug → consolidate onto the canonical parent URL.
  if (recipient.canonical_slug !== slug) {
    permanentRedirect(`/contractors/${recipient.canonical_slug}`);
  }

  const displayName = fmtCompanyName(recipient.rollup_name);
  // Parent rollup: every awards query filters by the org's whole UEI set;
  // cache keys use the stable rollup_uei. Subaward queries stay keyed on the
  // canonical rollup UEI (subaward prime/sub linkage is per-UEI and doesn't
  // map cleanly to the parent set — a separate rollup if/when needed).
  const ueis = recipient.child_ueis;
  const rollupUei = recipient.rollup_uei;

  // Fetch sub-sections in parallel — independent queries
  const loadSections = (live: boolean) =>
    Promise.all([
      getYearlyTotalsForRecipient(ueis, rollupUei, live),
      getYearlyByAgencyForRecipient(ueis, rollupUei, live),
      getTopAgenciesForRecipient(ueis, rollupUei, 10, live),
      getTopNaicsForRecipient(ueis, rollupUei, 25, live), // wider NAICS set for treemap (more visual diversity than agencies)
      getTopNaicsForRecipient(ueis, rollupUei, 10, live),
      getRecentAwardsForRecipient(ueis, rollupUei, 25, live),
      getExecutivesForRecipient(ueis, rollupUei),
      getSubawardsPaidOutSummary(rollupUei),
      getSubawardsReceivedSummary(rollupUei),
    ] as const);
  // A listed contractor's award sections come from its stored facts (contractor-facts.ts): a cold cache
  // cannot empty them, and no request for the page can start a BigQuery job.
  const facts = await loadContractorFacts(recipient.canonical_slug);
  let sections = await loadSections(needsLiveBq);
  // Warm identity over cold sections renders a header above empty panels: a Soft 404.
  // Fill the core sections from BigQuery under the daily budget, or answer 5xx + queue a warm.
  let core = profileSectionState(rollupUei, sections[5].length, sections[0].length);
  if (!facts && coreSectionsUnavailable(core.recent, core.yearly) && !needsLiveBq) {
    if (!(await takeSeoColdBudget('contractor', new Date(), slug))) {
      await recordWarmMiss(slug);
      throw new SeoTemporarilyUnavailableError(`profile ${slug}: sections cold, budget exhausted`);
    }
    needsLiveBq = true;
    sections = await loadSections(true);
    core = profileSectionState(rollupUei, sections[5].length, sections[0].length);
  }
  if (!facts && coreSectionsUnavailable(core.recent, core.yearly)) {
    await recordWarmMiss(slug);
    throw new SeoTemporarilyUnavailableError(`profile ${slug}: core sections unavailable`);
  }
  const [, , , , , , executives, subPaidOutSummary, subReceivedSummary] = sections;
  const yearly = facts?.yearly ?? sections[0];
  const yearlyByAgency = facts?.yearlyByAgency ?? sections[1];
  const topAgencies = facts?.topAgencies ?? sections[2];
  const treemapNaics: Array<{ naics_code: string; naics_description: string; total_amount: number; award_count?: number }> = facts?.topNaics ?? sections[3];
  const topNaics: typeof treemapNaics = facts?.topNaics.slice(0, 10) ?? sections[4];
  const recentAwards = facts?.recentAwards.length ? facts.recentAwards : sections[5];

  // If the contractor has any subaward activity (in either direction),
  // fetch the top partners. We do this conditionally because most
  // contractors have neither — no point burning BQ on empty queries.
  const [topSubawardees, topPrimes] = await Promise.all([
    subPaidOutSummary ? getTopSubawardeesForPrime(rollupUei, 15) : Promise.resolve([]),
    subReceivedSummary ? getTopPrimesForSubawardee(rollupUei, 15) : Promise.resolve([]),
  ]);

  // Related contractors (same top NAICS, exclude this org's whole UEI set).
  // Fall back to empty array if recipient has no NAICS history.
  const topNaicsCode = topNaics[0]?.naics_code;
  const related = topNaicsCode
    ? await getSimilarRecipients(ueis, rollupUei, topNaicsCode, 8)
    : [];
  // Link a row to its award page only when that page can serve (see src/lib/seo/award-links.ts).
  // "Contracts expiring soon": Supabase only (a public page must never trigger BigQuery), scoped to
  // this org's whole UEI set IN the query. null = the read failed -> the block is omitted (logged),
  // never rendered as "0 expiring".
  const now = new Date();
  const today = now.toISOString().slice(0, 10);
  const [servableAwards, expiringNow, upcomingNow] = await Promise.all([
    servableAwardIds(recentAwards.map((a) => a.award_id)),
    getExpiringRecompetesForUeis(ueis, 10, now),
    facts ? getUpcomingWork(facts.ranks, now) : null,
  ]);
  // Listed pages fall back to the stored copy, dated, when the live read fails.
  const expiring = facts ? endingSoon(expiringNow ?? facts.expiring, today) : expiringNow;
  const upcoming = facts ? (upcomingNow ?? stillOpen(facts.upcoming, today)) : null;

  const summary = buildContractorSummary({
    name: displayName,
    city: recipient.city,
    state: recipient.state,
    totalObligated: Number(recipient.total_obligated),
    awardCount: Number(recipient.award_count),
    agencyCount: Number(recipient.distinct_agency_count),
    yearly: yearly.map((y) => ({ fiscal_year: Number(y.fiscal_year), total_obligated: Number(y.total_obligated) })),
    topAgencies: topAgencies.map((a) => ({ awarding_agency: a.awarding_agency, total_amount: Number(a.total_amount), pct_of_total: Number(a.pct_of_total) })),
    topNaics: topNaics.map((n) => ({ naics_code: n.naics_code, naics_description: n.naics_description, total_amount: Number(n.total_amount), award_count: n.award_count == null ? null : Number(n.award_count) })),
    expiring: expiring ? expiring.map((e) => ({ end: e.end, agency: e.agency })) : null,
    expiringLimit: 10,
  });

  // JSON-LD: Organization + BreadcrumbList. NO `isAccessibleForFree:
  // false` directive — that signal told Google "skip ranking this".
  // The content here IS free. Public sales history is, by definition,
  // public.
  const jsonLd = {
    '@context': 'https://schema.org',
    '@graph': [
      {
        '@type': 'Organization',
        '@id': `${SITE_URL}/contractors/${recipient.canonical_slug}#org`,
        name: displayName,
        identifier: [
          { '@type': 'PropertyValue', propertyID: 'UEI', value: rollupUei },
          ...(recipient.cage_code
            ? [{ '@type': 'PropertyValue', propertyID: 'CAGE', value: recipient.cage_code }]
            : []),
        ],
        ...(recipient.address || recipient.city
          ? {
              address: {
                '@type': 'PostalAddress',
                streetAddress: recipient.address || undefined,
                addressLocality: recipient.city || undefined,
                addressRegion: recipient.state || undefined,
                postalCode: recipient.zip || undefined,
                addressCountry: recipient.country || undefined,
              },
            }
          : {}),
        url: `${SITE_URL}/contractors/${recipient.canonical_slug}`,
      },
      {
        '@type': 'BreadcrumbList',
        itemListElement: [
          { '@type': 'ListItem', position: 1, name: 'Home', item: SITE_URL },
          { '@type': 'ListItem', position: 2, name: 'Contractors', item: `${SITE_URL}/contractors` },
          { '@type': 'ListItem', position: 3, name: displayName, item: `${SITE_URL}/contractors/${recipient.canonical_slug}` },
        ],
      },
    ],
  };

  return (
    <main className="bg-(--mp-paper) text-(--mp-ink)">
      <BackToAppHeader slug={recipient.canonical_slug} company={displayName} />
      <MeetMindyStrip variant="banner" appearance="public" />
      <script
        type="application/ld+json"
        dangerouslySetInnerHTML={{ __html: JSON.stringify(jsonLd) }}
      />

      {/* Breadcrumb */}
      <div className="mx-auto max-w-6xl px-6 pt-6 text-sm text-(--mp-muted)">
        <Link href="/" className="hover:text-(--mp-navy-hover)">Home</Link>
        <span className="mx-2">/</span>
        <Link href="/contractors" className="hover:text-(--mp-navy-hover)">Contractors</Link>
        <span className="mx-2">/</span>
        <span className="text-(--mp-body)">{displayName}</span>
      </div>

      {/* Hero */}
      <section className="mx-auto max-w-6xl px-6 pt-6 pb-10">
        <p className="text-xs font-semibold uppercase tracking-[0.2em] text-(--mp-navy)">
          Federal Contractor Profile
        </p>
        <h1 className="mt-3 text-4xl md:text-5xl font-bold tracking-tight font-(family-name:--mp-font-serif)">
          {displayName}
        </h1>
        <p className="mt-4 max-w-3xl text-lg text-(--mp-body)">
          Federal contracting record: {fmtMoney(recipient.total_obligated)} obligated across{' '}
          {Number(recipient.award_count || 0).toLocaleString()} awards from {Number(recipient.distinct_agency_count || 0)} agencies, FY{' '}
          {(yearly[0]?.fiscal_year ?? 2016)}–{(yearly[yearly.length - 1]?.fiscal_year ?? new Date().getFullYear())}.
        </p>

        {/* Identity stats */}
        <div className="mt-8 grid grid-cols-1 gap-4 md:grid-cols-4">
          <Stat label="Total Obligated" value={fmtMoney(recipient.total_obligated)} highlight />
          <Stat label="Award Records" value={Number(recipient.award_count || 0).toLocaleString()} />
          <Stat label="Agencies Served" value={Number(recipient.distinct_agency_count || 0).toString()} />
          <Stat label="NAICS Codes" value={Number(recipient.distinct_naics_count || 0).toString()} />
        </div>
      </section>

      {/* At a glance — sentences computed from this company's own figures
          (src/lib/seo/contractor-summary.ts). Each sentence is omitted when its data is missing. */}
      {summary.length > 0 && (
        <section className="mx-auto max-w-6xl px-6 pb-8" aria-labelledby="at-a-glance">
          <h2 id="at-a-glance" className="text-xl font-semibold font-(family-name:--mp-font-serif)">
            {displayName} at a glance
          </h2>
          <div className="mt-3 max-w-3xl space-y-2 text-base leading-relaxed text-(--mp-body)">
            {summary.map((line) => (
              <p key={line}>{line}</p>
            ))}
          </div>
        </section>
      )}

      {/* Tab nav — links to sub-pages */}
      <div className="mx-auto max-w-6xl px-6">
        <div className="flex gap-1 border-b border-(--mp-line) overflow-x-auto">
          <span className="px-4 py-3 text-sm font-medium whitespace-nowrap border-b-2 border-(--mp-navy) text-(--mp-ink)">
            Overview
          </span>
          <Link
            href={`/contractors/${slug}/contracts`}
            className="px-4 py-3 text-sm font-medium whitespace-nowrap border-b-2 border-transparent text-(--mp-muted) hover:text-(--mp-ink) hover:border-(--mp-line) transition-colors"
          >
            Contracts
          </Link>
          <Link
            href={`/contractors/${slug}/agencies`}
            className="px-4 py-3 text-sm font-medium whitespace-nowrap border-b-2 border-transparent text-(--mp-muted) hover:text-(--mp-ink) hover:border-(--mp-line) transition-colors"
          >
            Agencies
          </Link>
          <Link
            href={`/contractors/${slug}/naics`}
            className="px-4 py-3 text-sm font-medium whitespace-nowrap border-b-2 border-transparent text-(--mp-muted) hover:text-(--mp-ink) hover:border-(--mp-line) transition-colors"
          >
            NAICS
          </Link>
        </div>
      </div>

      {/* Company Profile */}
      <section className="mx-auto max-w-6xl px-6 pb-10">
        <h2 className="text-2xl font-bold mb-4 font-(family-name:--mp-font-serif)">Company Profile</h2>
        <div className="rounded-lg border border-(--mp-line) bg-(--mp-surface) p-6 grid grid-cols-1 gap-4 md:grid-cols-2">
          <Field label="Parent UEI (Unique Entity Identifier)" value={rollupUei} mono />
          {recipient.cage_code && <Field label="CAGE Code" value={recipient.cage_code} mono />}
          {recipient.child_count > 1 && (
            <Field
              label="Registered Entities (UEIs)"
              value={`${recipient.child_count.toLocaleString()} under this organization`}
            />
          )}
          {(recipient.address || recipient.city) && (
            <Field
              label="Address"
              value={[recipient.address, recipient.city, recipient.state, recipient.zip].filter(Boolean).join(', ')}
            />
          )}
          <Field label="First Federal Award" value={fmtDate(recipient.first_action_date)} />
          <Field label="Most Recent Award" value={fmtDate(recipient.last_action_date)} />
        </div>
      </section>

      {facts && <RecordSections facts={facts} />}

      {/* Year over Year + Drilldown + Treemap */}
      <section className="mx-auto max-w-6xl px-6 pb-10">
        <h2 className="text-2xl font-bold mb-1 font-(family-name:--mp-font-serif)">Federal Sales Analytics</h2>
        <p className="text-sm text-(--mp-muted) mb-4">
          Toggle between trend, agency drilldown, and treemap. Use the period selector to focus the time window.
        </p>
        <div className="rounded-lg border border-(--mp-line) bg-(--mp-surface) p-6">
          <ContractorAnalytics
            yearly={yearly.map((y) => ({
              fiscal_year: Number(y.fiscal_year),
              total_obligated: Number(y.total_obligated),
              award_count: Number(y.award_count),
            }))}
            yearlyByAgency={yearlyByAgency.map((r) => ({
              fiscal_year: Number(r.fiscal_year),
              awarding_agency: r.awarding_agency,
              total_amount: Number(r.total_amount),
              award_count: Number(r.award_count),
            }))}
            treemapNaics={treemapNaics.map((n) => ({
              naics_code: n.naics_code,
              naics_description: n.naics_description,
              total_amount: Number(n.total_amount),
              award_count: n.award_count == null ? null : Number(n.award_count),
            }))}
          />
        </div>
      </section>

      {/* Top Agencies + Top NAICS */}
      <section className="mx-auto max-w-6xl px-6 pb-10 grid grid-cols-1 gap-6 md:grid-cols-2">
        <div className="rounded-lg border border-(--mp-line) bg-(--mp-surface) p-6">
          <h2 className="text-xl font-bold mb-4 font-(family-name:--mp-font-serif)">Top Federal Agencies</h2>
          {topAgencies.length === 0 ? (
            <p className="text-(--mp-muted) text-sm">No agency data.</p>
          ) : (
            <ul className="space-y-3">
              {topAgencies.map((a) => (
                <li key={a.awarding_agency} className="flex items-center justify-between gap-4">
                  <div className="min-w-0">
                    {/* Link out to the agency's own landing page when one exists.
                        Until 2026-09-21 this rendered as plain text, so a contractor
                        page linked to nothing but its own tabs and the hub — 5 internal
                        links total. With no path between clusters there was nothing for
                        crawl equity to travel along, and Google parked the whole surface
                        under "Crawled - currently not indexed". */}
                    {LINKABLE_AGENCIES.has(agencySlug(a.awarding_agency)) ? (
                      <Link
                        href={`/agencies/${agencySlug(a.awarding_agency)}`}
                        className="truncate block text-(--mp-ink) font-medium hover:text-(--mp-navy-hover) hover:underline"
                      >
                        {a.awarding_agency}
                      </Link>
                    ) : (
                      <p className="truncate text-(--mp-ink) font-medium">{a.awarding_agency}</p>
                    )}
                    <p className="text-xs text-(--mp-muted)">{(Number(a.pct_of_total) * 100).toFixed(1)}% of total obligations</p>
                  </div>
                  <span className="shrink-0 font-(family-name:--mp-font-mono) text-(--mp-navy) font-semibold">{fmtMoney(Number(a.total_amount))}</span>
                </li>
              ))}
            </ul>
          )}
        </div>

        <div className="rounded-lg border border-(--mp-line) bg-(--mp-surface) p-6">
          <h2 className="text-xl font-bold mb-4 font-(family-name:--mp-font-serif)">Top NAICS Activity</h2>
          {topNaics.length === 0 ? (
            <p className="text-(--mp-muted) text-sm">No NAICS data.</p>
          ) : (
            <ul className="space-y-3">
              {topNaics.map((n) => (
                <li key={n.naics_code} className="flex items-start justify-between gap-4">
                  <div className="min-w-0">
                    <Link
                      href={`/naics/${n.naics_code}`}
                      className="font-(family-name:--mp-font-mono) text-(--mp-ink) hover:text-(--mp-navy-hover) hover:underline"
                    >
                      {n.naics_code}
                    </Link>
                    <p className="truncate text-xs text-(--mp-muted)">{n.naics_description}</p>
                    {n.award_count != null && <p className="text-xs text-(--mp-muted) mt-1">{n.award_count} awards</p>}
                  </div>
                  <span className="shrink-0 font-(family-name:--mp-font-mono) text-(--mp-navy) font-semibold">{fmtMoney(Number(n.total_amount))}</span>
                </li>
              ))}
            </ul>
          )}
        </div>
      </section>

      {/* Recent Awards Table */}
      <section className="mx-auto max-w-6xl px-6 pb-10">
        <h2 className="text-2xl font-bold mb-4 font-(family-name:--mp-font-serif)">Recent Federal Awards</h2>
        {facts && facts.recentAwards.length > 0 && (
          <p className="-mt-3 mb-4 text-sm text-(--mp-muted)">
            Award actions with a positive obligation, in Mindy&apos;s USAspending copy through {factDate(facts.awardsThrough)}.
          </p>
        )}
        <div className="overflow-x-auto rounded-lg border border-(--mp-line) bg-(--mp-surface)">
          {recentAwards.length === 0 ? (
            <p className="p-6 text-(--mp-muted)">{facts ? `USAspending shows no funded award actions for this company since ${factDate(facts.prior12.start)}.` : 'No recent award data available.'}</p>
          ) : (
            <table className="w-full text-sm">
              <thead className="bg-(--mp-wash) text-xs uppercase tracking-wider text-(--mp-muted)">
                <tr>
                  <th className="text-left px-4 py-3">Date</th>
                  <th className="text-left px-4 py-3">Agency</th>
                  <th className="text-left px-4 py-3">Contract number</th>
                  <th className="text-left px-4 py-3">NAICS</th>
                  <th className="text-left px-4 py-3">Description</th>
                  <th className="text-right px-4 py-3">Amount</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-(--mp-line)">
                {recentAwards.map((a, i) => (
                  <tr key={`${a.award_id}|${i}`} className="hover:bg-(--mp-wash)">
                    <td className="px-4 py-3 text-(--mp-body) whitespace-nowrap">{fmtDate(a.action_date)}</td>
                    <td className="px-4 py-3 text-(--mp-body) max-w-[14rem]">
                      <span className="truncate block">{a.awarding_agency || '—'}</span>
                      {a.awarding_office && <span className="text-xs text-(--mp-muted) truncate block">{a.awarding_office}</span>}
                    </td>
                    <td className="px-4 py-3 font-(family-name:--mp-font-mono) text-xs text-(--mp-muted) whitespace-nowrap">{a.piid || 'Not stated'}</td>
                    <td className="px-4 py-3 font-(family-name:--mp-font-mono) text-xs text-(--mp-muted)">{a.naics_code || '—'}</td>
                    <td className="px-4 py-3 text-(--mp-body) max-w-[20rem]">
                      <span className="line-clamp-2">{a.description || '—'}</span>
                    </td>
                    <td className="px-4 py-3 text-right font-(family-name:--mp-font-mono) font-semibold text-(--mp-navy) whitespace-nowrap">
                      {/* link the row to its award detail page (was a dead-end before) */}
                      {a.award_id && servableAwards.has(a.award_id) ? (
                        <Link href={awardHref(a.award_id)} className="hover:text-(--mp-navy-hover) hover:underline">
                          {fmtMoney(Number(a.obligation_amount))} →
                        </Link>
                      ) : (
                        fmtMoney(Number(a.obligation_amount))
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </div>
      </section>

      {/* Contracts expiring soon — links to /recompetes record pages (indexable rows only). */}
      {facts && <EndingContracts name={displayName} rows={expiring ?? []} asOf={expiringNow ? today : facts.builtOn} />}
      {facts && upcoming && <UpcomingSections work={upcoming} asOf={upcomingNow ? today : facts.builtOn} hasMarkets={facts.ranks.length > 0} />}
      {!facts && expiring && expiring.length > 0 && (
        <section className="mx-auto max-w-6xl px-6 pb-10">
          <h2 className="text-2xl font-bold mb-1 font-(family-name:--mp-font-serif)">Contracts expiring soon</h2>
          <p className="text-sm text-(--mp-muted) mb-4">
            {displayName} contracts whose period of performance ends soonest — each one a likely recompete.
          </p>
          <ul className="divide-y divide-(--mp-line) rounded-lg border border-(--mp-line) bg-(--mp-surface)">
            {expiring.map((r) => (
              <li key={r.contract_id} className="flex items-baseline justify-between gap-4 px-4 py-2.5">
                <Link href={r.href} className="text-sm text-(--mp-navy) hover:underline">
                  {r.agency || 'Agency not stated'}
                  {r.piid && <span className="ml-2 font-(family-name:--mp-font-mono) text-xs text-(--mp-muted)">{r.piid}</span>}
                </Link>
                <span className="shrink-0 text-right text-xs text-(--mp-muted)">
                  ends {fmtDate(r.end)}
                  {r.value != null && <span className="block font-(family-name:--mp-font-mono)">{fmtMoney(r.value)}</span>}
                </span>
              </li>
            ))}
          </ul>
          <p className="mt-3 text-sm">
            <Link href="/recompetes" className="text-(--mp-navy) hover:underline">All contracts expiring soon →</Link>
          </p>
        </section>
      )}

      {/* Executives (FFATA disclosures) */}
      {executives.length > 0 && (
        <section className="mx-auto max-w-6xl px-6 pb-10">
          <h2 className="text-2xl font-bold mb-1 font-(family-name:--mp-font-serif)">Top Compensated Officers</h2>
          <p className="text-sm text-(--mp-muted) mb-4">
            From FFATA executive compensation disclosures. Reported when federal contract activity exceeds the
            statutory threshold.
          </p>
          <div className="rounded-lg border border-(--mp-line) bg-(--mp-surface) p-6">
            <ul className="space-y-3">
              {executives.map((e) => (
                <li key={e.exec_rank} className="flex items-center justify-between gap-4">
                  <div>
                    <p className="text-(--mp-ink) font-medium">{e.exec_name}</p>
                    <p className="text-xs text-(--mp-muted)">Rank {e.exec_rank} · Reported {fmtDate(e.reported_at)}</p>
                  </div>
                  <span className="font-(family-name:--mp-font-mono) text-(--mp-navy) font-semibold">{fmtMoney(Number(e.exec_amount))}</span>
                </li>
              ))}
            </ul>
          </div>
        </section>
      )}

      {/* Subawards Paid Out (this contractor as prime) */}
      {subPaidOutSummary && topSubawardees.length > 0 && (
        <section className="mx-auto max-w-6xl px-6 pb-10">
          <h2 className="text-2xl font-bold mb-1 font-(family-name:--mp-font-serif)">Subawards Paid Out</h2>
          <p className="text-sm text-(--mp-muted) mb-4">
            {displayName} acts as a prime contractor and pays subcontractors on federal awards. Aggregated from
            USAspending sub-award reporting (FY2016-FY2026).
          </p>
          <div className="rounded-lg border border-(--mp-line) bg-(--mp-surface) p-6">
            <div className="grid grid-cols-1 gap-4 md:grid-cols-3 mb-6">
              <Stat label="Total Paid to Subs" value={fmtMoney(subPaidOutSummary.total_amount)} highlight />
              <Stat label="Sub Awards" value={subPaidOutSummary.count.toLocaleString()} />
              <Stat label="Distinct Subawardees" value={subPaidOutSummary.partner_count.toLocaleString()} />
            </div>
            <h3 className="text-sm font-semibold uppercase tracking-wider text-(--mp-muted) mb-3">
              Top {topSubawardees.length} Subawardees
            </h3>
            <ul className="divide-y divide-(--mp-line)">
              {topSubawardees.map((s) => (
                <li key={s.partner_uei} className="flex items-center justify-between gap-4 py-2.5">
                  <div className="min-w-0">
                    <Link
                      href={`/contractors/${recipientSlug(s.partner_name)}`}
                      className="text-(--mp-ink) hover:text-(--mp-navy-hover) font-medium"
                    >
                      {fmtCompanyName(s.partner_name)}
                    </Link>
                    <p className="text-xs text-(--mp-muted)">{Number(s.count).toLocaleString()} subawards</p>
                  </div>
                  <span className="font-(family-name:--mp-font-mono) text-(--mp-navy) font-semibold shrink-0">{fmtMoney(Number(s.total_amount))}</span>
                </li>
              ))}
            </ul>
          </div>
        </section>
      )}

      {/* Subawards Received (this contractor as sub) */}
      {subReceivedSummary && topPrimes.length > 0 && (
        <section className="mx-auto max-w-6xl px-6 pb-10">
          <h2 className="text-2xl font-bold mb-1 font-(family-name:--mp-font-serif)">Subawards Received</h2>
          <p className="text-sm text-(--mp-muted) mb-4">
            {displayName} also receives subaward dollars from other prime contractors. Aggregated from USAspending
            sub-award reporting (FY2016-FY2026).
          </p>
          <div className="rounded-lg border border-(--mp-line) bg-(--mp-surface) p-6">
            <div className="grid grid-cols-1 gap-4 md:grid-cols-3 mb-6">
              <Stat label="Total Received" value={fmtMoney(subReceivedSummary.total_amount)} highlight />
              <Stat label="Sub Awards" value={subReceivedSummary.count.toLocaleString()} />
              <Stat label="Distinct Primes" value={subReceivedSummary.partner_count.toLocaleString()} />
            </div>
            <h3 className="text-sm font-semibold uppercase tracking-wider text-(--mp-muted) mb-3">
              Top {topPrimes.length} Primes Paying {displayName}
            </h3>
            <ul className="divide-y divide-(--mp-line)">
              {topPrimes.map((p) => (
                <li key={p.partner_uei} className="flex items-center justify-between gap-4 py-2.5">
                  <div className="min-w-0">
                    <Link
                      href={`/contractors/${recipientSlug(p.partner_name)}`}
                      className="text-(--mp-ink) hover:text-(--mp-navy-hover) font-medium"
                    >
                      {fmtCompanyName(p.partner_name)}
                    </Link>
                    <p className="text-xs text-(--mp-muted)">{Number(p.count).toLocaleString()} subawards</p>
                  </div>
                  <span className="font-(family-name:--mp-font-mono) text-(--mp-navy) font-semibold shrink-0">{fmtMoney(Number(p.total_amount))}</span>
                </li>
              ))}
            </ul>
          </div>
        </section>
      )}

      {/* Related Contractors */}
      {related.length > 0 && (
        <section className="mx-auto max-w-6xl px-6 pb-10">
          <h2 className="text-2xl font-bold mb-1 font-(family-name:--mp-font-serif)">Related Contractors</h2>
          <p className="text-sm text-(--mp-muted) mb-4">
            Other companies active in NAICS {topNaicsCode} — {topNaics[0]?.naics_description}.
          </p>
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 md:grid-cols-4">
            {related.map((r) => (
              <Link
                key={r.recipient_uei}
                href={`/contractors/${recipientSlug(r.recipient_name)}`}
                className="rounded-lg border border-(--mp-line) bg-(--mp-surface) p-4 hover:border-(--mp-navy) hover:bg-(--mp-wash) transition-colors"
              >
                <p className="text-sm font-medium text-(--mp-ink) line-clamp-2">{fmtCompanyName(r.recipient_name)}</p>
                <p className="mt-2 font-(family-name:--mp-font-mono) text-xs text-(--mp-navy)">{fmtMoney(Number(r.total_obligated))}</p>
              </Link>
            ))}
          </div>
        </section>
      )}

      {/* CTA */}
      <section className="mx-auto max-w-6xl px-6 pb-16">
        <div className="rounded-lg border border-(--mp-line) p-8 text-center bg-(--mp-wash)">
          <h2 className="text-2xl font-bold font-(family-name:--mp-font-serif)">Want to win work like {displayName}?</h2>
          <p className="mt-3 mb-6 max-w-2xl mx-auto text-(--mp-body)">
            Their contracts will eventually end — and when they do, the government has to award that
            work again. Mindy tells you up to a year early, so you can be ready to compete for it.
          </p>
          <MemberAwareCta appearance="public" memberHref="/app" memberLabel="Track this company in Mindy →">
            <Link
              href="/pricing"
              className="inline-flex rounded-lg bg-(--mp-navy) px-6 py-3 font-semibold text-white hover:bg-(--mp-navy-hover)"
            >
              Start 14-day free trial →
            </Link>
          </MemberAwareCta>
        </div>
      </section>
    </main>
  );
}

function Stat({ label, value, highlight }: { label: string; value: string; highlight?: boolean }) {
  return (
    <div className={`rounded-lg border p-5 ${highlight ? 'border-(--mp-line) bg-(--mp-navy-wash)' : 'border-(--mp-line) bg-(--mp-surface)'}`}>
      <div className={`text-3xl font-bold ${highlight ? 'text-(--mp-navy)' : 'text-(--mp-ink)'}`}>{value}</div>
      <div className="mt-1 text-xs uppercase tracking-wider text-(--mp-muted)">{label}</div>
    </div>
  );
}

function Field({ label, value, mono }: { label: string; value: string; mono?: boolean }) {
  return (
    <div>
      <p className="text-xs uppercase tracking-wider text-(--mp-muted)">{label}</p>
      <p className={`mt-1 text-(--mp-ink) ${mono ? 'font-(family-name:--mp-font-mono) text-sm' : ''}`}>{value}</p>
    </div>
  );
}
