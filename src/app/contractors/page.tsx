/**
 * /contractors — public index of federal contractor profiles.
 *
 * Serves two purposes:
 *
 *   1. Internal-linking for SEO. Every contractor profile page
 *      should be reachable in 1-2 clicks from the index. Google
 *      uses this internal link graph to distribute PageRank +
 *      decide which pages are important.
 *
 *   2. Human-browsable directory. Users who Google "federal
 *      contractors database" land here and can drill in to
 *      specific companies.
 *
 * CORPUS ROLE (P0 decision, 2026-09-12 — docs/data-core-p0-decisions-approved.md):
 * this index renders the CURATED ENRICHMENT OVERLAY (src/data/contractors.json),
 * NOT the canonical population. The canonical contractor population is BigQuery
 * `recipients_rollup_merged`, which is what /contractors/[slug] and search read
 * and what every corpus-size claim on this page must trace to. The overlay is a
 * highlighted subset; it must never be presented as the full universe.
 *
 * Strategy: group the overlay by spend tier so the index isn't a
 * flat list of 2,768 names. Top tier (>$1B) gets prominent display;
 * smaller tiers collapse into paginated grids.
 *
 * Statically generated at build time. Revalidates every 24h
 * (matches the contractor page TTL).
 */
import type { Metadata } from 'next';
import { siteShareImages } from '@/lib/seo/share-image';
import MeetMindyStrip from '@/components/MeetMindyStrip';
import BackToAppHeader from '@/components/BackToAppHeader';
import Link from 'next/link';
import contractorsData from '@/data/contractors.json';
import { resolveHubTargets } from '@/lib/seo/hub-links';
import { formatCompanyName as fmtCompanyName } from '@/lib/format-name';
import { LISTED_CONTRACTORS } from '@/lib/seo/index-list';
import { CANONICAL_POPULATION_LABEL } from '@/lib/data-core/contractor-corpus';
import { contractorsLabel, forecastsLabel } from '@/lib/marketing-stats';
import {
  formatCompactCurrency,
  getContractorSlug,
} from '@/lib/contractor-sales-history';

export const revalidate = 86_400;

const SITE_NAME = 'GovCon Giants';

export const metadata: Metadata = {
  // Title rewrite based on GSC week-1 data (May 2026): the highest-impression
  // queries are "national database of federal contractors", "federal contracts
  // awarded", "top government contractors". Lead with the count and "Database"
  // to match how searchers describe what they want. Updated stat from the
  // stale 2,700 (contractors.json era) to the real BQ count.
  title: `${contractorsLabel} Federal Contractors — Award History Database | Mindy`,
  description:
    `Search ${contractorsLabel} federal contractors by name. Year-over-year award history, top agencies, NAICS coverage, executive disclosures. Pulled live from USAspending.gov FY2016-FY2026.`,
  alternates: {
    canonical: 'https://getmindy.ai/contractors',
  },
  openGraph: {
    title: `${contractorsLabel} Federal Contractors — Award History Database | Mindy`,
    description:
      `Search ${contractorsLabel} federal contractors by name. Year-over-year award history, top agencies, NAICS coverage, executive disclosures.`,
    url: 'https://getmindy.ai/contractors',
    type: 'website',
    siteName: 'Mindy',
    images: siteShareImages(),
  },
  twitter: {
    card: 'summary_large_image',
    title: `${contractorsLabel} Federal Contractors — Award History Database | Mindy`,
    description: `Search ${contractorsLabel} federal contractors. Real USAspending data, FY2016-FY2026.`,
    images: siteShareImages(),
  },
};

interface ContractorRow {
  company: string;
  contract_value_num?: number;
  agencies?: string;
  naics?: string;
  contract_count?: string;
}

interface TierBucket {
  label: string;
  description: string;
  threshold: number; // inclusive minimum spend
  contractors: ContractorRow[];
}

function buildTiers(rows: ContractorRow[]): TierBucket[] {
  // De-dupe by slug so near-duplicate rows in contractors.json
  // ("OPTUM PUBLIC SECTOR SOLUTIONS INC" vs " INC.") don't render
  // two entries pointing at the same page.
  const seen = new Set<string>();
  const deduped: ContractorRow[] = [];
  for (const c of rows) {
    if (!c.company) continue;
    const slug = getContractorSlug({ company: c.company });
    if (!slug || seen.has(slug)) continue;
    seen.add(slug);
    deduped.push(c);
  }

  // Sort by spend desc once; bucketing assumes the input is sorted.
  deduped.sort((a, b) => (b.contract_value_num || 0) - (a.contract_value_num || 0));

  const tiers: TierBucket[] = [
    {
      label: 'Mega Primes ($1B+)',
      description: 'Top-tier federal contractors with billion-dollar awards.',
      threshold: 1_000_000_000,
      contractors: [],
    },
    {
      label: 'Large Contractors ($100M-$1B)',
      description: 'Established primes with significant federal market share.',
      threshold: 100_000_000,
      contractors: [],
    },
    {
      label: 'Mid-Market ($10M-$100M)',
      description: 'Active federal contractors — strong recompete + teaming candidates.',
      threshold: 10_000_000,
      contractors: [],
    },
    {
      label: 'Emerging ($1M-$10M)',
      description: 'Smaller contractors with recent federal wins.',
      threshold: 1_000_000,
      contractors: [],
    },
    {
      label: 'New Entrants (Under $1M)',
      description: 'Early-stage federal contractors.',
      threshold: 0,
      contractors: [],
    },
  ];

  for (const c of deduped) {
    const spend = c.contract_value_num || 0;
    const tier = tiers.find(t => spend >= t.threshold);
    if (tier) tier.contractors.push(c);
  }
  return tiers;
}

// Per-tier display cap so the index page doesn't render 2,700+
// links above the fold. Lower tiers cap harder; the long tail
// is reachable via the per-tier "See all" link if we add one.
const TIER_DISPLAY_CAP: Record<string, number> = {
  'Mega Primes ($1B+)': 100,
  'Large Contractors ($100M-$1B)': 100,
  'Mid-Market ($10M-$100M)': 100,
  'Emerging ($1M-$10M)': 100,
  'New Entrants (Under $1M)': 50,
};

export default async function ContractorsIndexPage() {
  const tiers = buildTiers(contractorsData as ContractorRow[]);
  // Link only to pages that serve, and to the canonical URL rather than through a 308
  // (src/lib/seo/hub-links.ts). Candidates: each tier's display window plus headroom, so a tier
  // still fills when some names drop. null = KV unreadable → fall back to the unverified list.
  const candidates = tiers.flatMap((t) =>
    t.contractors.slice(0, (TIER_DISPLAY_CAP[t.label] || 100) * 2).map((c) => getContractorSlug({ company: c.company })),
  );
  const hubTargets = await resolveHubTargets(candidates);
  // Every contractor offered to Google is linked here, whatever the cache holds (src/lib/seo/index-list.ts).
  const usedTargets = new Set<string>(LISTED_CONTRACTORS.map((c) => c.slug));
  const linkFor = (company: string): string | null => {
    const slug = getContractorSlug({ company });
    const target = hubTargets ? hubTargets.get(slug) ?? null : slug;
    if (!target || usedTargets.has(target)) return null; // dead, or a duplicate of a listed canonical
    usedTargets.add(target);
    return target;
  };
  const totalCount = tiers.reduce((sum, t) => sum + t.contractors.length, 0);
  const totalSpend = tiers.reduce(
    (sum, t) => sum + t.contractors.reduce((s, c) => s + (c.contract_value_num || 0), 0),
    0
  );

  /* JSON-LD. The hub shipped with none while every sibling index (/agencies,
     /naics, /glossary, /top) carried it — measured live 2026-09-21, when Google's
     URL Inspection API also reported this page "Crawled - currently not indexed"
     at average position 44.1 over 673 impressions. */
  const jsonLd = {
    '@context': 'https://schema.org',
    '@graph': [
      {
        '@type': 'CollectionPage',
        '@id': 'https://getmindy.ai/contractors#page',
        name: 'Federal Contractor Database',
        description:
          'Federal contractor profiles with USASpending award history — obligations, awarding agencies, NAICS activity and contract records.',
        url: 'https://getmindy.ai/contractors',
      },
      {
        '@type': 'BreadcrumbList',
        itemListElement: [
          { '@type': 'ListItem', position: 1, name: 'Home', item: 'https://getmindy.ai' },
          { '@type': 'ListItem', position: 2, name: 'Contractors', item: 'https://getmindy.ai/contractors' },
        ],
      },
    ],
  };

  return (
    <main className="bg-(--mp-paper) text-(--mp-ink)">
      <script
        type="application/ld+json"
        dangerouslySetInnerHTML={{ __html: JSON.stringify(jsonLd) }}
      />
      <BackToAppHeader />
      <MeetMindyStrip variant="banner" appearance="public" />
      <div className="mx-auto max-w-6xl px-6 py-12">
        {/* Hero */}
        <header className="mb-10">
          <h1 className="text-3xl md:text-4xl font-bold text-(--mp-ink) font-(family-name:--mp-font-serif)">
            Federal Contractor Database
          </h1>
          <p className="mt-3 text-lg text-(--mp-muted) max-w-3xl">
            Search the full federal contractor universe by name — every company with
            USAspending award history. This index highlights{' '}
            {totalCount.toLocaleString()} curated profiles; use search or a direct
            company URL to reach any of the {CANONICAL_POPULATION_LABEL} contractors
            on record. Powered by USAspending + SAM.gov data.
          </p>
          <div className="mt-6 flex flex-wrap gap-4 text-sm">
            <div className="rounded-lg border border-(--mp-line) bg-(--mp-surface) px-4 py-3">
              <div className="text-2xl font-bold text-(--mp-ok)">{CANONICAL_POPULATION_LABEL}</div>
              <div className="text-xs text-(--mp-muted) mt-0.5">contractors searchable</div>
            </div>
            <div className="rounded-lg border border-(--mp-line) bg-(--mp-surface) px-4 py-3">
              <div className="text-2xl font-bold text-(--mp-ok)">{totalCount.toLocaleString()}</div>
              <div className="text-xs text-(--mp-muted) mt-0.5">curated profiles in this index</div>
            </div>
            <div className="rounded-lg border border-(--mp-line) bg-(--mp-surface) px-4 py-3">
              <div className="text-2xl font-bold text-(--mp-ok)">{formatCompactCurrency(totalSpend)}</div>
              <div className="text-xs text-(--mp-muted) mt-0.5">combined federal spend</div>
            </div>
          </div>
        </header>

        {/* Tiers */}
        <div className="space-y-12">
          <section>
            <header className="mb-4 border-b border-(--mp-line) pb-2">
              <h2 className="text-xl font-bold text-(--mp-ink) font-(family-name:--mp-font-serif)">Featured profiles</h2>
            </header>
            <ul className="grid grid-cols-1 gap-1.5 sm:grid-cols-2 lg:grid-cols-3 text-sm">
              {LISTED_CONTRACTORS.map((c) => (
                <li key={c.slug} className="flex items-center gap-2">
                  <Link href={`/contractors/${c.slug}`} className="block min-w-0 flex-1 py-1 px-2 rounded hover:bg-(--mp-surface) transition-colors text-(--mp-ink) truncate">
                    {fmtCompanyName(c.name)}
                  </Link>
                  {c.contracts && (
                    <Link href={`/contractors/${c.slug}/contracts`} aria-label={`${fmtCompanyName(c.name)} contracts`} className="shrink-0 text-xs text-(--mp-navy) hover:underline">
                      Contracts
                    </Link>
                  )}
                </li>
              ))}
            </ul>
          </section>
          {tiers
            .filter(t => t.contractors.length > 0)
            .map(tier => {
              const cap = TIER_DISPLAY_CAP[tier.label] || 100;
              const visible: Array<{ c: ContractorRow; target: string }> = [];
              for (const c of tier.contractors.slice(0, cap * 2)) {
                if (visible.length >= cap) break;
                const target = linkFor(c.company);
                if (target) visible.push({ c, target });
              }
              const hidden = tier.contractors.length - visible.length;
              return (
                <section key={tier.label}>
                  <header className="mb-4 border-b border-(--mp-line) pb-2">
                    <h2 className="text-xl font-bold text-(--mp-ink) font-(family-name:--mp-font-serif)">{tier.label}</h2>
                    <p className="text-sm text-(--mp-muted) mt-1">
                      {tier.description} ({tier.contractors.length.toLocaleString()} total)
                    </p>
                  </header>

                  {/* Grid of contractor links. Compact list-style
                      so each tier fits a few hundred without
                      overwhelming the page. */}
                  <ul className="grid grid-cols-1 gap-1.5 sm:grid-cols-2 lg:grid-cols-3 text-sm">
                    {visible.map(({ c, target }) => {
                      return (
                        <li key={target}>
                          <Link
                            href={`/contractors/${target}`}
                            className="block py-1 px-2 rounded hover:bg-(--mp-surface) transition-colors group"
                          >
                            <span className="text-(--mp-ink) group-hover:text-(--mp-ink) truncate block">
                              {c.company}
                            </span>
                            <span className="text-[10px] text-(--mp-muted) group-hover:text-(--mp-muted)">
                              {formatCompactCurrency(c.contract_value_num || 0)}
                              {c.contract_count && ` · ${c.contract_count} contracts`}
                            </span>
                          </Link>
                        </li>
                      );
                    })}
                  </ul>

                  {hidden > 0 && (
                    <p className="text-xs text-(--mp-muted) italic mt-3">
                      +{hidden.toLocaleString()} more contractors in this tier (browse via search or sitemap).
                    </p>
                  )}
                </section>
              );
            })}
        </div>

        {/* CTA back to the product */}
        <section className="mt-16 rounded-lg border border-(--mp-line) p-6 text-center bg-(--mp-wash)">
          <h2 className="text-xl font-bold text-(--mp-ink) mb-2 font-(family-name:--mp-font-serif)">
            Need full federal contracting intelligence?
          </h2>
          <p className="text-sm text-(--mp-muted) mb-4 max-w-2xl mx-auto">
            {SITE_NAME} Market Intelligence gives you SAM.gov opportunities, recompete tracking,
            agency pain points, OSBP contacts, AI bid/no-bid analysis, and {forecastsLabel} agency forecasts
            — all in one workspace.
          </p>
          <Link
            href="/market-intelligence"
            className="inline-block px-5 py-2.5 rounded-lg bg-(--mp-navy) hover:bg-(--mp-navy-hover) text-white text-sm font-semibold"
          >
            Try Market Intelligence Free →
          </Link>
        </section>

        <footer className="mt-12 pt-6 border-t border-(--mp-line) text-xs text-(--mp-muted) text-center">
          Data sources: USAspending.gov + SAM.gov, updated weekly.
        </footer>
      </div>
    </main>
  );
}
