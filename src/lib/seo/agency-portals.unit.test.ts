/**
 * Agency pages describe a directory of procurement portals: "where to look", never a feed Mindy ingests, and each entry
 * is presented by what it records (listsOpps / access), never as "posts opportunities" when it does not.
 */
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { AGENCIES_SEO } from '@/data/agencies-seo';
import { classifyPortal, groupPortals, mindyFeedsFor } from './agency-portals';

const all = AGENCIES_SEO.flatMap((a) => a.procurement.secondarySources);
const byName = (needle: string) => all.find((s) => s.name.includes(needle));

describe('classifyPortal on the generated agency data', () => {
  it('Treasury OSDBU (listsOpps false, public) is INFORMATION, never a place opportunities are posted', () => {
    expect(classifyPortal(byName('Treasury OSDBU')!)).toBe('information');
  });
  it('labs: posting portals post; SAM-routed and registration-only labs are labelled as such', () => {
    expect(classifyPortal(byName('Los Alamos')!)).toBe('posts');
    expect(classifyPortal(byName('Argonne')!)).toBe('sam_routed');
    expect(classifyPortal(byName('Fermilab')!)).toBe('registration');
  });
  it('an older entry that records neither field is UNVERIFIED (no posting claim)', () => {
    const legacy = all.find((s) => s.listsOpps === undefined && !s.access);
    expect(legacy).toBeTruthy();
    expect(classifyPortal(legacy!)).toBe('unverified');
  });
  it('groupPortals drops empty groups and keeps every entry exactly once', () => {
    const doe = AGENCIES_SEO.find((a) => /ENERGY/i.test(a.name))!.procurement.secondarySources;
    const groups = groupPortals(doe);
    expect(groups.reduce((n, g) => n + g.items.length, 0)).toBe(doe.length);
    expect(groups.every((g) => g.items.length > 0)).toBe(true);
  });
});

describe('agency page claims', () => {
  const page = readFileSync(`${process.cwd()}/src/app/agencies/[slug]/page.tsx`, 'utf8');
  it('"How Mindy tracks" names only what Mindy ingests for THAT agency, and counts only posting portals', () => {
    const fn = page.slice(page.indexOf('function HowMindyTracks'), page.indexOf('function InlineCta'));
    expect(fn).toContain('const unique = mindyFeedsFor(agency);');
    expect(fn).not.toMatch(/secondarySources\.map/);
    expect(fn).toMatch(/const posting = agency\.procurement\.secondarySources\.filter\(\(s\) => classifyPortal\(s\) === 'posts'\);/);
    expect(fn).toContain('Mindy does not monitor');
    // posting portals that need a registration to bid are qualified, never presented as fully open
    expect(fn).toMatch(/const someGated = posting\.some\(\(s\) => s\.access && s\.access !== 'public'\);/);
    expect(fn).toContain("(some need a registration to bid)");
  });
  it('on the DOE data, some posting portals are registration-gated (so the qualifier shows) and Fermilab is not counted as posting', () => {
    const doe = AGENCIES_SEO.find((a) => /ENERGY/i.test(a.name))!.procurement.secondarySources;
    const posting = doe.filter((s) => classifyPortal(s) === 'posts');
    expect(posting.some((s) => s.access && s.access !== 'public')).toBe(true);
    expect(posting.some((s) => /Fermilab/.test(s.name))).toBe(false);
  });
  it('the portal list renders by group, not under one "they post opportunities" heading', () => {
    expect(page).toContain('groupPortals(secondarySources).map(');
    expect(page).not.toContain("These channels post opportunities you won&apos;t find on SAM.gov");
  });
});

describe('mindyFeedsFor (per-agency ingested feeds)', () => {
  it('CPSC has no forecast publisher: no "agency forecasts" claim', () => {
    expect(mindyFeedsFor({ name: 'Consumer Product Safety Commission', abbreviation: 'CPSC' })).toEqual(['SAM.gov', 'recompete signals from expiring contracts']);
  });
  it('an agency we hold forecasts for (DOE) lists them; a partial one (DoD) says so', () => {
    expect(mindyFeedsFor({ name: 'Department of Energy', abbreviation: 'DOE' })).toContain('agency forecasts');
    expect(mindyFeedsFor({ name: 'Department of Defense', abbreviation: 'DOD' })).toContain('agency forecasts (some components)');
  });
});

describe('generator: listsOpps is a boolean or not recorded', () => {
  it('a non-boolean listsOpps fails the build; missing/null stays unverified', () => {
    const gen = readFileSync(`${process.cwd()}/scripts/build-agencies-seo.py`, 'utf8');
    expect(gen).toMatch(/if s\.get\('listsOpps'\) is not None:\s*\n\s*if not isinstance\(s\['listsOpps'\], bool\):\s*\n\s*sys\.exit\(/);
  });
});

