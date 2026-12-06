/**
 * GAO bid protest decisions — bulk seed from the public CC-BY dataset.
 *
 * Source: https://github.com/KMisener90/GAO-Bid-Protest-Dataset (CC BY 4.0; "NO CLAIM TO ORIGINAL
 * GOVERNMENT WORKS"). The author asks users to cite the repository and the commit hash; every row we
 * store carries both. The decisions themselves are GAO products.
 *
 * File shape, measured 2026-12-04 at commit fc0791030c6bcc2d4c4368a777ab58df4f198f6d
 * (data/GAO5kSplit_0.5Beta_CSV.csv, 103,643,498 bytes):
 *   - headers, in order: "Case Name", "B-Number", "Published Date", "Merged Details", "" (always empty)
 *   - 7,004 rows → 5,659 decisions keyed by (Case Name, B-Number field, Published Date)
 *   - a long decision is split across rows because a spreadsheet cell holds at most 32,767 characters;
 *     cuts can fall mid-word, so fragments are joined with NO separator
 *   - "Merged Details" is the scraped GAO product page: it starts with the product URL and page title,
 *     then site navigation, then the decision. 16.88% of rows are blank; 52 decisions have no text
 *   - "B-Number" may list many comma-separated identifiers (up to 22) and a few malformed tokens
 *     ("B-4010", "et al", empty)
 *   - Published Date is "%b %d, %Y" (e.g. "Dec 22, 2025"); range May 4, 2009 – Dec 22, 2025
 *   - no protester, agency, solicitation number or outcome columns: those need a later extraction step
 *
 * Measured on the real file 2026-12-04 (loader --inspect-unmarked / --inspect-orphans): 4,562 decisions carry
 * GAO's "Matter of:" opening; 1,023 start mid-decision (no product URL, no navigation, usually the site
 * footer at the end) because the source never captured their opening, and NO other record holds it (no
 * shared-B-number or preceding-row candidate); 22 are product pages with no recognizable decision opening;
 * 52 have no text. text_status records which of these a decision is, so partial text is never presented
 * as a whole decision.
 *
 * Rules carried here (docs/agents/data-integrity.md): unknown is never zero or a guess. A decision
 * whose decision text cannot be located gets decision_text = null, not the page chrome; a decision
 * with no text says so; a malformed identifier is counted, never coerced.
 */
import { createHash } from 'node:crypto';
import { parse } from 'csv-parse/sync';

export const DATASET_ID = 'kmisener90/gao-bid-protest-dataset';
export const DATASET_LICENSE = 'CC-BY-4.0';
export const DATASET_URL = 'https://github.com/KMisener90/GAO-Bid-Protest-Dataset';
export const EXPECTED_HEADERS = ['Case Name', 'B-Number', 'Published Date', 'Merged Details', ''] as const;
/** A spreadsheet cell's maximum length; the source split text at this boundary. */
export const CELL_LIMIT = 32_767;
/** GAO bid protest identifier: "B-" + six digits, optional numeric suffix (".2"). */
export const B_NUMBER_RE = /^B-\d{6}(?:\.\d+)?$/;
const PRODUCT_URL_RE = /^(https:\/\/www\.gao\.gov\/products\/\S+)/;
const DECISION_START = 'Matter of:';

const MONTHS: Record<string, string> = {
  Jan: '01', Feb: '02', Mar: '03', Apr: '04', May: '05', Jun: '06',
  Jul: '07', Aug: '08', Sep: '09', Oct: '10', Nov: '11', Dec: '12',
};

export interface DatasetRow {
  caseName: string;
  bNumberField: string;
  publishedDate: string;
  details: string;
}

export interface DecisionRecord {
  id: string;
  case_name: string;
  b_number_field: string;
  b_numbers: string[];
  primary_b_number: string | null;
  malformed_b_number_tokens: number;
  published_date: string;
  source_url: string | null;
  raw_text: string | null;
  decision_text: string | null;
  text_status: TextStatus;
  raw_fragment_count: number;
  text_truncation_suspected: boolean;
  source_dataset: string;
  source_version: string;
  source_license: string;
}

/**
 * decision_found     the "Matter of:" opening is present; decision_text holds the decision from there on
 * opening_missing    text starts mid-decision (no product URL): the source lost the opening. Partial text.
 * unrecognized_page  a GAO product page with no "Matter of:" opening; contents not classified
 * missing            no text at all
 */
export type TextStatus = 'decision_found' | 'opening_missing' | 'unrecognized_page' | 'missing';

export function classifyText(raw: string | null): TextStatus {
  if (raw === null) return 'missing';
  if (raw.includes(DECISION_START)) return 'decision_found';
  return PRODUCT_URL_RE.test(raw.trimStart()) ? 'unrecognized_page' : 'opening_missing';
}

export class DatasetFormatError extends Error {}

/** Parse the CSV and check its headers exactly. Throws DatasetFormatError on any mismatch. */
export function parseDatasetCsv(csv: string): DatasetRow[] {
  const records = parse(csv, { bom: true, relax_column_count: false, skip_empty_lines: false }) as string[][];
  if (records.length === 0) throw new DatasetFormatError('empty file');
  const header = records[0];
  const ok = header.length === EXPECTED_HEADERS.length && header.every((h, i) => h === EXPECTED_HEADERS[i]);
  if (!ok) {
    throw new DatasetFormatError(
      `unexpected headers ${JSON.stringify(header)}; expected ${JSON.stringify(EXPECTED_HEADERS)}`,
    );
  }
  return records.slice(1).map((r) => ({
    caseName: r[0].trim(),
    bNumberField: r[1].trim(),
    publishedDate: r[2].trim(),
    details: r[3],
  }));
}

/** "Dec 22, 2025" → "2025-12-22". Returns null for anything else (never a guessed date). */
export function parsePublishedDate(s: string): string | null {
  const m = /^([A-Z][a-z]{2}) (\d{1,2}), (\d{4})$/.exec(s.trim());
  if (!m || !MONTHS[m[1]]) return null;
  const day = Number(m[2]);
  const iso = `${m[3]}-${MONTHS[m[1]]}-${String(day).padStart(2, '0')}`;
  const d = new Date(`${iso}T00:00:00Z`);
  if (Number.isNaN(d.getTime()) || d.getUTCDate() !== day) return null;
  return iso;
}

/** Split a B-Number field into well-formed identifiers (deduped, in order) and a malformed count. */
export function parseBNumbers(field: string): { bNumbers: string[]; malformed: number } {
  const seen = new Set<string>();
  let malformed = 0;
  for (const raw of field.split(',')) {
    const t = raw.trim();
    if (B_NUMBER_RE.test(t)) seen.add(t);
    else malformed++;
  }
  return { bNumbers: [...seen], malformed };
}

/** The decision body: from GAO's "Matter of:" line to the end. null when that marker is absent. */
export function extractDecisionText(raw: string): string | null {
  const i = raw.indexOf(DECISION_START);
  return i < 0 ? null : raw.slice(i).trim();
}

export function decisionId(caseName: string, bNumberField: string, publishedDate: string): string {
  return createHash('sha256').update(`${caseName}\u0000${bNumberField}\u0000${publishedDate}`).digest('hex').slice(0, 32);
}

interface Group { key: string; first: DatasetRow; fragments: string[] }

/**
 * Group rows into decisions, preserving file order. Fragments of one decision are joined with no
 * separator (the source cut at the cell limit, sometimes mid-word). Blank fragments add nothing, and
 * a fragment identical to one already in the same decision is a duplicate row, not more text.
 */
export function groupRows(rows: DatasetRow[]): { groups: Group[]; duplicateFragments: number } {
  const byKey = new Map<string, Group>();
  let duplicateFragments = 0;
  for (const r of rows) {
    const key = `${r.caseName}\u0000${r.bNumberField}\u0000${r.publishedDate}`;
    let g = byKey.get(key);
    if (!g) { g = { key, first: r, fragments: [] }; byKey.set(key, g); }
    if (r.details.trim() === '') continue;
    if (g.fragments.includes(r.details)) { duplicateFragments++; continue; }
    g.fragments.push(r.details);
  }
  return { groups: [...byKey.values()], duplicateFragments };
}

export interface BuildResult {
  records: DecisionRecord[];
  invalidDates: Array<{ caseName: string; publishedDate: string }>;
  stats: {
    rows: number;
    decisions: number;
    withText: number;
    withoutText: number;
    withDecisionText: number;
    byTextStatus: Record<TextStatus, number>;
    truncationSuspected: number;
    withoutWellFormedBNumber: number;
    malformedBNumberTokens: number;
    duplicateFragments: number;
    dateMin: string | null;
    dateMax: string | null;
  };
}

/** Build one record per decision. `sourceVersion` is the dataset commit hash the file came from. */
export function buildDecisionRecords(rows: DatasetRow[], sourceVersion: string): BuildResult {
  const { groups, duplicateFragments } = groupRows(rows);
  const records: DecisionRecord[] = [];
  const invalidDates: BuildResult['invalidDates'] = [];
  let malformedTokens = 0;
  for (const g of groups) {
    const { caseName, bNumberField, publishedDate } = g.first;
    const iso = parsePublishedDate(publishedDate);
    if (!iso) { invalidDates.push({ caseName, publishedDate }); continue; }
    const { bNumbers, malformed } = parseBNumbers(bNumberField);
    malformedTokens += malformed;
    const raw = g.fragments.length ? g.fragments.join('') : null;
    const last = g.fragments[g.fragments.length - 1];
    const status = classifyText(raw);
    const tailCut = last !== undefined && last.length >= CELL_LIMIT;
    records.push({
      id: decisionId(caseName, bNumberField, publishedDate),
      case_name: caseName,
      b_number_field: bNumberField,
      b_numbers: bNumbers,
      primary_b_number: bNumbers.length ? bNumbers[0].slice(0, 8) : null,
      malformed_b_number_tokens: malformed,
      published_date: iso,
      source_url: raw ? (PRODUCT_URL_RE.exec(raw.trimStart())?.[1] ?? null) : null,
      raw_text: raw,
      decision_text: raw ? extractDecisionText(raw) : null,
      text_status: status,
      raw_fragment_count: g.fragments.length,
      // Either end: the last fragment filled a cell (tail may be cut) or the opening is missing.
      text_truncation_suspected: tailCut || status === 'opening_missing',
      source_dataset: DATASET_ID,
      source_version: sourceVersion,
      source_license: DATASET_LICENSE,
    });
  }
  const dates = records.map((r) => r.published_date).sort();
  return {
    records,
    invalidDates,
    stats: {
      rows: rows.length,
      decisions: groups.length,
      withText: records.filter((r) => r.text_status !== 'missing').length,
      withoutText: records.filter((r) => r.text_status === 'missing').length,
      withDecisionText: records.filter((r) => r.decision_text !== null).length,
      byTextStatus: {
        decision_found: records.filter((r) => r.text_status === 'decision_found').length,
        opening_missing: records.filter((r) => r.text_status === 'opening_missing').length,
        unrecognized_page: records.filter((r) => r.text_status === 'unrecognized_page').length,
        missing: records.filter((r) => r.text_status === 'missing').length,
      },
      truncationSuspected: records.filter((r) => r.text_truncation_suspected).length,
      withoutWellFormedBNumber: records.filter((r) => r.b_numbers.length === 0).length,
      malformedBNumberTokens: malformedTokens,
      duplicateFragments,
      dateMin: dates[0] ?? null,
      dateMax: dates[dates.length - 1] ?? null,
    },
  };
}
