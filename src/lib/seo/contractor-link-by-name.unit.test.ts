/** Decision table for contractorHrefForName — the wrong-company gate for name-derived
 * /contractors links (the /recompetes record-page defect, TASKS Phase 0, 2026-12-16). The two
 * live cases are fixtures here: Accenture Federal Services → Novetta Solutions; ASRC
 * Earthworks → Arctic Slope Regional Corporation. */
import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import type { RollupProfile } from '@/lib/bigquery/recipients';
import type { ContractorResolution } from '@/lib/seo/contractor-resolve';
import { contractorHrefForName, type ContractorLinkDeps } from './contractor-link-by-name';

function deps(resolution: ContractorResolution, landingName: string | null): ContractorLinkDeps & { landingProfile: ReturnType<typeof vi.fn> } {
  return {
    resolve: vi.fn(async () => resolution),
    landingProfile: vi.fn(async () =>
      landingName == null ? null : ({ rollup_name: landingName } as Pick<RollupProfile, 'rollup_name'>),
    ),
  };
}

const redirect = (slug: string): ContractorResolution => ({ kind: 'redirect', slug });
const found: ContractorResolution = { kind: 'found', recipient: {} as RollupProfile, liveBq: false };

describe('contractorHrefForName', () => {
  it('drops the link when the landing page names a different company (live case: Accenture → Novetta)', async () => {
    const d = deps(redirect('novetta-solutions-llc'), 'Novetta Solutions, LLC');
    expect(await contractorHrefForName('ACCENTURE FEDERAL SERVICES LLC', d)).toBeNull();
  });

  it('drops the link for the second live case (ASRC Earthworks → Arctic Slope Regional Corporation)', async () => {
    const d = deps(redirect('arctic-slope-regional-corporation'), 'Arctic Slope Regional Corporation');
    expect(await contractorHrefForName('ASRC EARTHWORKS LLC', d)).toBeNull();
  });

  it('keeps the link when the landing page names the same company (legal-suffix variant)', async () => {
    const d = deps(redirect('lockheed-martin-corp'), 'Lockheed Martin Corp');
    expect(await contractorHrefForName('LOCKHEED MARTIN CORPORATION', d)).toBe('/contractors/lockheed-martin-corporation');
  });

  it('keeps the link when the route serves the slug directly — 200, no redirect (PR #3493 over-breadth case)', async () => {
    const d = deps(found, null);
    expect(await contractorHrefForName('LANGUAGE LINE LLC', d)).toBe('/contractors/language-line-llc');
    expect(d.landingProfile).not.toHaveBeenCalled(); // no redirect → the landing name is never consulted
  });

  it('keeps the link when the resolution is unknown — cold cache, fail open', async () => {
    const d = deps({ kind: 'unavailable', reason: 'cold-budget-exhausted' }, null);
    expect(await contractorHrefForName('SOME COLD INCUMBENT LLC', d)).toBe('/contractors/some-cold-incumbent-llc');
    expect(d.landingProfile).not.toHaveBeenCalled();
  });

  it('keeps a confirmed-not-found slug — dead links are PR #3475\'s gate, not this one', async () => {
    const d = deps({ kind: 'not_found' }, null);
    expect(await contractorHrefForName('NOBODY HOLDINGS LLC', d)).toBe('/contractors/nobody-holdings-llc');
  });

  it('keeps the link when the landing profile carries no stored name', async () => {
    const d = deps(redirect('novetta-solutions-llc'), null);
    expect(await contractorHrefForName('ACCENTURE FEDERAL SERVICES LLC', d)).toBe('/contractors/accenture-federal-services-llc');
  });

  it('returns null for no company name — the caller renders "Not stated" either way', async () => {
    const d = deps(redirect('novetta-solutions-llc'), 'Novetta Solutions, LLC');
    expect(await contractorHrefForName(null, d)).toBeNull();
    expect(await contractorHrefForName('', d)).toBeNull();
    expect(d.resolve).not.toHaveBeenCalled();
  });
});

describe('the /recompetes record page routes its incumbent link through the gate', () => {
  it('uses contractorHrefForName and keeps no inline alias lookup of its own', () => {
    const src = readFileSync('src/app/recompetes/[slug]/page.tsx', 'utf8');
    expect(src).toContain('contractorHrefForName(');
    expect(src).not.toContain('resolveCanonicalSlug(');
  });
});
