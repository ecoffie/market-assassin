/**
 * /awards contractor links must not send a customer to a DIFFERENT company's page.
 *
 * Guardian evidence (2026-12-14 10:05 ET): /contractors/accenture-federal-services-llc 308s to
 * /contractors/novetta-solutions-llc — a sibling company's page whose body never mentions
 * Accenture — and /contractors/sureste-properties-inc 308s to
 * /contractors/prime-metroline-holdings-inc. The awards themselves ARE on the landing pages;
 * the link label simply names a company the destination page never names.
 *
 * These tests render the live page component with the production KV shape for those slugs —
 * the canonical-redirect rows the /contractors resolver cached when it answered them — and
 * assert that a confirmed mismatch renders as plain text while everything else keeps its link.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';

const { latestRows, canonicalRows, rollupRows, recipientRows, coldUeis, sadd } = vi.hoisted(() => ({
  coldUeis: new Set<string>(),
  sadd: vi.fn(),
  latestRows: [] as Array<Record<string, string>>,
  canonicalRows: new Map<string, Array<{ requested_slug: string; canonical_slug: string }>>(),
  rollupRows: new Map<string, Array<Record<string, unknown>>>(),
  recipientRows: new Map<string, Array<Record<string, unknown>>>(),
}));

vi.mock('@vercel/kv', () => {
  // One dispatcher for every KV read on this page. Award-detail keys
  // (servableAwardIds) answer null → the PIID renders as text, which these tests do not
  // assert on. Contractor resolver keys answer from the fixture maps.
  const read = (k: string) => {
    const canonicalSlug = /:rollup:canonical-of:([^:]+):/.exec(k)?.[1];
    if (canonicalSlug) return canonicalRows.get(canonicalSlug) ?? null;
    const rollupSlug = /:rollup:by-slug:([^:]+):/.exec(k)?.[1];
    if (rollupSlug) return rollupRows.get(rollupSlug) ?? null;
    const recipientSlug = /:recipient:by-slug:([^:]+):/.exec(k)?.[1];
    if (recipientSlug) return recipientRows.get(recipientSlug) ?? null;
    // Core award sections are warm unless a test marks the company cold.
    const sectionUei = /:rollup:([^:]+):(?:yearly-totals|recent-awards:25):/.exec(k)?.[1];
    if (sectionUei) return coldUeis.has(sectionUei) ? null : [{}];
    return null;
  };
  return {
    kv: {
      get: async (k: string) => read(k),
      mget: async (...keys: string[]) => keys.map(read),
      sadd,
      zincrby: vi.fn(),
    },
  };
});

vi.mock('@/components/MeetMindyStrip', () => ({ default: () => null }));

vi.mock('@/lib/bigquery/awards', () => ({
  getLatestAwards: vi.fn(async () => [...latestRows]),
  getLargestAwards: vi.fn(async () => []),
  awardListKey: (kind: string, n: number) => `awards:${kind}:${n}`,
}));

import AwardsLanding from './page';

// Fixture date is deliberately far outside the near-now window (audit-test-clock.mjs);
// the row date is only formatted for display.
const row = (award_id: string, recipient_name: string) => ({
  award_id,
  piid: 'TESTPIID0001',
  recipient_name,
  awarding_agency: 'DEPT OF DEFENSE',
  naics_code: '541512',
  obligation_amount: '123456.78',
  action_date: '2026-04-01',
});

describe('/awards contractor links land on the company they name', () => {
  beforeEach(() => {
    latestRows.length = 0;
    canonicalRows.clear();
    rollupRows.clear();
    recipientRows.clear();
    coldUeis.clear();
    sadd.mockReset();
  });

  it('a recipient confirmed to redirect to a DIFFERENT company renders as plain text, not a link', async () => {
    latestRows.push(
      row('CONT_AWD_19AQMM26F7062_1900_19AQMM23A0218_1900', 'Accenture Federal Services LLC'),
      row('CONT_AWD_TEST_SURESTE_0001', 'Sureste Properties Inc'),
    );
    // The exact resolver rows the production /contractors route caches for these slugs:
    // Accenture is a confirmed child registration of Novetta's rollup; Sureste is an alias
    // pointing at Prime Metroline's serveable rollup. Both 308 to a differently named page.
    rollupRows.set('accenture-federal-services-llc', []);
    recipientRows.set('accenture-federal-services-llc', [
      {
        recipient_uei: 'ACCENTURE001',
        recipient_name: 'ACCENTURE FEDERAL SERVICES LLC',
        parent_uei: 'NOVETTAPAR01',
      },
    ]);
    canonicalRows.set('accenture-federal-services-llc', [
      { requested_slug: 'accenture-federal-services-llc', canonical_slug: 'novetta-solutions-llc' },
    ]);
    rollupRows.set('novetta-solutions-llc', [
      {
        rollup_uei: 'NOVETTAPAR01',
        rollup_name: 'Novetta Solutions, LLC',
        canonical_slug: 'novetta-solutions-llc',
        child_ueis: ['NOVETTAPAR01', 'ACCENTURE001'],
        child_count: 2,
      },
    ]);

    rollupRows.set('sureste-properties-inc', []);
    canonicalRows.set('sureste-properties-inc', [
      { requested_slug: 'sureste-properties-inc', canonical_slug: 'prime-metroline-holdings-inc' },
    ]);
    rollupRows.set('prime-metroline-holdings-inc', [
      {
        rollup_uei: 'PRIMEPAR0001',
        rollup_name: 'Prime Metroline Holdings, INC.',
        canonical_slug: 'prime-metroline-holdings-inc',
        child_ueis: ['PRIMEPAR0001', 'SURESTE00001'],
        child_count: 2,
      },
    ]);

    const html = renderToStaticMarkup(await AwardsLanding());

    // The mismatched recipients keep their honest label but lose the link...
    expect(html).not.toContain('href="/contractors/accenture-federal-services-llc"');
    expect(html).not.toContain('href="/contractors/sureste-properties-inc"');
    // ...and the company name is still shown, just not clickable.
    expect(html).toContain('Accenture Federal Services');
    expect(html).toContain('Sureste Properties');
  });

  it('a same-name DIFFERENT company that keeps its own 200 page stays linked (PR #3493 P2 regression)', async () => {
    latestRows.push(
      row('CONT_AWD_TEST_LANGLINE_0001', 'Language Line LLC'),
      row('CONT_AWD_TEST_NGSC_0001', 'Northrop Grumman Systems Corporation'),
    );
    // Language Line: single-registration hit whose UEI is NOT in the canonical candidate's family
    // -> confirmedFamilyOf returns null -> /contractors/language-line-llc serves 200 directly.
    rollupRows.set('language-line-llc', []);
    recipientRows.set('language-line-llc', [
      {
        recipient_uei: 'LANGLINE0001',
        recipient_name: 'LANGUAGE LINE LLC',
        parent_uei: 'LANGLINEPAR1',
      },
    ]);
    canonicalRows.set('language-line-llc', [
      { requested_slug: 'language-line-llc', canonical_slug: 'telelanguage-services-inc' },
    ]);
    rollupRows.set('telelanguage-services-inc', [
      {
        rollup_uei: 'TELELANGPAR1',
        rollup_name: 'Telelanguage Services Inc',
        canonical_slug: 'telelanguage-services-inc',
        child_ueis: ['TELELANGPAR1', 'OTHERCHILD01'],
        child_count: 2,
      },
    ]);

    // Northrop Grumman Systems Corporation: single-registration hit held in target family only
    // via name merge (different parent UEI) -> confirmedFamilyOf returns null -> serves 200 directly.
    rollupRows.set('northrop-grumman-systems-corporation', []);
    recipientRows.set('northrop-grumman-systems-corporation', [
      {
        recipient_uei: 'NGSC00000001',
        recipient_name: 'NORTHROP GRUMMAN SYSTEMS CORPORATION',
        parent_uei: 'NGPARENT0001',
      },
    ]);
    canonicalRows.set('northrop-grumman-systems-corporation', [
      { requested_slug: 'northrop-grumman-systems-corporation', canonical_slug: 'unrelated-merge-rollup-inc' },
    ]);
    rollupRows.set('unrelated-merge-rollup-inc', [
      {
        rollup_uei: 'OTHERPARENT1',
        rollup_name: 'Unrelated Merge Rollup Inc',
        canonical_slug: 'unrelated-merge-rollup-inc',
        child_ueis: ['OTHERPARENT1', 'NGPARENT0001', 'NGSC00000001'],
        child_count: 3,
      },
    ]);

    const html = renderToStaticMarkup(await AwardsLanding());

    expect(html).toContain('href="/contractors/language-line-llc"');
    expect(html).toContain('href="/contractors/northrop-grumman-systems-corporation"');
  });

  it('same-name suffix variants and cold slugs keep their links (no regression)', async () => {
    latestRows.push(
      row('CONT_AWD_TEST_LOCKHEED_0001', 'Lockheed Martin Corporation'),
      row('CONT_AWD_TEST_BOEING_0001', 'The Boeing Company'),
    );
    // Legal-suffix variant of the SAME company: the redirect is a legitimate
    // canonicalization, not a wrong-company landing.
    canonicalRows.set('lockheed-martin-corporation', [
      { requested_slug: 'lockheed-martin-corporation', canonical_slug: 'lockheed-martin-corp' },
    ]);
    // the-boeing-company: canonical key cold (null) — unknown is not confirmed-wrong, so the
    // link must survive (fail OPEN).

    const html = renderToStaticMarkup(await AwardsLanding());

    expect(html).toContain('href="/contractors/lockheed-martin-corporation"');
    expect(html).toContain('href="/contractors/the-boeing-company"');
  });

  // 2026-12-22: /contractors/hall-brian, linked from /awards, answered 500 "sections cold, budget
  // exhausted": the company was cached, its award sections were not, and only identity was checked.
  it('a company whose page cannot render (award sections cold) is plain text and queued for warming', async () => {
    latestRows.push(
      row('CONT_AWD_TEST_HALL_0001', 'Hall Brian'),
      row('CONT_AWD_TEST_CHILD_0001', 'Coldfam Services LLC'),
      row('CONT_AWD_TEST_PFIZER_0001', 'Pfizer Inc'),
    );
    const rollup = (uei: string, name: string, slug: string, children = [uei]) =>
      [{ rollup_uei: uei, rollup_name: name, canonical_slug: slug, child_ueis: children, child_count: children.length }];
    rollupRows.set('hall-brian', rollup('HALL00000001', 'HALL, BRIAN', 'hall-brian'));
    rollupRows.set('pfizer-inc', rollup('PFIZER000001', 'PFIZER INC', 'pfizer-inc'));
    // A subsidiary that redirects to its own family: the FAMILY's sections decide.
    rollupRows.set('coldfam-services-llc', []);
    recipientRows.set('coldfam-services-llc', [
      { recipient_uei: 'COLDCHILD001', recipient_name: 'COLDFAM SERVICES LLC', parent_uei: 'COLDPARENT01' },
    ]);
    canonicalRows.set('coldfam-services-llc', [
      { requested_slug: 'coldfam-services-llc', canonical_slug: 'coldfam-services-inc' },
    ]);
    rollupRows.set('coldfam-services-inc', rollup('COLDPARENT01', 'COLDFAM SERVICES INC', 'coldfam-services-inc', ['COLDPARENT01', 'COLDCHILD001']));
    coldUeis.add('HALL00000001').add('COLDPARENT01');

    const html = renderToStaticMarkup(await AwardsLanding());

    expect(html).not.toContain('href="/contractors/hall-brian"');
    expect(html).not.toContain('href="/contractors/coldfam-services-llc"');
    expect(html).toContain('Hall Brian');
    expect(html).toContain('href="/contractors/pfizer-inc"');
    expect(sadd.mock.calls.map((c) => c[1])).toEqual(['hall-brian', 'coldfam-services-inc']);
  });
});
