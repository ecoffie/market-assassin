/**
 * The /awards wrong-company contractor gate (see contractor-wrong-company-links.ts).
 *
 * The KV shapes asserted here are the ones the production /contractors resolver caches under:
 *   - seoCacheKeys.canonicalOf(slug): [{ requested_slug, canonical_slug }] ([] = no redirect)
 *   - seoCacheKeys.rollupBySlug(slug): [RollupProfile] ([] = no rollup)
 *   - seoCacheKeys.recipientBySlug(slug): [RecipientProfile] ([] = no single-UEI recipient)
 * A cached [] is the source's confirmed empty answer; null is a cold key.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

const { mget, kvRows } = vi.hoisted(() => ({
  mget: vi.fn(),
  kvRows: new Map<string, unknown[]>(),
}));

vi.mock('@vercel/kv', () => ({ kv: { mget: (...keys: string[]) => mget(...keys) } }));

import { wrongCompanyContractorSlugs } from './contractor-wrong-company-links';
import { DATA_VERSION } from '@/lib/bigquery/cache';
import { seoCacheKeys } from '@/lib/bigquery/recipients';

const kvKey = (cacheKey: string) => `bq:${DATA_VERSION}:${cacheKey}`;

function setCanonical(slug: string, rows: unknown[]) {
  kvRows.set(kvKey(seoCacheKeys.canonicalOf(slug)), rows);
}

function setRollup(
  slug: string,
  rollupUei: string,
  rollupName: string,
  childUeis: string[],
) {
  kvRows.set(kvKey(seoCacheKeys.rollupBySlug(slug)), [
    {
      rollup_uei: rollupUei,
      rollup_name: rollupName,
      canonical_slug: slug,
      child_ueis: childUeis,
      child_count: childUeis.length,
    },
  ]);
}

function setEmptyRollup(slug: string) {
  kvRows.set(kvKey(seoCacheKeys.rollupBySlug(slug)), []);
}

function setRecipient(slug: string, recipientUei: string, recipientName: string, parentUei: string | null) {
  kvRows.set(kvKey(seoCacheKeys.recipientBySlug(slug)), [
    {
      recipient_uei: recipientUei,
      recipient_name: recipientName,
      parent_uei: parentUei,
    },
  ]);
}

describe('wrongCompanyContractorSlugs', () => {
  beforeEach(() => {
    kvRows.clear();
    mget.mockReset();
    mget.mockImplementation(async (...keys: string[]) => keys.map((k) => kvRows.get(k) ?? null));
  });

  it('flags slugs confirmed to redirect to a page named after a DIFFERENT company', async () => {
    // The two live Guardian findings (2026-12-14): sibling-company rollups.
    // Case 1: single-registration subsidiary whose UEI passes confirmedFamilyOf -> 308s to Novetta.
    setEmptyRollup('accenture-federal-services-llc');
    setRecipient(
      'accenture-federal-services-llc',
      'ACCENTURE001',
      'ACCENTURE FEDERAL SERVICES LLC',
      'NOVETTAPAR01',
    );
    setCanonical('accenture-federal-services-llc', [
      { requested_slug: 'accenture-federal-services-llc', canonical_slug: 'novetta-solutions-llc' },
    ]);
    setRollup('novetta-solutions-llc', 'NOVETTAPAR01', 'Novetta Solutions, LLC', [
      'NOVETTAPAR01',
      'ACCENTURE001',
    ]);

    // Case 2: alias with no own rollup/recipient and a serveable target rollup -> 308s to Prime Metroline.
    setEmptyRollup('sureste-properties-inc');
    setCanonical('sureste-properties-inc', [
      { requested_slug: 'sureste-properties-inc', canonical_slug: 'prime-metroline-holdings-inc' },
    ]);
    setRollup('prime-metroline-holdings-inc', 'PRIMEPAR0001', 'Prime Metroline Holdings, INC.', [
      'PRIMEPAR0001',
      'SURESTE00001',
    ]);

    const out = await wrongCompanyContractorSlugs([
      'accenture-federal-services-llc',
      'sureste-properties-inc',
    ]);
    expect([...out].sort()).toEqual(['accenture-federal-services-llc', 'sureste-properties-inc']);
  });

  it('keeps same-name DIFFERENT company linked when single-registration hit fails confirmedFamilyOf (PR #3493 P2)', async () => {
    // Live P2 regression (/contractors/language-line-llc): canonical-of points to a differently
    // named rollup, but the slug's single-UEI registration is NOT in that family's child_ueis,
    // so resolveContractor serves 200 on the slug itself with no redirect.
    setEmptyRollup('language-line-llc');
    setRecipient('language-line-llc', 'LANGLINE0001', 'LANGUAGE LINE LLC', 'LANGLINEPAR1');
    setCanonical('language-line-llc', [
      { requested_slug: 'language-line-llc', canonical_slug: 'telelanguage-services-inc' },
    ]);
    setRollup('telelanguage-services-inc', 'TELELANGPAR1', 'Telelanguage Services Inc', [
      'TELELANGPAR1',
      'OTHERCHILD01',
    ]);

    const out = await wrongCompanyContractorSlugs(['language-line-llc']);
    expect(out.size).toBe(0);
  });

  it('keeps single-registration hit linked when target family holds UEI only via name merge (not own parent)', async () => {
    // Live P2 regression (/contractors/northrop-grumman-systems-corporation): target family
    // includes the UEI only through a name merge (keyed by a different rollup_uei than the
    // registration's own SAM parent), so confirmedFamilyOf returns null and the route serves 200.
    setEmptyRollup('northrop-grumman-systems-corporation');
    setRecipient(
      'northrop-grumman-systems-corporation',
      'NGSC00000001',
      'NORTHROP GRUMMAN SYSTEMS CORPORATION',
      'NGPARENT0001',
    );
    setCanonical('northrop-grumman-systems-corporation', [
      { requested_slug: 'northrop-grumman-systems-corporation', canonical_slug: 'unrelated-merge-rollup-inc' },
    ]);
    setRollup('unrelated-merge-rollup-inc', 'OTHERPARENT1', 'Unrelated Merge Rollup Inc', [
      'OTHERPARENT1',
      'NGPARENT0001',
      'NGSC00000001',
    ]);

    const out = await wrongCompanyContractorSlugs(['northrop-grumman-systems-corporation']);
    expect(out.size).toBe(0);
  });

  it('keeps slug linked when it has its own rollup profile (serves 200 directly, never redirects)', async () => {
    setRollup('own-rollup-llc', 'OWNROLLUP001', 'Own Rollup LLC', ['OWNROLLUP001']);
    setCanonical('own-rollup-llc', [
      { requested_slug: 'own-rollup-llc', canonical_slug: 'different-company-inc' },
    ]);
    setRollup('different-company-inc', 'DIFFCO000001', 'Different Company Inc', ['DIFFCO000001']);

    const out = await wrongCompanyContractorSlugs(['own-rollup-llc']);
    expect(out.size).toBe(0);
  });

  it('keeps slug linked when the canonical target rollup is cold/unserveable (no redirect issued)', async () => {
    setEmptyRollup('orphan-alias-llc');
    setCanonical('orphan-alias-llc', [
      { requested_slug: 'orphan-alias-llc', canonical_slug: 'cold-target-inc' },
    ]);
    // cold-target-inc has no cached rollup -> serveableCanonical() returns null -> route does not 308.

    const out = await wrongCompanyContractorSlugs(['orphan-alias-llc']);
    expect(out.size).toBe(0);
  });

  it('keeps a legal-suffix variant of the SAME company linked (lockheed-martin-corporation -> lockheed-martin-corp)', async () => {
    setCanonical('lockheed-martin-corporation', [
      { requested_slug: 'lockheed-martin-corporation', canonical_slug: 'lockheed-martin-corp' },
    ]);
    setCanonical('rtx-corporation', [{ requested_slug: 'rtx-corporation', canonical_slug: 'rtx-corp' }]);

    const out = await wrongCompanyContractorSlugs(['lockheed-martin-corporation', 'rtx-corporation']);
    expect(out.size).toBe(0);
    // Same-company suffix variants never trigger the second KV batch.
    expect(mget).toHaveBeenCalledTimes(1);
  });

  it('keeps a slug that resolves to itself, a confirmed no-redirect, and a cold key', async () => {
    setCanonical('direct-hit', [{ requested_slug: 'direct-hit', canonical_slug: 'direct-hit' }]);
    setCanonical('confirmed-none', []); // resolver answered: no redirect for this slug
    // cold-slug: no KV row at all -> null -> unknown, not confirmed-wrong

    const out = await wrongCompanyContractorSlugs(['direct-hit', 'confirmed-none', 'cold-slug']);
    expect(out.size).toBe(0);
    expect(mget).toHaveBeenCalledTimes(1);
  });

  it('fails OPEN (empty set) on a KV error: an unreadable cache never unlinks a contractor', async () => {
    mget.mockRejectedValueOnce(new Error('KV down'));
    const out = await wrongCompanyContractorSlugs(['accenture-federal-services-llc']);
    expect(out.size).toBe(0);
  });

  it('fails OPEN (empty set) when the second KV batch fails', async () => {
    setCanonical('accenture-federal-services-llc', [
      { requested_slug: 'accenture-federal-services-llc', canonical_slug: 'novetta-solutions-llc' },
    ]);
    mget
      .mockImplementationOnce(async (...keys: string[]) => keys.map((k) => kvRows.get(k) ?? null))
      .mockRejectedValueOnce(new Error('KV second batch down'));

    const out = await wrongCompanyContractorSlugs(['accenture-federal-services-llc']);
    expect(out.size).toBe(0);
  });

  it('deduplicates slugs and makes no KV call for empty input', async () => {
    setCanonical('accenture-federal-services-llc', [
      { requested_slug: 'accenture-federal-services-llc', canonical_slug: 'novetta-solutions-llc' },
    ]);
    setRollup('novetta-solutions-llc', 'NOVETTAPAR01', 'Novetta Solutions, LLC', [
      'NOVETTAPAR01',
      'ACCENTURE001',
    ]);
    const out = await wrongCompanyContractorSlugs([
      'accenture-federal-services-llc',
      'accenture-federal-services-llc',
      '',
      null,
      undefined,
    ]);
    expect([...out]).toEqual(['accenture-federal-services-llc']);
    expect(mget).toHaveBeenCalledTimes(2);
    // First batch reads only the single deduplicated canonical-of key.
    expect(mget.mock.calls[0]).toEqual([kvKey(seoCacheKeys.canonicalOf('accenture-federal-services-llc'))]);

    const none = await wrongCompanyContractorSlugs([]);
    expect(none.size).toBe(0);
    expect(mget).toHaveBeenCalledTimes(2); // no third call
  });
});
