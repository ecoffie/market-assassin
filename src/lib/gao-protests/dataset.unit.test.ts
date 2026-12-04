import { describe, expect, it } from 'vitest';
import {
  CELL_LIMIT,
  DatasetFormatError,
  buildDecisionRecords,
  classifyText,
  decisionId,
  extractDecisionText,
  parseBNumbers,
  parseDatasetCsv,
  parsePublishedDate,
} from './dataset';

const HEADER = '"Case Name","B-Number","Published Date","Merged Details",""';
const q = (s: string) => `"${s.replace(/"/g, '""')}"`;
const row = (c: string, b: string, d: string, t: string) => [q(c), q(b), q(d), q(t), '""'].join(',');
const csv = (...rows: string[]) => [HEADER, ...rows].join('\n');
const PAGE = (slug: string) =>
  `https://www.gao.gov/products/${slug} | U.S. GAO Skip to main content Reports & Testimonies `;

describe('parseDatasetCsv', () => {
  it('accepts the exact source headers', () => {
    const rows = parseDatasetCsv(csv(row('Acme Corp', 'B-423456', 'Dec 22, 2025', 'x')));
    expect(rows).toEqual([{ caseName: 'Acme Corp', bNumberField: 'B-423456', publishedDate: 'Dec 22, 2025', details: 'x' }]);
  });

  it('refuses a file whose headers differ', () => {
    expect(() => parseDatasetCsv('"Case","B-Number","Published Date","Merged Details",""\n')).toThrow(DatasetFormatError);
    expect(() => parseDatasetCsv('"Case Name","B-Number","Published Date","Merged Details"\n')).toThrow(DatasetFormatError);
  });

  it('keeps commas, quotes and newlines inside the text cell', () => {
    const [r] = parseDatasetCsv(csv(row('A', 'B-400001', 'Jan 5, 2020', 'line one,\n"quoted" line two')));
    expect(r.details).toBe('line one,\n"quoted" line two');
  });
});

describe('parsePublishedDate', () => {
  it('parses the source format', () => {
    expect(parsePublishedDate('Dec 22, 2025')).toBe('2025-12-22');
    expect(parsePublishedDate('May 4, 2009')).toBe('2009-05-04');
  });
  it('returns null rather than guessing', () => {
    expect(parsePublishedDate('2025-12-22')).toBeNull();
    expect(parsePublishedDate('Feb 30, 2021')).toBeNull();
    expect(parsePublishedDate('Sept 1, 2021')).toBeNull();
    expect(parsePublishedDate('')).toBeNull();
  });
});

describe('parseBNumbers', () => {
  it('keeps well-formed identifiers in order, deduped, and counts the rest', () => {
    expect(parseBNumbers('B-421654.2, B-421654.3,B-421654.2, et al, , B-4010')).toEqual({
      bNumbers: ['B-421654.2', 'B-421654.3'],
      malformed: 3,
    });
  });
  it('treats an empty field as one malformed token and no identifiers', () => {
    expect(parseBNumbers('')).toEqual({ bNumbers: [], malformed: 1 });
  });
});

describe('extractDecisionText', () => {
  it('starts at "Matter of:" and drops page chrome before it', () => {
    expect(extractDecisionText(`${PAGE('b-1')}Matter of: Acme Corp File: B-400001 DECISION ...`))
      .toBe('Matter of: Acme Corp File: B-400001 DECISION ...');
  });
  it('is null when the marker is absent (never the chrome)', () => {
    expect(extractDecisionText(PAGE('b-1'))).toBeNull();
  });
});

describe('classifyText', () => {
  it('separates a found opening, a lost opening, an unclassified page and no text', () => {
    expect(classifyText(`${PAGE('b-1')}Matter of: Acme`)).toBe('decision_found');
    expect(classifyText('...the agency evaluated. The protest is denied. Privacy Policy')).toBe('opening_missing');
    expect(classifyText(`${PAGE('b-1')}Download the decision (PDF)`)).toBe('unrecognized_page');
    expect(classifyText(null)).toBe('missing');
  });
});

describe('buildDecisionRecords', () => {
  it('rejoins fragments of one decision in row order with no separator', () => {
    const rows = parseDatasetCsv(
      csv(
        row('Acme Corp', 'B-400001, B-400001.2', 'Mar 3, 2021', `${PAGE('b-400001')}Matter of: Acme Corp. The prot`),
        row('Acme Corp', 'B-400001, B-400001.2', 'Mar 3, 2021', 'est is denied.'),
        row('Other LLC', 'B-400002', 'Mar 4, 2021', 'Matter of: Other LLC'),
      ),
    );
    const { records, stats } = buildDecisionRecords(rows, 'abc123');
    expect(records).toHaveLength(2);
    const acme = records[0];
    expect(acme.raw_fragment_count).toBe(2);
    expect(acme.decision_text).toBe('Matter of: Acme Corp. The protest is denied.');
    expect(acme.source_url).toBe('https://www.gao.gov/products/b-400001');
    expect(acme.b_numbers).toEqual(['B-400001', 'B-400001.2']);
    expect(acme.primary_b_number).toBe('B-400001');
    expect(acme.published_date).toBe('2021-03-03');
    expect(acme.source_version).toBe('abc123');
    expect(acme.source_license).toBe('CC-BY-4.0');
    expect(acme.id).toBe(decisionId('Acme Corp', 'B-400001, B-400001.2', 'Mar 3, 2021'));
    expect(stats).toMatchObject({ rows: 3, decisions: 2, withText: 2, withoutText: 0, withDecisionText: 2 });
    expect(acme.text_status).toBe('decision_found');
    expect(acme.text_truncation_suspected).toBe(false);
  });

  it('marks a decision with only blank rows as missing text, not empty text', () => {
    const rows = parseDatasetCsv(csv(row('Blank Co', 'B-400003', 'Jan 1, 2019', ''), row('Blank Co', 'B-400003', 'Jan 1, 2019', '  ')));
    const { records, stats } = buildDecisionRecords(rows, 'v');
    expect(records[0]).toMatchObject({ raw_text: null, decision_text: null, text_status: 'missing', raw_fragment_count: 0, source_url: null });
    expect(stats.withoutText).toBe(1);
  });

  it('skips blank fragments between text fragments and counts duplicate fragments once', () => {
    const rows = parseDatasetCsv(
      csv(
        row('Dup Co', 'B-400004', 'Jan 2, 2019', 'Matter of: A'),
        row('Dup Co', 'B-400004', 'Jan 2, 2019', ''),
        row('Dup Co', 'B-400004', 'Jan 2, 2019', 'Matter of: A'),
        row('Dup Co', 'B-400004', 'Jan 2, 2019', 'B'),
      ),
    );
    const { records, stats } = buildDecisionRecords(rows, 'v');
    expect(records[0].raw_text).toBe('Matter of: AB');
    expect(stats.duplicateFragments).toBe(1);
  });

  it('flags a decision whose last fragment fills the cell as possibly truncated', () => {
    const full = 'Matter of: X '.padEnd(CELL_LIMIT, 'y');
    const rows = parseDatasetCsv(csv(row('Long Co', 'B-400005', 'Jan 3, 2019', full)));
    expect(buildDecisionRecords(rows, 'v').records[0].text_truncation_suspected).toBe(true);
  });

  it('reports decisions with an unparseable date instead of inventing one', () => {
    const rows = parseDatasetCsv(csv(row('Bad Date', 'B-400006', '2019-01-03', 'Matter of: Z')));
    const { records, invalidDates } = buildDecisionRecords(rows, 'v');
    expect(records).toHaveLength(0);
    expect(invalidDates).toEqual([{ caseName: 'Bad Date', publishedDate: '2019-01-03' }]);
  });

  it('keeps a decision with no well-formed identifier and leaves primary_b_number null', () => {
    const rows = parseDatasetCsv(csv(row('No Id', 'et al', 'Jan 4, 2019', 'Matter of: Q')));
    const { records, stats } = buildDecisionRecords(rows, 'v');
    expect(records[0]).toMatchObject({ b_numbers: [], primary_b_number: null, malformed_b_number_tokens: 1 });
    expect(stats.withoutWellFormedBNumber).toBe(1);
  });

  it('labels text that starts mid-decision as partial, with no decision_text and a truncation flag', () => {
    const rows = parseDatasetCsv(csv(row('Lost Co', 'B-400009', 'Mar 3, 2015', '...middle. The protest is sustained. Privacy Policy')));
    const { records, stats } = buildDecisionRecords(rows, 'v');
    expect(records[0]).toMatchObject({
      text_status: 'opening_missing',
      decision_text: null,
      text_truncation_suspected: true,
      source_url: null,
    });
    expect(records[0].raw_text).toContain('protest is sustained');
    expect(stats.byTextStatus).toEqual({ decision_found: 0, opening_missing: 1, unrecognized_page: 0, missing: 0 });
  });

  it('keeps an unrecognized product page unclassified rather than calling it a decision or partial', () => {
    const rows = parseDatasetCsv(csv(row('Pdf Co', 'B-400010', 'Mar 4, 2015', `${PAGE('b-400010')}Download PDF`)));
    expect(buildDecisionRecords(rows, 'v').records[0]).toMatchObject({
      text_status: 'unrecognized_page',
      decision_text: null,
      text_truncation_suspected: false,
      source_url: 'https://www.gao.gov/products/b-400010',
    });
  });

  it('reports the date range of loaded decisions', () => {
    const rows = parseDatasetCsv(
      csv(row('A', 'B-400007', 'Dec 22, 2025', 'Matter of: A'), row('B', 'B-400008', 'May 4, 2009', 'Matter of: B')),
    );
    expect(buildDecisionRecords(rows, 'v').stats).toMatchObject({ dateMin: '2009-05-04', dateMax: '2025-12-22' });
  });
});
