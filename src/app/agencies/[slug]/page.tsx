/**
 * /agencies/[slug] — Per-agency contract opportunities page.
 *
 * Programmatic SEO page for keyword patterns like:
 *   "[agency] contract opportunities"
 *   "who sells to [agency]"
 *   "[agency] small business contracts"
 *   "[agency] forecast"
 *
 * One page per top-tier federal agency in the public directory. The
 * generated snapshot stays the floor. Living pain points come from the
 * shared reader on a one-day cache. Award queries stay on a seven-day cache.
 *
 * Sections conditionally rendered when source data is present —
 * we never fabricate a pain-points or procurement-portal block;
 * better to omit than to fill with generic filler.
 */
import type { Metadata } from 'next';
import Link from 'next/link';
import { notFound, permanentRedirect } from 'next/navigation';
import {
  getRelatedAgencies,
  type AgencySeo,
} from '@/data/agencies-seo';
import { canonicalAgencySlug } from '@/lib/seo/agency-slug-redirects';
import {
  buildPublicPainSection,
  classifyPublicPriority,
  getPublicAgencyBySlug,
  listPublicAgencies,
  PUBLIC_PRIORITY_DOLLAR_NOTE,
  publicCitationHref,
  type PublicPainSection,
} from '@/lib/seo/public-agency-pages';
import { cachedAgencyAwards, cachedPublicAgencyIntel } from '@/lib/seo/public-agency-intel-cache';
import { getBqAgencyName } from '@/data/agency-bq-mapping';
import { NAICS_TOP_100 } from '@/data/naics-top100';
import {
  type AgencyProfile,
  type TopRecipientForAgency,
  type TopNaicsForAgency,
  type SubAgencyRow,
} from '@/lib/bigquery/agencies';
import { recipientSlug } from '@/lib/bigquery/recipients';
import { formatCompanyName as fmtCompanyName } from '@/lib/format-name';
import { formatMoneyCompact as fmtMoneyCompact } from '@/lib/format-money';
import { getForecastLinksForAgencySlug, type RelatedForecast } from '@/lib/seo/forecast-pages';
import { TRIAL_CTA_LABEL } from '@/lib/public-site/trial-cta';
import { classifyPortal, groupPortals, mindyFeedsFor } from '@/lib/seo/agency-portals';

// Pre-compute the set of NAICS codes we have landing pages for so we
// can conditionally link rather than 404-ing users.
const LINKABLE_NAICS = new Set(NAICS_TOP_100.map((n) => n.code));

// ISR-only — no build-time prerender. Award queries are cached for 7
// days (DoD alone scans ~8 GB). The intelligence read is a separate
// 1-day cache. Next uses the shorter interval for the route, so the
// page can show a daily check time without rescanning awards.
const PUBLIC_AGENCY_COUNT = listPublicAgencies().length;
export async function generateStaticParams() {
  return [];
}

export const dynamicParams = true;
// Ceiling. The 1-day intelligence cache lowers the route to a day.
// Award rows stay on their own 7-day cache (cachedAgencyAwards).
export const revalidate = 604800;

export async function generateMetadata({
  params,
}: {
  params: Promise<{ slug: string }>;
}): Promise<Metadata> {
  const { slug } = await params;
  const agency = getPublicAgencyBySlug(slug);

  if (!agency) {
    return {
      title: 'Agency not found | Mindy',
      description: 'The federal agency you requested could not be found.',
    };
  }

  // ~155 chars — Google snippet truncation target. Templated so each
  // page reads consistently but stays unique by name + figure. When
  // we lack a budget figure we drop the spend clause entirely rather
  // than glue the words together awkwardly ("spends federal contracts").
  const spendClause = agency.fy26BudgetB
    ? `${agency.name} spends $${agency.fy26BudgetB.toLocaleString()}B/yr on federal contracts.`
    : `${agency.name} is a federal buyer worth tracking.`;
  const desc = `${spendClause} Daily opportunity alerts, NAICS tracking, recompete monitoring from Mindy.`;

  // Front-load the agency's annual contract spend — a concrete number that
  // differentiates this from generic .gov results and lifts CTR — and match
  // buyer-intent ("what they buy", set-asides) the page actually delivers.
  const title = agency.fy26BudgetB
    ? `${agency.name}: $${agency.fy26BudgetB.toLocaleString()}B/yr — What They Buy & How to Win | Mindy`
    : `${agency.name}: What They Buy & How to Win Contracts | Mindy`;

  return {
    title,
    description: desc.length > 158 ? `${desc.slice(0, 155)}...` : desc,
    alternates: {
      canonical: `https://getmindy.ai/agencies/${agency.slug}`,
    },
    openGraph: {
      title,
      description: desc,
      type: 'article',
      url: `https://getmindy.ai/agencies/${agency.slug}`,
    },
    keywords: [
      `${agency.name} contract opportunities`,
      `who sells to ${agency.name}`,
      `${agency.name} small business contracts`,
      `${agency.name} forecast`,
      `${agency.abbreviation} contracts`,
      'federal agency procurement',
    ],
  };
}

export default async function AgencyPage({
  params,
}: {
  params: Promise<{ slug: string }>;
}) {
  const { slug } = await params;
  const canonical = canonicalAgencySlug(slug);
  if (canonical) permanentRedirect(`/agencies/${canonical}`);
  const agency = getPublicAgencyBySlug(slug);
  if (!agency) notFound();

  // Same reader as Ask Mindy and get_agency_intel, behind a 1-day cache.
  // A throw, or a read with no cited rows, keeps the snapshot list.
  let pains: PublicPainSection;
  try {
    const live = await cachedPublicAgencyIntel(agency.name);
    pains = buildPublicPainSection(agency.painPoints, {
      ok: live.ok,
      sourced: live.sourced,
      checkedAt: live.checkedAt,
    });
  } catch {
    pains = buildPublicPainSection(agency.painPoints, { ok: false, checkedAt: null });
  }

  const related = getRelatedAgencies(agency, 5);

  // Federal Award Activity (BigQuery). The 7-day cache is separate from
  // the daily intelligence read. A failure omits the section. The
  // section is also omitted when the agency has no BQ counterpart.
  const bqAgencyName = getBqAgencyName(agency.slug, agency.name);
  const awards = bqAgencyName
    ? await cachedAgencyAwards(bqAgencyName).catch(() => null)
    : null;
  const bqProfile = awards?.profile ?? null;
  const bqTopRecipients = awards?.recipients ?? [];
  const bqTopNaics = awards?.naics ?? [];
  const bqSubAgencies = awards?.subAgencies ?? [];

  // Explore links: this agency's upcoming per-forecast pages (Supabase, never BigQuery). A read
  // failure returns null and the forecast list is omitted (logged) — never shown as "no forecasts".
  const forecastLinks = await getForecastLinksForAgencySlug(agency.slug, 10);

  const jsonLd = buildJsonLd(agency);

  return (
    <main className="bg-(--mp-wash)" style={{ fontFamily: 'Inter, system-ui, sans-serif' }}>
      <script
        type="application/ld+json"
        dangerouslySetInnerHTML={{ __html: JSON.stringify(jsonLd) }}
      />

      {/* Breadcrumb */}
      <div className="border-b border-(--mp-hair)">
        <nav
          aria-label="Breadcrumb"
          className="max-w-5xl mx-auto px-4 py-4 text-sm text-(--mp-muted)"
        >
          <ol className="flex flex-wrap items-center gap-2">
            <li>
              <Link href="/" className="hover:text-(--mp-navy-hover) transition">
                Home
              </Link>
            </li>
            <li aria-hidden className="text-(--mp-muted)">/</li>
            <li>
              <Link
                href="/agencies"
                className="hover:text-(--mp-navy-hover) transition"
              >
                Agencies
              </Link>
            </li>
            <li aria-hidden className="text-(--mp-muted)">/</li>
            <li className="text-(--mp-body)">{agency.name}</li>
          </ol>
        </nav>
      </div>

      {/* Hero */}
      <section className="bg-white border-b border-(--mp-hair) py-12 px-4">
        <div className="max-w-5xl mx-auto">
          <div className="inline-flex items-center gap-2 px-3 py-1 bg-(--mp-navy-wash) border border-(--mp-line) rounded-lg mb-4">
            <span className="text-(--mp-navy) text-xs font-semibold uppercase tracking-wide">
              {agency.abbreviation || 'Federal Agency'} · Agency Code{' '}
              {agency.cgac || 'n/a'}
            </span>
          </div>
          <h1 className="text-3xl md:text-5xl font-bold text-(--mp-ink) mb-4 leading-tight font-(family-name:--mp-font-serif)">
            {agency.name} Contract Opportunities
          </h1>
          <p className="text-lg text-(--mp-body) max-w-3xl">
            Federal market intelligence for{' '}
            {agency.abbreviation || agency.name}: budget, buying patterns,
            recompete signals, and the procurement portals you can&apos;t miss.
          </p>

          <HeroStats agency={agency} painCount={pains.items.length} />
        </div>
      </section>

      {/* Body */}
      <section className="px-4 py-12">
        <div className="max-w-5xl mx-auto grid lg:grid-cols-3 gap-8">
          <article className="lg:col-span-2 space-y-10">
            <WhatTheyBuy agency={agency} />
            <WhereTheyPost agency={agency} />
            <PainPoints agency={agency} section={pains} />
            <Priorities agency={agency} />
            <SmallBusinessNote agency={agency} />
            <FederalAwardActivity
              agency={agency}
              profile={bqProfile}
              topRecipients={bqTopRecipients}
              topNaics={bqTopNaics}
            />
            <SubAgencies agency={agency} subAgencies={bqSubAgencies} />
            <HowMindyTracks agency={agency} />
            <InlineCta agency={agency} />
          </article>

          {/* Sidebar */}
          <aside className="lg:col-span-1 space-y-6">
            <Explore agency={agency} forecasts={forecastLinks} />
            <RelatedAgencies related={related} group={agency.group} />
            <BackToIndex />
          </aside>
        </div>
      </section>

      {/* Footer CTA */}
      <section className="px-4 pb-20">
        <div className="max-w-3xl mx-auto bg-(--mp-navy-wash) border border-(--mp-line) rounded-lg p-8 md:p-12 text-center">
          <h2 className="text-3xl font-bold text-(--mp-ink) mb-4 font-(family-name:--mp-font-serif)">
            Get {agency.abbreviation || agency.name} opportunity alerts
          </h2>
          <p className="text-lg text-(--mp-body) mb-8 max-w-xl mx-auto">
            Mindy watches {agency.abbreviation || agency.name} every day —
            SAM.gov, forecasts, recompetes — and emails the matches that fit
            your NAICS codes. No portal-checking. No filler.
          </p>
          <Link
            href="/pricing"
            className="inline-block px-8 py-4 bg-(--mp-navy) hover:bg-(--mp-navy-hover) text-white rounded-lg font-bold text-lg transition-colors"
          >
            {TRIAL_CTA_LABEL}
          </Link>
          <p className="text-(--mp-muted) text-sm mt-4">
            14-day free trial. Cancel anytime. First briefing lands tomorrow morning.
          </p>
        </div>
      </section>
    </main>
  );
}

/* -------------------------------- sections -------------------------------- */

function HeroStats({ agency, painCount }: { agency: AgencySeo; painCount: number }) {
  const items: Array<{ label: string; value: string }> = [];
  if (agency.fy26BudgetB) {
    items.push({
      label: 'FY26 Budget',
      value: `$${agency.fy26BudgetB.toLocaleString()}B`,
    });
  }
  if (agency.fy25BudgetB && agency.budgetTrend) {
    const arrow =
      agency.budgetTrend === 'growing'
        ? '↑'
        : agency.budgetTrend === 'declining'
        ? '↓'
        : '→';
    items.push({
      label: 'YoY Trend',
      value: `${arrow} ${agency.budgetTrend}`,
    });
  }
  if (agency.procurement.topVehicles.length > 0) {
    items.push({
      label: 'Contract Vehicles',
      value: `${agency.procurement.topVehicles.length} tracked`,
    });
  }
  if (painCount > 0) {
    items.push({
      label: 'Pain Points',
      value: `${painCount} mapped`,
    });
  }
  if (items.length === 0) return null;
  return (
    <div className="grid grid-cols-2 md:grid-cols-4 gap-3 mt-8">
      {items.map((s) => (
        <div
          key={s.label}
          className="bg-white border border-(--mp-hair) rounded-lg p-4"
        >
          <div className="text-xs text-(--mp-muted) uppercase tracking-wide mb-1">
            {s.label}
          </div>
          <div className="text-lg font-bold text-(--mp-navy)">{s.value}</div>
        </div>
      ))}
    </div>
  );
}

function WhatTheyBuy({ agency }: { agency: AgencySeo }) {
  const vehicles = agency.procurement.topVehicles;
  /**
   * SUPPRESSED 2026-08-16. `spendingPatterns` percentages were never measured —
   * scripts/generate-agency-spending-data.js assigns each agency one of 17
   * hand-written archetypes (defense_heavy: { samPosted: 15, gsaSchedule: 30,
   * idiqVehicles: 45, ... }), all round numbers, no source. This page rendered
   * them under "Here's how the spend actually breaks down" — on PUBLIC SEO
   * pages, where a prospect can disprove any of it with one USASpending query.
   *
   * Same class as the PSC and forecast-tile bugs: a static local file asserting
   * a fact the live source contradicts. Vehicles below are real (named contract
   * vehicles, not derived numbers) and stay.
   *
   * Restore ONLY when the generator measures the split from USASpending
   * spending_by_award grouped by award/IDV type. See the audit note in that
   * script.
   */
  const hasPatterns = false;
  const patterns: Record<string, number> = {};

  // Skip the whole block if we have neither vehicle nor pattern data —
  // generic boilerplate hurts more than it helps for SEO.
  if (vehicles.length === 0 && !hasPatterns) return null;

  return (
    <div>
      <h2 className="text-2xl font-bold text-(--mp-ink) mb-4 font-(family-name:--mp-font-serif)">
        What {agency.abbreviation || agency.name} buys
      </h2>

      {hasPatterns && (
        <div className="mb-6">
          <p className="text-(--mp-body) mb-4 leading-relaxed">
            Most {agency.abbreviation || agency.name} dollars don&apos;t go
            through open SAM.gov competitions. Here&apos;s how the spend
            actually breaks down:
          </p>
          <div className="grid grid-cols-2 md:grid-cols-4 gap-3">
            {Object.entries(patterns).map(([k, v]) => (
              <div
                key={k}
                className="bg-white border border-(--mp-hair) rounded-lg p-3"
              >
                <div className="text-2xl font-bold text-(--mp-navy)">{v}%</div>
                <div className="text-xs text-(--mp-muted) mt-1">
                  {formatPatternLabel(k)}
                </div>
              </div>
            ))}
          </div>
        </div>
      )}

      {vehicles.length > 0 && (
        <div>
          <h3 className="text-sm font-semibold uppercase tracking-wider text-(--mp-navy) mb-3">
            Top Contract Vehicles
          </h3>
          <ul className="space-y-2">
            {vehicles.slice(0, 8).map((v) => (
              <li
                key={v.name}
                className="flex items-start justify-between gap-4 bg-white border border-(--mp-hair) rounded-lg p-3"
              >
                <div>
                  <div className="text-(--mp-ink) font-semibold">{v.name}</div>
                  {v.manager && (
                    <div className="text-xs text-(--mp-muted) mt-1">
                      Managed by {v.manager}
                    </div>
                  )}
                </div>
                {v.naics && v.naics.length > 0 && (
                  <div className="text-xs text-(--mp-muted) text-right whitespace-nowrap">
                    NAICS: {v.naics.slice(0, 3).join(', ')}
                  </div>
                )}
              </li>
            ))}
          </ul>
        </div>
      )}
    </div>
  );
}

function WhereTheyPost({ agency }: { agency: AgencySeo }) {
  const { primarySources, secondarySources, tips } = agency.procurement;
  if (
    primarySources.length === 0 &&
    secondarySources.length === 0 &&
    !tips
  ) {
    return null;
  }

  return (
    <div>
      <h2 className="text-2xl font-bold text-(--mp-ink) mb-4 font-(family-name:--mp-font-serif)">
        Where {agency.abbreviation || agency.name} posts opportunities
      </h2>
      {primarySources.length > 0 && (
        <p className="text-(--mp-body) mb-4 leading-relaxed">
          Primary channels:{' '}
          <span className="text-(--mp-navy) font-semibold">
            {primarySources.map(formatSourceLabel).join(' · ')}
          </span>
          .
        </p>
      )}

      {/* Grouped by what each entry records (posts / registration / SAM-routed / information): never claim a portal
          posts opportunities when its entry says it does not. */}
      {groupPortals(secondarySources).map((g) => (
        <div key={g.kind} className="mb-4" data-portal-group={g.kind}>
          <h3 className="text-sm font-semibold uppercase tracking-wider text-(--mp-navy) mb-3">
            {g.heading}
          </h3>
          <p className="text-sm text-(--mp-muted) mb-3">{g.blurb}</p>
          <ul className="space-y-2">
            {g.items.map((s) => (
              <li
                key={s.name + s.url}
                className="bg-white border border-(--mp-hair) rounded-lg p-4"
              >
                <div className="flex items-start justify-between gap-3 mb-1">
                  <a
                    href={s.url}
                    target="_blank"
                    rel="nofollow noopener"
                    className="text-(--mp-ink) font-semibold hover:text-(--mp-navy-hover) transition"
                  >
                    {s.name} <span aria-hidden>↗</span>
                  </a>
                  {s.type && (
                    <span className="text-xs text-(--mp-muted) uppercase tracking-wide whitespace-nowrap">
                      {s.type.replace(/_/g, ' ')}
                    </span>
                  )}
                </div>
                {s.notes && (
                  <p className="text-sm text-(--mp-muted)">{s.notes}</p>
                )}
              </li>
            ))}
          </ul>
        </div>
      ))}

      {tips && (
        <aside className="bg-(--mp-navy-wash) border border-(--mp-line) rounded-lg p-4 text-sm text-(--mp-body) leading-relaxed">
          <span className="font-semibold text-(--mp-navy)">Mindy&apos;s tip:</span>{' '}
          {tips}
        </aside>
      )}
    </div>
  );
}

function PainList({
  items,
  startAt = 1,
  dollarSources,
}: {
  items: PublicPainSection['cited'];
  startAt?: number;
  dollarSources?: AgencySeo['dollarSources'];
}) {
  return (
    <ul className="space-y-2">
      {items.map((item, i) => {
        const dollarCite = !item.href && !item.documentNumber ? dollarSources?.[item.claim] : undefined;
        const dollarHref = dollarCite ? publicCitationHref(dollarCite.sourceUrl) : null;
        return (
          <li
            key={`${item.kind}-${i}`}
            className="flex items-start gap-3 bg-white border border-(--mp-hair) rounded-lg p-4"
          >
            <span className="flex-shrink-0 w-6 h-6 rounded-full bg-(--mp-navy-wash) border border-(--mp-line) text-(--mp-navy) text-xs font-bold flex items-center justify-center mt-0.5">
              {startAt + i}
            </span>
            <div>
              <p className="text-(--mp-body) leading-relaxed">{item.claim}</p>
              {(item.href || item.documentNumber) && (
                <p className="text-sm text-(--mp-muted) mt-2">
                  {item.href ? (
                    <a href={item.href} rel="noreferrer" className="text-(--mp-navy) hover:underline">
                      {item.sourceLabel}
                      {item.documentNumber ? ` ${item.documentNumber}` : ''}
                    </a>
                  ) : (
                    <span>
                      {item.sourceLabel}
                      {item.documentNumber ? ` ${item.documentNumber}` : ''}
                    </span>
                  )}
                  {item.publishedAt ? ` · published ${item.publishedAt}` : ''}
                </p>
              )}
              {dollarCite && dollarHref && (
                <p className="text-sm text-(--mp-muted) mt-2">
                  Source:{' '}
                  <a href={dollarHref} rel="noreferrer" className="text-(--mp-navy) hover:underline">
                    {dollarCite.sourceName}
                  </a>{' '}
                  ({dollarCite.fiscalYearOrBasis})
                </p>
              )}
            </div>
          </li>
        );
      })}
    </ul>
  );
}

function PainPoints({ agency, section }: { agency: AgencySeo; section: PublicPainSection }) {
  if (section.items.length === 0) return null;
  return (
    <div>
      <h2 className="text-2xl font-bold text-(--mp-ink) mb-4 font-(family-name:--mp-font-serif)">
        {agency.abbreviation || agency.name} pain points
      </h2>
      {section.cited.length > 0 && (
        <div className="mb-8">
          <p className="text-sm text-(--mp-muted) mb-4">{section.freshnessLabel}</p>
          <p className="text-(--mp-body) mb-4 leading-relaxed">
            A cited line shows the finding, the report number, the date, and the official link.
            Recommendations and resolution details stay in signed-in Ask Mindy.
          </p>
          <PainList items={section.cited} />
        </div>
      )}
      {section.unsourced.length > 0 && (
        <div>
          <h3 className="text-lg font-semibold text-(--mp-ink) mb-2">Published snapshot</h3>
          <p className="text-sm text-(--mp-muted) mb-4">{section.unsourcedLabel}</p>
          <PainList
            items={section.unsourced}
            startAt={section.cited.length + 1}
            dollarSources={agency.dollarSources}
          />
        </div>
      )}
    </div>
  );
}

function Priorities({ agency }: { agency: AgencySeo }) {
  if (agency.priorities.length === 0) return null;
  const items = agency.priorities.map((p) => {
    const line = classifyPublicPriority(p);
    const cite = agency.dollarSources?.[p];
    const href = cite ? publicCitationHref(cite.sourceUrl) : null;
    return { line, cite, href };
  });
  const anyCited = items.some((x) => Boolean(x.cite && x.href));
  const anyUncited = items.some((x) => x.line.unsourcedDollar && !(x.cite && x.href));
  const intro =
    anyCited && !anyUncited
      ? `Published snapshot for ${agency.abbreviation || agency.name}. Budget and statutory figures below cite their official source. They are not obligations and not spending.`
      : anyUncited
        ? `Published snapshot for ${agency.abbreviation || agency.name}. Curated figures below are from the published snapshot and are not obligations or spending.`
        : `Published snapshot for ${agency.abbreviation || agency.name}. Strategic priorities — not obligations and not spending.`;
  return (
    <div>
      <h2 className="text-2xl font-bold text-(--mp-ink) mb-4 font-(family-name:--mp-font-serif)">
        FY26 funding priorities
      </h2>
      <p className="text-(--mp-body) mb-4 leading-relaxed">{intro}</p>
      <ul className="space-y-3">
        {items.map(({ line, cite, href }, i) => (
          <li
            key={i}
            className="border-l-2 border-(--mp-line) pl-4 py-1 text-(--mp-body) leading-relaxed"
          >
            {line.text}
            {cite && href ? (
              <span className="block text-sm text-(--mp-muted) mt-1">
                Source:{' '}
                <a href={href} rel="noreferrer" className="text-(--mp-navy) hover:underline">
                  {cite.sourceName}
                </a>{' '}
                ({cite.fiscalYearOrBasis}). Not an obligation and not spending.
              </span>
            ) : line.unsourcedDollar ? (
              <span className="block text-sm text-(--mp-muted) mt-1">{PUBLIC_PRIORITY_DOLLAR_NOTE}</span>
            ) : null}
          </li>
        ))}
      </ul>
    </div>
  );
}

function SmallBusinessNote({ agency }: { agency: AgencySeo }) {
  // Per-agency small-business commentary, only when the data justifies it.
  // We pull from the procurement "tips" field if it mentions set-asides,
  // and from a curated list of agencies known to have strong programs.
  const STRONG_SB: Record<string, string> = {
    'department-of-veterans-affairs':
      'VA is the most SDVOSB-friendly buyer in the federal government — the Vets First contracting program requires SDVOSB consideration before any other socioeconomic category. Get certified through SBA’s Veteran Small Business Certification program (VetCert, veterans.certify.sba.gov) and you have a structural advantage.',
    'small-business-administration':
      'SBA sets small business policy and self-imposes high set-aside goals — 8(a), HUBZone, and WOSB awards are heavily concentrated here.',
    'department-of-agriculture':
      'USDA Forest Service and Rural Development consistently exceed small business goals. Strong HUBZone presence in rural set-asides.',
    'department-of-the-interior':
      'DOI runs heavy 8(a) competitions for environmental and tribal-land services. Strong fit for Native-owned firms.',
    'general-services-administration':
      'GSA Multiple Award Schedule (MAS) is the gateway — once you&apos;re on Schedule, every federal agency can buy from you without re-competing.',
    'national-aeronautics-and-space-administration':
      'NASA SBIR/STTR program is one of the most accessible R&D entry points in the federal market.',
  };

  const note = STRONG_SB[agency.slug];
  if (!note) return null;

  return (
    <div>
      <h2 className="text-2xl font-bold text-(--mp-ink) mb-4 font-(family-name:--mp-font-serif)">
        Small business set-asides at {agency.abbreviation || agency.name}
      </h2>
      <div
        className="bg-(--mp-ok-bg) border border-(--mp-ok-line) rounded-lg p-5 text-(--mp-body) leading-relaxed"
        dangerouslySetInnerHTML={{ __html: note }}
      />
      <p className="text-sm text-(--mp-muted) mt-3">
        Set-aside percentages shift quarterly. Mindy flags every set-aside
        opportunity in your daily briefing.
      </p>
    </div>
  );
}



function FederalAwardActivity({
  agency,
  profile,
  topRecipients,
  topNaics,
}: {
  agency: AgencySeo;
  profile: AgencyProfile | null;
  topRecipients: TopRecipientForAgency[];
  topNaics: TopNaicsForAgency[];
}) {
  // No BQ data at all → omit the whole section. We never render an
  // empty table; it would look broken and dilute the page's SEO weight.
  if (!profile && topRecipients.length === 0 && topNaics.length === 0) {
    return null;
  }

  const agencyTotal = profile ? Number(profile.total_obligated) : 0;
  const label = agency.abbreviation || agency.name;

  return (
    <div>
      <h2 className="text-2xl font-bold text-(--mp-ink) mb-3 font-(family-name:--mp-font-serif)">
        Federal Award Activity
      </h2>
      <p className="text-(--mp-body) mb-6 leading-relaxed">
        Federal contracting activity for {agency.name} across FY2016–FY2026,
        drawn from USAspending.gov.
      </p>

      {profile && (
        <div className="grid grid-cols-2 md:grid-cols-4 gap-3 mb-8">
          <div className="bg-white border border-(--mp-hair) rounded-lg p-4">
            <div className="text-xs text-(--mp-muted) uppercase tracking-wide mb-1">
              Total Obligated
            </div>
            <div className="text-xl font-bold text-(--mp-navy)">
              {fmtMoneyCompact(Number(profile.total_obligated))}
            </div>
          </div>
          <div className="bg-white border border-(--mp-hair) rounded-lg p-4">
            <div className="text-xs text-(--mp-muted) uppercase tracking-wide mb-1">
              Unique Recipients
            </div>
            <div className="text-xl font-bold text-(--mp-navy)">
              {Number(profile.recipient_count).toLocaleString()}
            </div>
          </div>
          <div className="bg-white border border-(--mp-hair) rounded-lg p-4">
            <div className="text-xs text-(--mp-muted) uppercase tracking-wide mb-1">
              NAICS Codes
            </div>
            <div className="text-xl font-bold text-(--mp-navy)">
              {Number(profile.naics_count).toLocaleString()}
            </div>
          </div>
          <div className="bg-white border border-(--mp-hair) rounded-lg p-4">
            <div className="text-xs text-(--mp-muted) uppercase tracking-wide mb-1">
              Transactions
            </div>
            <div className="text-xl font-bold text-(--mp-navy)">
              {Number(profile.transaction_count).toLocaleString()}
            </div>
          </div>
        </div>
      )}

      {topRecipients.length > 0 && (
        <div className="mb-8">
          <h3 className="text-sm font-semibold uppercase tracking-wider text-(--mp-navy) mb-3">
            Top {topRecipients.length} contractors selling to {label}
          </h3>
          <div className="overflow-x-auto rounded-lg border border-(--mp-hair) bg-white">
            <table className="w-full text-sm">
              <thead className="bg-(--mp-wash) text-xs uppercase tracking-wider text-(--mp-muted)">
                <tr>
                  <th className="text-left px-4 py-3">Contractor</th>
                  <th className="text-right px-4 py-3">Awards</th>
                  <th className="text-right px-4 py-3">% of Agency</th>
                  <th className="text-right px-4 py-3">Total Obligated</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-(--mp-hair)">
                {topRecipients.map((r) => {
                  const display = fmtCompanyName(r.recipient_name);
                  const slug = recipientSlug(r.recipient_name);
                  const total = Number(r.total_amount);
                  const pct =
                    agencyTotal > 0 ? (total / agencyTotal) * 100 : null;
                  return (
                    <tr key={r.recipient_uei} className="hover:bg-(--mp-wash)">
                      <td className="px-4 py-3 text-(--mp-body)">
                        <Link
                          href={`/contractors/${slug}`}
                          className="hover:text-(--mp-navy-hover) transition"
                        >
                          {display}
                        </Link>
                      </td>
                      <td className="px-4 py-3 text-right text-(--mp-body) whitespace-nowrap">
                        {Number(r.award_count).toLocaleString()}
                      </td>
                      <td className="px-4 py-3 text-right text-(--mp-body) whitespace-nowrap">
                        {pct !== null
                          ? `${pct < 0.1 ? '<0.1' : pct.toFixed(1)}%`
                          : '—'}
                      </td>
                      <td className="px-4 py-3 text-right font-(family-name:--mp-font-mono) font-semibold text-(--mp-navy) whitespace-nowrap">
                        {fmtMoneyCompact(total)}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {topNaics.length > 0 && (
        <div>
          <h3 className="text-sm font-semibold uppercase tracking-wider text-(--mp-navy) mb-3">
            Top {topNaics.length} NAICS codes at {label}
          </h3>
          <div className="overflow-x-auto rounded-lg border border-(--mp-hair) bg-white">
            <table className="w-full text-sm">
              <thead className="bg-(--mp-wash) text-xs uppercase tracking-wider text-(--mp-muted)">
                <tr>
                  <th className="text-left px-4 py-3">NAICS</th>
                  <th className="text-left px-4 py-3">Industry</th>
                  <th className="text-right px-4 py-3">Total Obligated</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-(--mp-hair)">
                {topNaics.map((n) => {
                  const codeContent = LINKABLE_NAICS.has(n.naics_code) ? (
                    <Link
                      href={`/naics/${n.naics_code}`}
                      className="hover:text-(--mp-navy-hover) transition"
                    >
                      {n.naics_code}
                    </Link>
                  ) : (
                    n.naics_code
                  );
                  return (
                    <tr key={n.naics_code} className="hover:bg-(--mp-wash)">
                      <td className="px-4 py-3 font-(family-name:--mp-font-mono) text-(--mp-body)">
                        {codeContent}
                      </td>
                      <td className="px-4 py-3 text-(--mp-body)">
                        {n.naics_description || '—'}
                      </td>
                      <td className="px-4 py-3 text-right font-(family-name:--mp-font-mono) font-semibold text-(--mp-navy) whitespace-nowrap">
                        {fmtMoneyCompact(Number(n.total_amount))}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </div>
      )}
    </div>
  );
}

// Parent → sub-agency rollup — the level the agency page was missing (Navy/Army/Air Force/DLA
// under DoD). New-map light styling. Renders only when we have real sub-agency rows.
function SubAgencies({ agency, subAgencies }: { agency: AgencySeo; subAgencies: SubAgencyRow[] }) {
  if (!subAgencies || subAgencies.length === 0) return null;
  const fmt = (n: number) => {
    if (n >= 1e9) return `$${(n / 1e9).toFixed(1)}B`;
    if (n >= 1e6) return `$${(n / 1e6).toFixed(1)}M`;
    return `$${(n / 1e3).toFixed(0)}K`;
  };
  const max = Math.max(...subAgencies.map((s) => Number(s.total_amount) || 0), 1);
  return (
    <div>
      <h2 className="text-2xl font-bold text-(--mp-ink) mb-1 font-(family-name:--mp-font-serif)">Sub-agencies that buy</h2>
      <p className="text-(--mp-muted) text-sm mb-4">
        The components inside {agency.name} doing the actual buying — where the contracting offices live.
      </p>
      <div className="rounded-lg border border-(--mp-hair) bg-white overflow-hidden">
        {subAgencies.map((s) => (
          <div key={s.awarding_sub_agency} className="flex items-center gap-4 px-5 py-3 border-b border-(--mp-hair) last:border-0">
            <div className="flex-1 min-w-0">
              <p className="font-bold text-[14px] text-(--mp-ink) truncate">{s.awarding_sub_agency}</p>
              <div className="mt-1.5 h-[6px] rounded bg-(--mp-wash) overflow-hidden">
                <div className="h-full rounded" style={{ width: `${Math.max(3, (Number(s.total_amount) / max) * 100)}%`, background: 'var(--mp-navy)' }} />
              </div>
            </div>
            <div className="flex-none text-right">
              <p className="font-bold text-[14px] text-(--mp-ink)">{fmt(Number(s.total_amount))}</p>
              <p className="text-[11.5px] text-(--mp-muted)">{Number(s.recipient_count).toLocaleString()} firms</p>
            </div>
          </div>
        ))}
      </div>
    </div>
  );
}

function HowMindyTracks({ agency }: { agency: AgencySeo }) {
  // Only what Mindy actually ingests for THIS agency (forecasts only where a forecast publisher exists). Directory
  // portals are "where to look" (listed above), never counted as feeds.
  const unique = mindyFeedsFor(agency);
  // Only portals that actually post opportunities are called "where to look" for opportunities.
  const posting = agency.procurement.secondarySources.filter((s) => classifyPortal(s) === 'posts');
  const portalCount = posting.length;
  // Some posting portals let you view openly but need a registration (or an invitation) to bid: say so.
  const someGated = posting.some((s) => s.access && s.access !== 'public');

  return (
    <div className="bg-(--mp-navy-wash) border border-(--mp-line) rounded-lg p-6">
      <div className="flex items-start gap-4">
        <div className="flex-shrink-0 w-10 h-10 rounded-lg bg-(--mp-navy) flex items-center justify-center">
          <span className="text-(--mp-surface) font-bold text-lg">M</span>
        </div>
        <div className="flex-1">
          <h2 className="text-sm font-semibold uppercase tracking-wider text-(--mp-navy) mb-3">
            How Mindy tracks {agency.abbreviation || agency.name}
          </h2>
          <p className="text-(--mp-body) leading-relaxed mb-3">
            Mindy pulls {agency.abbreviation || agency.name} opportunities
            from{' '}
            <span className="text-(--mp-navy) font-semibold">
              {unique.length} sources
            </span>{' '}
            every day — {unique.join(', ')} — then filters by your NAICS,
            set-aside eligibility, and location. New opportunities and
            recompete signals land in a single morning email.
          </p>
          {portalCount > 0 && (
            <p className="text-(--mp-muted) text-sm mb-2" data-testid="portals-not-monitored">
              The {portalCount} agency portal{portalCount === 1 ? '' : 's'} above that post{portalCount === 1 ? 's' : ''} opportunities
              {someGated ? ' (some need a registration to bid)' : ''}
              {portalCount === 1 ? ' is' : ' are'} where to look; Mindy does not monitor {portalCount === 1 ? 'it' : 'them'}.
            </p>
          )}
          <p className="text-(--mp-muted) text-sm">
            No more reading long solicitations to figure out if you&apos;re
            even eligible.
          </p>
        </div>
      </div>
    </div>
  );
}

function InlineCta({ agency }: { agency: AgencySeo }) {
  return (
    <div className="bg-white border border-(--mp-hair) rounded-lg p-6">
      <p className="text-(--mp-body) mb-4 leading-relaxed">
        Want {agency.abbreviation || agency.name} opportunities matched to
        your business, delivered every morning?
      </p>
      <Link
        href="/pricing"
        className="inline-block px-6 py-3 bg-(--mp-navy) hover:bg-(--mp-navy-hover) text-white rounded-lg font-semibold transition"
      >
        {TRIAL_CTA_LABEL}
      </Link>
    </div>
  );
}

function RelatedAgencies({
  related,
  group,
}: {
  related: AgencySeo[];
  group: AgencySeo['group'];
}) {
  if (related.length === 0) return null;
  return (
    <div className="bg-white border border-(--mp-hair) rounded-lg p-6">
      <h2 className="text-sm font-semibold uppercase tracking-wider text-(--mp-navy) mb-4">
        Related agencies
      </h2>
      <p className="text-xs text-(--mp-muted) mb-4">
        Other {labelForGroup(group)} buyers worth tracking.
      </p>
      <ul className="space-y-3">
        {related.map((r) => (
          <li key={r.slug}>
            <Link href={`/agencies/${r.slug}`} className="block group">
              <div className="text-(--mp-ink) font-semibold group-hover:text-(--mp-navy-hover) transition">
                {r.name}
              </div>
              {r.fy26BudgetB ? (
                <div className="text-(--mp-muted) text-xs mt-1">
                  ${r.fy26BudgetB.toLocaleString()}B FY26 ·{' '}
                  {r.abbreviation || 'Federal Agency'}
                </div>
              ) : (
                <div className="text-(--mp-muted) text-xs mt-1">
                  {r.abbreviation || 'Federal Agency'}
                </div>
              )}
            </Link>
          </li>
        ))}
      </ul>
    </div>
  );
}

const DOD_SLUG = 'department-of-defense';

/** Crawlable links into the per-record public pages: forecasts, recompetes and (DoD) offices. */
function Explore({ agency, forecasts }: { agency: AgencySeo; forecasts: RelatedForecast[] | null }) {
  const label = agency.abbreviation || agency.name;
  return (
    <div className="bg-white border border-(--mp-hair) rounded-lg p-6">
      <h2 className="text-sm font-semibold uppercase tracking-wider text-(--mp-navy) mb-4">Explore</h2>
      {forecasts && forecasts.length > 0 && (
        <>
          <p className="text-xs text-(--mp-muted) mb-3">Upcoming {label} forecasts</p>
          <ul className="space-y-2 mb-5">
            {forecasts.map((f) => (
              <li key={f.slug}>
                <Link href={`/forecasts/${f.slug}`} className="text-sm text-(--mp-ink) hover:text-(--mp-navy-hover) transition">
                  {f.title}
                </Link>
                {(f.period || f.value) && (
                  <div className="text-(--mp-muted) text-xs mt-0.5">{[f.period, f.value].filter(Boolean).join(' · ')}</div>
                )}
              </li>
            ))}
          </ul>
        </>
      )}
      <ul className="space-y-2 text-sm">
        {agency.slug === DOD_SLUG && (
          <li>
            <Link href="/offices" className="text-(--mp-navy) hover:underline">DoD buying offices by DoDAAC →</Link>
          </li>
        )}
        <li>
          <Link href="/forecasts" className="text-(--mp-navy) hover:underline">All agency forecasts →</Link>
        </li>
        <li>
          <Link href="/recompetes" className="text-(--mp-navy) hover:underline">Contracts expiring soon →</Link>
        </li>
      </ul>
    </div>
  );
}

function BackToIndex() {
  return (
    <Link
      href="/agencies"
      className="block bg-white border border-(--mp-hair) hover:border-(--mp-line) rounded-lg p-6 transition group"
    >
      <div className="text-(--mp-navy) text-sm font-semibold mb-1">
        ← Back to agency directory
      </div>
      <div className="text-(--mp-body) text-sm">
        Browse all {PUBLIC_AGENCY_COUNT} federal agencies.
      </div>
    </Link>
  );
}

/* --------------------------------- helpers -------------------------------- */

function formatPatternLabel(key: string): string {
  const map: Record<string, string> = {
    samPosted: 'SAM.gov posted',
    gsaSchedule: 'GSA Schedule',
    idiqVehicles: 'IDIQ vehicles',
    directAwards: 'Direct awards',
    seaport: 'SeaPort',
    sewp: 'NASA SEWP',
    research: 'Research awards',
    nihVehicles: 'NIH vehicles',
    eagleVehicles: 'EAGLE II',
    vaVehicles: 'VA vehicles',
    labContracts: 'Lab contracts',
    grants: 'Grants',
    gsaAdvantage: 'GSA Advantage',
    ebuy: 'GSA eBuy',
  };
  return map[key] ?? key.replace(/([A-Z])/g, ' $1').trim();
}

function formatSourceLabel(src: string): string {
  const map: Record<string, string> = {
    'sam.gov': 'SAM.gov',
    gsa_schedule: 'GSA Schedule',
    idiq_vehicles: 'IDIQ vehicles',
    nih_vehicles: 'NIH CIO-SP vehicles',
    eagle_ii: 'EAGLE II',
    va_vehicles: 'VA T4NG / FSS',
    nspires: 'NSPIRES (NASA)',
    sewp: 'NASA SEWP',
    seaport: 'SeaPort-NxG',
    lab_portals: 'National Lab portals',
    gsa_advantage: 'GSA Advantage',
    ebuy: 'GSA eBuy',
    grants: 'Grants.gov',
  };
  return map[src] ?? src.replace(/_/g, ' ');
}

function labelForGroup(group: AgencySeo['group']): string {
  switch (group) {
    case 'defense':
      return 'defense & homeland';
    case 'health':
      return 'health-sector';
    case 'civilian':
      return 'cabinet civilian';
    case 'independent':
      return 'independent';
    default:
      return 'small-agency';
  }
}

/* --------------------------------- JSON-LD -------------------------------- */

function buildJsonLd(agency: AgencySeo) {
  const url = `https://getmindy.ai/agencies/${agency.slug}`;

  // GovernmentOrganization is the closest schema.org type for a
  // federal agency. We add an `identifier` for the CGAC code so
  // Google can disambiguate (some agencies share names with state-
  // level orgs). Mindy is referenced as the publisher via its
  // canonical Organization @id from the root layout.
  const govOrg: Record<string, unknown> = {
    '@type': 'GovernmentOrganization',
    '@id': `${url}#agency`,
    name: agency.name,
    alternateName: agency.abbreviation || undefined,
    url,
    identifier: agency.cgac
      ? {
          '@type': 'PropertyValue',
          propertyID: 'CGAC',
          value: agency.cgac,
        }
      : undefined,
  };

  // If the agency is part of a Cabinet department, signal that
  // hierarchy so Google understands the parent-child relationship.
  const PARENT_DEPT: Record<string, { name: string; slug: string }> = {
    'corps-of-engineers-civil-works': {
      name: 'Department of Defense',
      slug: 'department-of-defense',
    },
  };
  const parent = PARENT_DEPT[agency.slug];
  if (parent) {
    govOrg.parentOrganization = {
      '@type': 'GovernmentOrganization',
      name: parent.name,
      url: `https://getmindy.ai/agencies/${parent.slug}`,
    };
  }

  return {
    '@context': 'https://schema.org',
    '@graph': [
      govOrg,
      {
        '@type': 'BreadcrumbList',
        itemListElement: [
          {
            '@type': 'ListItem',
            position: 1,
            name: 'Home',
            item: 'https://getmindy.ai',
          },
          {
            '@type': 'ListItem',
            position: 2,
            name: 'Agencies',
            item: 'https://getmindy.ai/agencies',
          },
          {
            '@type': 'ListItem',
            position: 3,
            name: agency.name,
            item: url,
          },
        ],
      },
      {
        '@type': 'WebPage',
        '@id': `${url}#webpage`,
        url,
        name: `${agency.name} Contract Opportunities`,
        about: { '@id': `${url}#agency` },
        isPartOf: {
          '@type': 'WebSite',
          '@id': 'https://getmindy.ai/#website',
        },
        publisher: {
          '@type': 'Organization',
          '@id': 'https://getmindy.ai/#organization',
        },
      },
    ],
  };
}
