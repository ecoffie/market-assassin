import { describe, it, expect } from 'vitest';
import { renderMarketReportHtml, provenanceRows } from './market-report-html';

/**
 * The measurement bridge must actually reach the page.
 *
 * A $46.3B hypersonics headline was indefensible not because the query was hard, but
 * because the report showed ONE unlabeled number — nobody could see which awards it
 * was built from. These assert the derivation is rendered, and that a market with
 * nothing to bridge doesn't grow a confusing empty section.
 */
const base = {
  subject: 'hypersonic',
  generated_at: '2026-08-15T00:00:00.000Z',
  sections: {
    market_size: null,
    top_agencies: [],
    competition: { contractors: [] },
    recompetes: { contracts: [] },
    forecasts: { forecasts: [] },
    contacts: null,
    agency_detail: null,
    set_aside_gap: null,
  },
  _meta: { degraded: false, sections_grounded: 1, sections_total: 6 },
} as unknown as Parameters<typeof renderMarketReportHtml>[0];

const summary = (over: Record<string, unknown> = {}) => ({
  subject: 'hypersonic', axis: 'keyword', total_market: 1_745_463_547,
  naics_count: 16, top_psc: null, buying_agencies: 5, top_contractors: 15,
  recompetes: 0, forecasts: 0, contacts: 0, size_tiers: null, undercount_note: null,
  ...over,
});

const TIERS = [
  { basis: 'named' as const, label: 'Awards that say "hypersonic"', amount: 1_634_727_624, method: 'Award text contains the word. A FLOOR.', inputs: ['hypersonic'] },
  { basis: 'term_of_art' as const, role: 'sections_basis' as const, label: 'Plus the words this market is bought under', amount: 1_745_463_547, method: 'Adds 6 curated synonyms, live-verified.', inputs: ['hypersonic', 'scramjet', 'boost glide'] },
  // POTETO 2026-09-22: a `code_total` tier used to sit here. generate_market_report no
  // longer produces one (it was removed when coverage.allNaics[0] stopped being treated
  // as the surrounding industry), so the fixture now matches what production emits.
];

describe('market report — the measurement bridge', () => {
  it('renders all three readings — headline, literal floor, synonym basis — with their derivations', () => {
    const html = renderMarketReportHtml({ ...base, summary: summary({ size_tiers: TIERS }) } as never);
    expect(html).toContain('How this market was measured');
    // Three rows: the headline measurement plus the two tiers production produces.
    const sec = html.slice(html.indexOf('How this market was measured'));
    expect((sec.slice(0, sec.indexOf('</section>')).match(/<tr>/g) || []).length - 1 /* header row */).toBe(3);
    expect(html).toContain('Awards that say');
    expect(html).toContain('Plus the words this market is bought under');
    // Each derivation is rendered so the reader can audit it.
    expect(html).toContain('Award text contains the word. A FLOOR.');
    expect(html).toContain('Adds 6 curated synonyms, live-verified.');
    // POTETO 2026-09-22 (was: expect '← reported'). That tag named the synonym tier
    // "the market" while the headline showed a different, 1-FY figure (drones: $11.0B
    // "← reported" beside a $90.0M headline). The rule is now: the tier the sections are
    // ranked on SAYS so, and the headline is its own labelled row — so the reader can
    // see which number answers which question.
    expect(html).toContain('← basis of the agency &amp; contractor tables');
    expect(html).toContain('Total market (headline)');
    expect(html).not.toContain('← reported');
    // The expansion terms are listed — that is the auditable part.
    expect(html).toContain('scramjet');
  });

  it('omits the section when there is nothing to bridge', () => {
    // A single-tier market (contracts say their own name) gets no confusing table.
    const html = renderMarketReportHtml({ ...base, summary: summary({ size_tiers: [TIERS[0]] }) } as never);
    expect(html).not.toContain('How this market was measured');
  });

  it('with ONE tier, still says what the agency and contractor tables are ranked on (its note, verbatim)', () => {
    const note = 'This literal-phrase reading is what the agency and contractor tables below are ranked on (FY23-25).';
    const html = renderMarketReportHtml({ ...base, summary: summary({ size_tiers: [{ ...TIERS[0], role: 'sections_basis', note }] }) } as never);
    expect(html).not.toContain('How this market was measured');
    expect(html).toContain(note);
  });

  it('does not repeat the note when the measurement table already shows it', () => {
    const note = 'Ranked on the synonym reading.';
    const html = renderMarketReportHtml({ ...base, summary: summary({ size_tiers: [TIERS[0], { ...TIERS[1], note }] }) } as never);
    expect(html.split(note).length - 1).toBe(1);
  });

  it('renders the undercount note as an honest floor warning', () => {
    const html = renderMarketReportHtml({
      ...base,
      summary: summary({ undercount_note: 'Contracts rarely use the word "quantum" — its vocabulary reads: battle management.' }),
    } as never);
    expect(html).toContain('Read this total as a floor');
    expect(html).toContain('battle management');
  });
});

/**
 * RC-5 (2026-09-22) — engineering comments must not ship in customer HTML.
 *
 * Two CSS comments inside the <style> block reached every rendered report:
 *   "Print = the PDF path (server-side HTML→PDF needs Chromium, which isn't in
 *    the lambda)."
 *   "align-items:start so one tall card … (Eric 2026-08-02)."
 * A client opening a Mindy-branded report and finding our lambda constraints and
 * a developer's name in the source is an internal detail we published by accident.
 *
 * ⚠️ TS comments ABOVE the template are fine — only what lands inside the emitted
 * string matters, which is why this asserts against RENDERED output.
 */
describe('RC-5: no internal implementation detail in rendered HTML', () => {
  const INTERNAL_SIGNATURES = [
    'Chromium', 'lambda', 'puppeteer', 'devDependency',
    'Eric 2026', 'TODO', 'FIXME', 'HACK', 'XXX',
    '@/lib/', 'src/lib/', 'node_modules',
  ];

  it('the rendered report contains no internal-comment signature', () => {
    // The embedded report font is base64 data, not text anyone reads; its alphabet can spell "XXX" by chance.
    const html = renderMarketReportHtml({ ...base, summary: summary({ size_tiers: TIERS }) } as never)
      .replace(/url\(data:font\/woff2;base64,[A-Za-z0-9+/=]+\)/g, 'url(data:font/woff2)');
    for (const sig of INTERNAL_SIGNATURES) {
      expect(html, `rendered HTML leaked internal signature "${sig}"`).not.toContain(sig);
    }
  });

  it('the rendered report contains no HTML comments at all', () => {
    const html = renderMarketReportHtml({ ...base, summary: summary({ size_tiers: TIERS }) } as never);
    expect(html.match(/<!--[\s\S]*?-->/g) ?? []).toHaveLength(0);
  });
});


/**
 * Track C3 (Design & Output, 2026-11-23): "Data and sources" is built ONLY from metadata the stored report carries.
 * A missing source or date is left out (or reads "Not stated"), never filled in.
 */
describe('market report — data and sources', () => {
  const withProvenance = {
    ...base,
    summary: summary({ size_tiers: [{ ...TIERS[1], method: 'Award text contains the terms (FY23-25, contract awards).' }] }),
    sections: {
      ...base.sections,
      market_size: { source: 'bigquery_usaspending_awards', windowLabel: 'FY2026 (1 complete fiscal year · description match)', sourceMaxActionDate: '2026-09-30' },
      recompetes: { contracts: [{ incumbent_name: 'A', last_synced_at: '2026-11-22T16:25:30Z' }, { incumbent_name: 'B', last_synced_at: '2026-11-20T01:00:00Z' }] },
      forecasts: { forecasts: [{ title: 'X', as_of: '2026-08-01T20:06:17Z', source_url: 'https://www.acquisitiongateway.gov/forecast' }, { title: 'Y', as_of: '2026-07-15T00:00:00Z', source_url: 'https://osdbu.hhs.gov/x' }] },
    },
  } as never;

  it('lists each section with the source and window its own data states', () => {
    expect(provenanceRows(withProvenance)).toEqual([
      // Sources and FY windows only: no data-freshness dates (Eric, 2026-11-27). A section with no stated source and
      // only a date (recompetes here) gets no row.
      { section: 'Total market and market composition', source: 'USASpending.gov award records', window: 'FY2026 (1 complete fiscal year · description match)' },
      { section: 'Who is buying · Competitive landscape', source: '', window: 'Award text contains the terms (FY23-25, contract awards).' },
      { section: 'Upcoming forecasts', source: 'acquisitiongateway.gov, osdbu.hhs.gov', window: '' },
    ]);
    const html = renderMarketReportHtml(withProvenance);
    expect(html).toContain('Data and sources');
    expect(html).not.toContain('Award data through');
    expect(html).not.toMatch(/\b(?:as of|last synced|awards through|records as of)\b/i);
    expect(html).not.toMatch(/<td class="txt">USASpending\.gov award records<\/td><td class="txt">Award text/); // a source the row's data does not name is left blank, not guessed
  });

  it('invents nothing: no metadata, no section and no header date', () => {
    expect(provenanceRows({ ...base, summary: summary() } as never)).toEqual([]);
    const html = renderMarketReportHtml({ ...base, summary: summary() } as never);
    expect(html).not.toContain('Data and sources');
    expect(html).not.toContain('Award data through');
  });

  it('hides an unknown source key and ignores dates that are not dates', () => {
    const odd = { ...base, summary: summary(), sections: { ...base.sections, market_size: { source: 'some_internal_table', windowLabel: '', sourceMaxActionDate: 'n/a' } } } as never;
    expect(provenanceRows(odd)).toEqual([]);
    expect(renderMarketReportHtml(odd)).not.toContain('some_internal_table');
  });
});

describe('market report — data and sources: contacts and recompetes (Data Core #2399 fields)', () => {
  const withRows = (contacts: unknown, recompetes: unknown) => ({ ...base, summary: summary(), sections: { ...base.sections, contacts, recompetes } }) as never;

  it('lists Who to call from the contacts source_label, and recompetes from their row provenance, with no dates', () => {
    const rows = provenanceRows(withRows(
      { agency: 'Dept', office: null, total: 3, people: [{ name: 'A', role: 'CO', email: 'a@x.gov', office: null, source: { kind: 'sam_notice_poc', solicitation_number: 'S1', notice_posted: '2026-11-18' } }],
        source_label: 'SAM.gov notice points of contact (government buyers)', as_of: '2026-11-18', as_of_label: 'most recent notice listing these contacts' },
      { contracts: [{ incumbent_name: 'A', provenance: { source_label: 'USASpending award record', source_url: null, as_of: '2026-11-22T00:00:00Z', as_of_label: 'last synced' } }, { incumbent_name: 'B', provenance: { source_label: null, source_url: null, as_of: null, as_of_label: 'last synced' } }],
        sources: [{ label: 'USASpending award record', count: 1 }, { label: 'not_stated', count: 1 }] },
    ));
    expect(rows).toEqual([
      { section: 'Who to call', source: 'SAM.gov notice points of contact (government buyers)', window: '' },
      { section: 'Recompetes on the horizon', source: 'USASpending award record (1), not stated (1)', window: '' },
    ]);
  });

  it('never defaults: null provenance gives no row, and a date alone (last_synced_at) is not a source row', () => {
    expect(provenanceRows(withRows(
      { agency: 'Dept', office: null, total: 1, people: [{ name: 'A', role: 'CO', email: 'a@x.gov', office: null }], source_label: undefined, as_of: null },
      { contracts: [{ incumbent_name: 'A', provenance: { source_label: null, source_url: null, as_of: null, as_of_label: 'last synced' } }] },
    ))).toEqual([]);
    expect(provenanceRows(withRows(null, { contracts: [{ incumbent_name: 'A', last_synced_at: '2026-11-20T00:00:00Z' }] })))
      .toEqual([]);
  });
});


describe('#3045: a count the source could not state is Unknown on the KPI card, never 0', () => {
  const card = (html: string, label: string) => (html.match(new RegExp(`<div class="stat-v">([^<]*)</div>(?:<div class="stat-sub"[^>]*>[^<]*</div>)?<div class="stat-l">${label}</div>`)) ?? [])[1];
  it('recompetes_total null with no rows shown → Unknown', () => {
    const html = renderMarketReportHtml({ ...base, summary: summary({ recompetes: 0, recompetes_total: null }) } as never);
    expect(card(html, 'Recompetes')).toBe('Unknown');
  });
  it('recompetes_total 0 (an established zero) stays 0', () => {
    const html = renderMarketReportHtml({ ...base, summary: summary({ recompetes: 0, recompetes_total: 0 }) } as never);
    expect(card(html, 'Recompetes')).toBe('0');
  });
});

describe('market report — section subtitles are escaped exactly once (#3497)', () => {
  const people = [{ name: 'Pat Buyer', role: 'Contracting Officer', office: null, email: 'pat@agency.gov' }];
  const withContacts = (contacts: unknown, agency_detail: unknown = null) =>
    ({ ...base, summary: summary(), sections: { ...base.sections, contacts, agency_detail } }) as never;

  it('department_roster: the caveat renders as real emphasis, never as a literal escaped tag', () => {
    const html = renderMarketReportHtml(withContacts({ basis: 'department_roster', agency: 'Department of Energy', office: null, total: 1, people }));
    expect(html).not.toContain('&lt;strong&gt;');
    expect(html).toContain('<strong>not specific to this market or location</strong>');
  });

  it('agency and office names stay escaped, once — markup in data never becomes HTML, & is not double-escaped', () => {
    const html = renderMarketReportHtml(withContacts({ basis: 'department_roster', agency: 'AT&T <b>x</b>', office: null, total: 1, people }));
    expect(html).toContain('AT&amp;T &lt;b&gt;x&lt;/b&gt;');
    expect(html).not.toContain('<b>x</b>');
    expect(html).not.toContain('&amp;amp;');
    const office = renderMarketReportHtml(withContacts({ basis: 'agency', agency: 'R&D Agency', office: 'Lab <i>', total: 1, people }));
    expect(office).toContain('R&amp;D Agency · Lab &lt;i&gt;');
    expect(office).not.toContain('&amp;amp;');
  });

  it('agency deep-dive subtitle escapes the agency name once', () => {
    const html = renderMarketReportHtml(withContacts(null, { agency: 'A&B Agency', fiscal_year: 2025, total_obligated: 1, sub_agencies: [], set_aside_breakdown: [] }));
    expect(html).toContain('A&amp;B Agency-wide');
    expect(html).not.toContain('&amp;amp;');
  });
});
