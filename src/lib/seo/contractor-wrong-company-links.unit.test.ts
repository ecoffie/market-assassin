/**
 * The /awards wrong-company contractor gate (see contractor-wrong-company-links.ts).
 *
 * The KV shape asserted here is the one the production /contractors resolver caches under
 * seoCacheKeys.canonicalOf(slug): the result rows of CANONICAL_SLUG_SQL,
 * [{ requested_slug, canonical_slug }]. A cached [] is the resolver's confirmed "no
 * redirect"; null is a cold key.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

const { mget, canonicalRows } = vi.hoisted(() => ({
  mget: vi.fn(),
  canonicalRows: new Map<string, unknown[]>(),
}));

vi.mock('@vercel/kv', () => ({ kv: { mget: (...keys: string[]) => mget(...keys) } }));

import { wrongCompanyContractorSlugs } from './contractor-wrong-company-links';
import { DATA_VERSION } from '@/lib/bigquery/cache';
import { seoCacheKeys } from '@/lib/bigquery/recipients';

const keyOf = (slug: string) => `bq:${DATA_VERSION}:${seoCacheKeys.canonicalOf(slug)}`;

/** Seed the KV row the /contractors resolver would have cached for this slug. */
function setRows(slug: string, rows: unknown) {
  canonicalRows.set(keyOf(slug), rows as unknown[]);
}

describe('wrongCompanyContractorSlugs', () => {
  beforeEach(() => {
    canonicalRows.clear();
    mget.mockReset();
    mget.mockImplementation(async (...keys: string[]) => keys.map((k) => canonicalRows.get(k) ?? null));
  });

  it('flags slugs confirmed to redirect to a page named after a DIFFERENT company', async () => {
    // The two live Guardian findings (2026-12-14): sibling-company rollups.
    setRows('accenture-federal-services-llc', [
      { requested_slug: 'accenture-federal-services-llc', canonical_slug: 'novetta-solutions-llc' },
    ]);
    setRows('sureste-properties-inc', [
      { requested_slug: 'sureste-properties-inc', canonical_slug: 'prime-metroline-holdings-inc' },
    ]);

    const out = await wrongCompanyContractorSlugs(['accenture-federal-services-llc', 'sureste-properties-inc']);
    expect([...out].sort()).toEqual(['accenture-federal-services-llc', 'sureste-properties-inc']);
  });

  it('keeps a legal-suffix variant of the SAME company linked (lockheed-martin-corporation -> lockheed-martin-corp)', async () => {
    setRows('lockheed-martin-corporation', [
      { requested_slug: 'lockheed-martin-corporation', canonical_slug: 'lockheed-martin-corp' },
    ]);
    setRows('rtx-corporation', [{ requested_slug: 'rtx-corporation', canonical_slug: 'rtx-corp' }]);

    const out = await wrongCompanyContractorSlugs(['lockheed-martin-corporation', 'rtx-corporation']);
    expect(out.size).toBe(0);
  });

  it('keeps a slug that resolves to itself, a confirmed no-redirect, and a cold key', async () => {
    setRows('direct-hit', [{ requested_slug: 'direct-hit', canonical_slug: 'direct-hit' }]);
    setRows('confirmed-none', []); // resolver answered: no redirect for this slug
    // cold-slug: no KV row at all -> null -> unknown, not confirmed-wrong

    const out = await wrongCompanyContractorSlugs(['direct-hit', 'confirmed-none', 'cold-slug']);
    expect(out.size).toBe(0);
  });

  it('fails OPEN (empty set) on a KV error: a unreadable cache never unlinks a contractor', async () => {
    mget.mockRejectedValueOnce(new Error('KV down'));
    const out = await wrongCompanyContractorSlugs(['accenture-federal-services-llc']);
    expect(out.size).toBe(0);
  });

  it('deduplicates slugs and makes no KV call for empty input', async () => {
    setRows('accenture-federal-services-llc', [
      { requested_slug: 'accenture-federal-services-llc', canonical_slug: 'novetta-solutions-llc' },
    ]);
    const out = await wrongCompanyContractorSlugs([
      'accenture-federal-services-llc',
      'accenture-federal-services-llc',
      '',
      null,
      undefined,
    ]);
    expect([...out]).toEqual(['accenture-federal-services-llc']);
    expect(mget).toHaveBeenCalledTimes(1);

    const none = await wrongCompanyContractorSlugs([]);
    expect(none.size).toBe(0);
    expect(mget).toHaveBeenCalledTimes(1); // no second call
  });
});
