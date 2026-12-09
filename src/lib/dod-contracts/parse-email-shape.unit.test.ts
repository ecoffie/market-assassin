import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { PARSER_VERSION, parseAnnouncement, parseParagraph, stripCss } from './parse';
import { LIST_FIRST } from './__fixtures__/archive-list-first';
import { AWARD_COUNT, EXPECTED_COMPONENTS, dec7ShapedEmail, type HeadingStyle } from './__fixtures__/dec7-shaped-email';

beforeAll(() => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date('2026-12-08T12:00:00Z'));
});
afterAll(() => vi.useRealTimers());

const STYLES: HeadingStyle[] = ['plain', 'zero-width', 'mixed-case', 'decorated', 'run-in'];

describe('email chrome is not stored as award rows', () => {
  for (const style of STYLES) {
    for (const withStyleTags of [true, false]) {
      it(`Dec 7 shape, ${style} headings, ${withStyleTags ? 'with' : 'without'} <style> tags: only the awards, each under its heading`, () => {
        const a = parseAnnouncement(dec7ShapedEmail(style, { withStyleTags }), 'Contracts for Dec. 7, 2026');
        expect(a.announcement_date).toBe('2026-12-07');
        expect(a.counts).toEqual({ total: AWARD_COUNT, parsed: AWARD_COUNT, partial: 0, unparsed: 0 });
        expect(a.paragraphs.map((p) => p.component)).toEqual(EXPECTED_COMPONENTS);
        expect(a.paragraphs.map((p) => p.ordinal)).toEqual(Array.from({ length: AWARD_COUNT }, (_, i) => i));
        for (const p of a.paragraphs) expect(p.raw_text).not.toMatch(/GovDelivery|unsubscribe|font-family|View Online/i);
      });
    }
  }

  it('a plain announcement with no chrome is unchanged', () => {
    const a = parseAnnouncement(dec7ShapedEmail('plain', { chrome: false }), 'Contracts for Dec. 7, 2026');
    expect(a.counts).toEqual({ total: AWARD_COUNT, parsed: AWARD_COUNT, partial: 0, unparsed: 0 });
  });

  it('keeps an award-worded paragraph the parser cannot read, as unparsed, wherever it sits', () => {
    const text = `${dec7ShapedEmail('plain')}\n\nAn award was awarded somewhere with no amount stated at all in this paragraph, for later review.\n`;
    const a = parseAnnouncement(text, 'Contracts for Dec. 7, 2026');
    expect(a.counts.total).toBe(AWARD_COUNT + 1);
    expect(a.counts.unparsed).toBe(1);
  });

  it('keeps a CORRECTION paragraph that has an amount but no award wording', () => {
    const text = `Contracts for Dec. 7, 2026\n\nCORRECTION: The contract announced on Dec. 4, 2026, for Example Corp., Reston, Virginia, for $8,426,952 was announced with an incorrect date.\n`;
    expect(parseAnnouncement(text, null).counts.total).toBe(1);
  });

  it('does not treat the masthead threshold line as an award', () => {
    const a = parseAnnouncement('Contracts for Dec. 7, 2026\n\nContracts valued at $7.5 million or more are announced each business day at 5 p.m. Eastern.\n', null);
    expect(a.counts.total).toBe(0);
  });

  it('records the parser version that carries this behavior', () => {
    expect(PARSER_VERSION).toBe('dod-announcement-v1.1');
  });
});

describe('stripCss', () => {
  it('removes a <style> block, comments and bare CSS rules, and leaves prose alone', () => {
    const css = '<style type="text/css">\n@media only screen and (max-width: 600px) {\n  .a { width: 100%; }\n}\nbody { margin: 0; }\n</style>';
    expect(stripCss(`before\n\n${css}\n\nafter`).replace(/\s+/g, ' ').trim()).toBe('before after');
    expect(stripCss('table { border-collapse: collapse; }\n\nreal text').trim()).toBe('real text');
    expect(stripCss('<!-- hidden -->visible')).toBe('visible');
    const award = 'Example Corp., Reston, Virginia, was awarded a $9,000,000 contract {for services}.';
    expect(stripCss(award)).toBe(award);
  });
});

describe('list-first multiple-award paragraphs from the archive', () => {
  for (const f of LIST_FIRST) {
    it(`${f.date}: "${f.verb}" (${f.firms.length} firms)`, () => {
      const p = parseParagraph(f.text, 'ARMY', 0);
      expect(p.parse_status).toBe(f.amount === null ? 'partial' : 'parsed');
      expect(p.amount_usd).toBe(f.amount);
      expect(p.multiple_award).toBe(true);
      expect(p.contractors.map((c) => c.name)).toEqual(f.firms);
      expect(p.contract_numbers.length).toBeGreaterThan(0);
      for (const c of p.contractors) expect(c.location ?? '').not.toMatch(/[()$]|[A-Z0-9]{6}-\d{2}/);
    });
  }

  it('reads them through parseAnnouncement too, under their heading', () => {
    const text = `Contracts for Feb. 13, 2020\n\nAIR FORCE\n\n${LIST_FIRST[0].text}\n`;
    const a = parseAnnouncement(text, null);
    expect(a.counts).toEqual({ total: 1, parsed: 1, partial: 0, unparsed: 0 });
    expect(a.paragraphs[0].component).toBe('AIR FORCE');
  });
});
