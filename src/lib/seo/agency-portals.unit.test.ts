/**
 * Agency pages describe a directory of procurement portals: "where to look", never a feed Mindy ingests, and each entry
 * is presented by what it records (listsOpps / access), never as "posts opportunities" when it does not.
 */
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { AGENCIES_SEO } from '@/data/agencies-seo';
import { classifyPortal, groupPortals, MINDY_INGESTED_FEEDS } from './agency-portals';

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
  it('"How Mindy tracks" counts only ingested feeds, never directory portals', () => {
    const fn = page.slice(page.indexOf('function HowMindyTracks'), page.indexOf('function InlineCta'));
    expect(fn).toContain('const unique = [...MINDY_INGESTED_FEEDS];');
    expect(fn).not.toMatch(/secondarySources\.map/);
    expect(fn).toContain('Mindy does not monitor');
    expect(MINDY_INGESTED_FEEDS).toHaveLength(3);
  });
  it('the portal list renders by group, not under one "they post opportunities" heading', () => {
    expect(page).toContain('groupPortals(secondarySources).map(');
    expect(page).not.toContain("These channels post opportunities you won&apos;t find on SAM.gov");
  });
});
