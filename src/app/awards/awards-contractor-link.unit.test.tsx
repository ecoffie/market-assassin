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

const { latestRows, canonicalRows } = vi.hoisted(() => ({
  latestRows: [] as Array<Record<string, string>>,
  canonicalRows: new Map<string, Array<{ requested_slug: string; canonical_slug: string }>>(),
}));

vi.mock('@vercel/kv', () => ({
  kv: {
    // One dispatcher for every KV read on this page. Award-detail keys
    // (servableAwardIds) answer null → the PIID renders as text, which these tests do not
    // assert on. Canonical-redirect keys answer from the fixture map.
    mget: async (...keys: string[]) =>
      keys.map((k) => {
        const slug = /:rollup:canonical-of:([^:]+):/.exec(k)?.[1];
        return (slug && canonicalRows.get(slug)) ?? null;
      }),
  },
}));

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
  });

  it('a recipient confirmed to redirect to a DIFFERENT company renders as plain text, not a link', async () => {
    latestRows.push(
      row('CONT_AWD_19AQMM26F7062_1900_19AQMM23A0218_1900', 'Accenture Federal Services LLC'),
      row('CONT_AWD_TEST_SURESTE_0001', 'Sureste Properties Inc'),
    );
    // The exact redirect rows the production /contractors resolver cached for these slugs.
    canonicalRows.set('accenture-federal-services-llc', [
      { requested_slug: 'accenture-federal-services-llc', canonical_slug: 'novetta-solutions-llc' },
    ]);
    canonicalRows.set('sureste-properties-inc', [
      { requested_slug: 'sureste-properties-inc', canonical_slug: 'prime-metroline-holdings-inc' },
    ]);

    const html = renderToStaticMarkup(await AwardsLanding());

    // The mismatched recipients keep their honest label but lose the link...
    expect(html).not.toContain('href="/contractors/accenture-federal-services-llc"');
    expect(html).not.toContain('href="/contractors/sureste-properties-inc"');
    // ...and the company name is still shown, just not clickable.
    expect(html).toContain('Accenture Federal Services');
    expect(html).toContain('Sureste Properties');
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
});
