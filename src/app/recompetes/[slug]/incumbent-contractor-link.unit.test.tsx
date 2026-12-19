/**
 * A /recompetes record page must not link an incumbent whose contractor URL lands on a
 * DIFFERENT company's page (TASKS Phase 0, "Two company pages open a different company's
 * page"; live 2026-12-16: /contractors/accenture-federal-services-llc 308s to the Novetta
 * Solutions page, which never says Accenture). Renders the REAL page through the REAL
 * contractor resolution (resolveContractor on a mocked KV). RED on main.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { DATA_VERSION } from '@/lib/bigquery/cache';
import type { RecompeteRecord } from '@/lib/seo/recompetes';

/** Seeded per test: the KV behind queryCached() — the contractor route's own cache. */
const kvRows = vi.hoisted(() => new Map<string, unknown>());

const RECORD = vi.hoisted((): RecompeteRecord => ({
  contract_id: 'CONT_AWD_1333BJ26F00184004_1344_1333BJ26A00180002_1344',
  piid: '1333BJ26F00184004',
  incumbent_name: 'ACCENTURE FEDERAL SERVICES LLC',
  incumbent_uei: 'H9L2X8BCN4K7',
  awarding_agency: 'Department of Commerce',
  awarding_sub_agency: 'U.S. Patent and Trademark Office',
  awarding_office: null,
  naics_code: '541512',
  naics_description: 'COMPUTER SYSTEMS DESIGN SERVICES',
  psc_code: null,
  psc_description: null,
  description: 'IT modernization support services',
  total_obligation: 4905637,
  potential_total_value: 4905637,
  period_of_performance_start: '2020-10-01',
  period_of_performance_current_end: '2027-09-30',
  place_of_performance_state: 'VA',
  place_of_performance_city: 'Alexandria',
  contract_type: 'FIRM FIXED PRICE',
  set_aside: null,
  last_synced_at: null,
  award_kind: 'standalone_contract',
  parent_vehicle_piid: null,
}));

vi.mock('@vercel/kv', () => ({
  kv: {
    get: vi.fn(async (key: string) => (kvRows.has(key) ? kvRows.get(key) : null)),
    mget: vi.fn(async (...keys: string[]) => keys.map((k) => (kvRows.has(k) ? kvRows.get(k) : null))),
    set: vi.fn(async () => 'OK'),
    sadd: vi.fn(async () => 1),
    zincrby: vi.fn(async () => 1),
    scan: vi.fn(async () => [0, []]),
  },
}));

vi.mock('@/components/MemberAwareCta', () => ({ default: () => null }));

vi.mock('@/lib/seo/award-links', () => ({
  awardHref: (id: string) => `/awards/${id}`,
  isLinkableAwardId: () => false,
  servableAwardIds: async () => new Set<string>(),
}));

vi.mock('@/lib/seo/recompetes', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/seo/recompetes')>();
  return {
    ...actual,
    getRecompeteById: vi.fn(async () => RECORD),
    getRecompeteChangeCount: vi.fn(async () => 0),
    getOtherAgencyRecompetes: vi.fn(async () => []),
  };
});

import RecompetePage from './page';
import { recompeteSlug } from '@/lib/seo/recompetes';

const canonicalOfKey = (slug: string) => `bq:${DATA_VERSION}:rollup:canonical-of:${slug}:v3-merged`;
const rollupKey = (slug: string) => `bq:${DATA_VERSION}:rollup:by-slug:${slug}:v2-merged`;

function seedCanonical(aliasSlug: string, canonicalSlug: string): void {
  kvRows.set(canonicalOfKey(aliasSlug), [{ requested_slug: aliasSlug, canonical_slug: canonicalSlug }]);
}

function seedRollup(slug: string, rollupName: string): void {
  kvRows.set(rollupKey(slug), [{
    rollup_uei: 'PARENTUEI000001', rollup_name: rollupName, canonical_slug: slug,
    child_ueis: ['CHILDUEI000001'], child_count: 1, cage_code: null, address: null,
    city: null, state: null, zip: null, country: null,
    total_obligated: 1, award_count: 1, transaction_count: 1,
    first_action_date: null, last_action_date: '2026-01-15',
    distinct_agency_count: 1, distinct_naics_count: 1,
  }]);
}

async function renderRecord(): Promise<string> {
  const element = await RecompetePage({ params: Promise.resolve({ slug: recompeteSlug(RECORD) }) });
  return renderToStaticMarkup(element);
}

describe('/recompetes/[slug] incumbent contractor link', () => {
  beforeEach(() => {
    kvRows.clear();
    RECORD.incumbent_name = 'ACCENTURE FEDERAL SERVICES LLC';
  });

  it('does not link an incumbent whose contractor URL lands on a different company (RED on main)', async () => {
    seedCanonical('accenture-federal-services-llc', 'novetta-solutions-llc');
    seedRollup('novetta-solutions-llc', 'Novetta Solutions, LLC');
    const html = await renderRecord();
    expect(html).not.toContain('href="/contractors/accenture-federal-services-llc"');
    // The incumbent itself stays on the page — only the link is dropped.
    expect(html).toMatch(/accenture federal services/i);
  });

  it('keeps the link when the landing page names the same company', async () => {
    RECORD.incumbent_name = 'LOCKHEED MARTIN CORPORATION';
    seedCanonical('lockheed-martin-corporation', 'lockheed-martin-corp');
    seedRollup('lockheed-martin-corp', 'Lockheed Martin Corp');
    const html = await renderRecord();
    expect(html).toContain('href="/contractors/lockheed-martin-corporation"');
  });

  it('keeps the link when the route serves the slug directly (200, no redirect) even though an alias row exists', async () => {
    seedRollup('accenture-federal-services-llc', 'Accenture Federal Services LLC');
    seedCanonical('accenture-federal-services-llc', 'novetta-solutions-llc');
    seedRollup('novetta-solutions-llc', 'Novetta Solutions, LLC');
    const html = await renderRecord();
    expect(html).toContain('href="/contractors/accenture-federal-services-llc"');
  });

  it('keeps the link when the cache is cold — fail open', async () => {
    const html = await renderRecord();
    expect(html).toContain('href="/contractors/accenture-federal-services-llc"');
  });
});
