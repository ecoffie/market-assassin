/**
 * GSA Multiple Award Schedule (MAS) holders — parser for GSA eLibrary's public bulk file (2026-11-29).
 *
 * Source: https://gsaelibrary.gsa.gov/elib_contracts/schedule_MAS.csv (linked from eLibrary's MAS page as
 * "Download Contractors"; no login; regenerated about daily, ETag + Last-Modified). One row per CONTRACT × SIN.
 * Measured 2026-11-28: 50,010 rows, 13,197 contracts, 278 SINs; SIN 541611 = 3,124 rows = its eLibrary page count.
 *
 * Rules:
 *   - Header names carry embedded newlines / doubled spaces — matched after whitespace normalization.
 *   - The file is latin-1, not UTF-8: the CALLER decodes bytes (`decodeElibraryCsv`).
 *   - Footer / blank rows (no contract number) are dropped and counted.
 *   - Vendor EMAIL and PHONE are NOT kept: they are often a named person's contact; storing them is a product /
 *     privacy decision for Eric (tasks/gsa-mas-holders-design-2026-11-29.md).
 *   - Dates arrive as text ("Jul 31, 2029") → ISO; unparseable → null (unknown), never a guess.
 *   - Socio-economic flags are GSA's contract record as listed; JV-eligibility flags are self-certified (eLibrary).
 */
import { parse } from 'csv-parse/sync';

export const MAS_CSV_URL = 'https://gsaelibrary.gsa.gov/elib_contracts/schedule_MAS.csv';

/** eLibrary flag column (normalized header) → our code. */
const FLAG_COLUMNS: ReadonlyArray<[string, string]> = [
  ['Small Business - s', 'small_business'],
  ['Other than Small Business - o', 'other_than_small'],
  ['Woman Owned - w', 'woman_owned'],
  ['Women Owned (WOSB) - wo', 'wosb'],
  ['Women Owned (EDWOSB) - ew', 'edwosb'],
  ['Veteran Owned - v', 'veteran_owned'],
  ['Service Disabled Veteran Owned - dv', 'sdvo'],
  ['SBA Certified Veteran Owned Small Business - svo', 'sba_certified_vosb'],
  ['SBA Certified Service-Disabled Veteran Owned Small Business - sdv', 'sba_certified_sdvosb'],
  ['Small Disadv - d', 'small_disadvantaged'],
  ['8(a) - 8a', '8a'],
  ['8(a) Sole Souce Pool - 8aS', '8a_sole_source_pool'],
  ['Hub Zone - h', 'hubzone'],
  ['Tribally Owned Firm - to', 'tribally_owned'],
  ['American Indian Owned - ai', 'american_indian_owned'],
  ['Alaskan Native Corporation Owned Firm - an', 'anc_owned'],
  ['Native Hawaiian Organization Owned firm - hn', 'nho_owned'],
  ['8(a) Joint Venture Eligible - 8ajv', '8a_jv_eligible'],
  ['Women Owned Joint Venture Eligible - wojv', 'wo_jv_eligible'],
  ['Service Disabled Veteran Owned Joint Venture Eligible - dvjv', 'sdvo_jv_eligible'],
  ['HUBZone Joint Venture Eligible - hjv', 'hubzone_jv_eligible'],
];

export interface MasSinRow {
  /** As printed by eLibrary (e.g. GS-07F-177AA, 47QSMS24D00AP). */
  contract_number: string;
  /** Normalized join key: upper-case, letters and digits only (GS07F177AA) — matches USAspending/CALC PIIDs. */
  contract_key: string;
  vendor: string;
  uei: string | null;
  sin: string;
  large_category: string | null;
  sub_category: string | null;
  closed_for_new_award: boolean;
  city: string | null;
  state: string | null;
  zip: string | null;
  country: string | null;
  url: string | null;
  current_option_period_end: string | null;
  ultimate_contract_end: string | null;
  socio_flags: string[];
  eight_a_sole_source_exit: string | null;
}

export interface MasParseResult {
  rows: MasSinRow[];
  dropped_rows: number;
  header_missing: string[];
  /** Rows with a contract number but FEWER cells than the header (cut off): their missing flags/closed cells are
   *  unknown, so they are never kept as "open, no flags". Any such row makes the file unloadable (masLoadRefusal). */
  truncated_rows: number;
}

const norm = (s: string) => s.replace(/\s+/g, ' ').trim();
const clean = (v: unknown): string | null => {
  const t = String(v ?? '').trim();
  return t ? t : null;
};

const MONTHS: Record<string, string> = { jan: '01', feb: '02', mar: '03', apr: '04', may: '05', jun: '06', jul: '07', aug: '08', sep: '09', oct: '10', nov: '11', dec: '12' };

/** "Jul 31, 2029" / "2029-07-31" / "07/31/2029" → "2029-07-31"; anything else → null. */
export function elibraryDate(v: unknown): string | null {
  const t = String(v ?? '').trim();
  if (!t) return null;
  let m = /^([A-Za-z]{3})[a-z]*\.?\s+(\d{1,2}),\s*(\d{4})$/.exec(t);
  if (m && MONTHS[m[1].toLowerCase()]) return `${m[3]}-${MONTHS[m[1].toLowerCase()]}-${m[2].padStart(2, '0')}`;
  m = /^(\d{4})-(\d{2})-(\d{2})/.exec(t);
  if (m) return `${m[1]}-${m[2]}-${m[3]}`;
  m = /^(\d{1,2})\/(\d{1,2})\/(\d{4})$/.exec(t);
  if (m) return `${m[3]}-${m[1].padStart(2, '0')}-${m[2].padStart(2, '0')}`;
  return null;
}

/** GS-07F-177AA → GS07F177AA (the PIID form USAspending and CALC use). */
export function masContractKey(contractNumber: string): string {
  return contractNumber.toUpperCase().replace(/[^A-Z0-9]/g, '');
}

/** eLibrary serves latin-1 bytes; decode them as such (never as UTF-8, which mangles accented names). */
export function decodeElibraryCsv(bytes: Uint8Array): string {
  return new TextDecoder('latin1').decode(bytes);
}

export function parseMasCsv(text: string): MasParseResult {
  const records = parse(text, { relax_column_count: true, skip_empty_lines: false, bom: true }) as string[][];
  if (!records.length) return { rows: [], dropped_rows: 0, header_missing: ['(empty file)'], truncated_rows: 0 };
  const header = records[0].map((h) => norm(String(h ?? '')));
  const col = (name: string) => header.indexOf(norm(name));
  // A missing flag or closed column would silently read as "not small business" / "open": unknown passed off as a
  // fact. Every column whose ABSENCE would be read as a value is required; the file fails closed instead.
  const required = ['Category', 'Vendor', 'Contract #', 'SAM UEI', 'Current Option Period End Date', 'Ultimate Contract End Date',
    'Closed for New Award', ...FLAG_COLUMNS.map(([h]) => h)];
  const header_missing = required.filter((n) => col(n) < 0);
  if (header_missing.length) return { rows: [], dropped_rows: records.length - 1, header_missing, truncated_rows: 0 };

  const at = (r: string[], name: string) => {
    const i = col(name);
    return i >= 0 ? r[i] : undefined;
  };
  const rows: MasSinRow[] = [];
  let dropped = 0;
  let truncated = 0;
  for (const r of records.slice(1)) {
    const contract = clean(at(r, 'Contract #'));
    const sin = clean(at(r, 'Category'));
    if (!contract || !sin) { dropped += 1; continue; }
    if (r.length < header.length) { truncated += 1; continue; } // cut-off row: unknown cells, never "open, no flags"
    const flags: string[] = [];
    for (const [h, code] of FLAG_COLUMNS) if (clean(at(r, h))) flags.push(code);
    rows.push({
      contract_number: contract,
      contract_key: masContractKey(contract),
      vendor: clean(at(r, 'Vendor')) ?? '',
      uei: clean(at(r, 'SAM UEI'))?.toUpperCase() ?? null,
      sin,
      large_category: clean(at(r, 'Large Category')),
      sub_category: clean(at(r, 'Sub Category')),
      closed_for_new_award: /^y(es)?$/i.test(String(at(r, 'Closed for New Award') ?? '').trim()),
      city: clean(at(r, 'City')),
      state: clean(at(r, 'State'))?.toUpperCase() ?? null,
      zip: clean(at(r, 'Zip')),
      country: clean(at(r, 'Country')),
      url: clean(at(r, 'URL')),
      current_option_period_end: elibraryDate(at(r, 'Current Option Period End Date')),
      ultimate_contract_end: elibraryDate(at(r, 'Ultimate Contract End Date')),
      socio_flags: flags,
      eight_a_sole_source_exit: elibraryDate(at(r, '8(a) Sole Souce exit date')),
    });
  }
  return { rows, dropped_rows: dropped, header_missing: [], truncated_rows: truncated };
}

export interface MasContract {
  contract_key: string;
  contract_number: string;
  vendor: string;
  uei: string | null;
  sins: string[];
  closed_for_new_award: boolean;
  city: string | null;
  state: string | null;
  current_option_period_end: string | null;
  ultimate_contract_end: string | null;
  socio_flags: string[];
}

/** Contract-level roll-up (one row per contract_key). SINs and flags are unions; dates the latest seen. */
export function rollUpMasContracts(rows: MasSinRow[]): MasContract[] {
  const by = new Map<string, MasContract>();
  for (const r of rows) {
    const c = by.get(r.contract_key);
    if (!c) {
      by.set(r.contract_key, {
        contract_key: r.contract_key, contract_number: r.contract_number, vendor: r.vendor, uei: r.uei, sins: [r.sin],
        closed_for_new_award: r.closed_for_new_award, city: r.city, state: r.state,
        current_option_period_end: r.current_option_period_end, ultimate_contract_end: r.ultimate_contract_end,
        socio_flags: [...r.socio_flags],
      });
      continue;
    }
    if (!c.sins.includes(r.sin)) c.sins.push(r.sin);
    for (const f of r.socio_flags) if (!c.socio_flags.includes(f)) c.socio_flags.push(f);
    // Closed for new award only when EVERY SIN row says so (closed is per SIN on eLibrary).
    c.closed_for_new_award = c.closed_for_new_award && r.closed_for_new_award;
    if (r.current_option_period_end && (!c.current_option_period_end || r.current_option_period_end > c.current_option_period_end)) c.current_option_period_end = r.current_option_period_end;
    if (r.ultimate_contract_end && (!c.ultimate_contract_end || r.ultimate_contract_end > c.ultimate_contract_end)) c.ultimate_contract_end = r.ultimate_contract_end;
    c.uei = c.uei ?? r.uei;
  }
  return [...by.values()];
}

/**
 * Running total of write receipts. A receipt without a count makes the total UNKNOWN (null) from then on: never
 * summed as 0, which would under-report the work done.
 */
export function addWriteCount(total: number | null, count: number | null | undefined): number | null {
  if (total === null || typeof count !== 'number') return null;
  return total + count;
}

/**
 * Why a parsed file must NOT be written (null = loadable). A header-only / zero-row download is a failed download,
 * never "0 holders"; a truncated row means part of the file is unknown; missing columns fail closed.
 */
export function masLoadRefusal(parsed: MasParseResult): string | null {
  if (parsed.header_missing.length) return `the file is missing columns ${parsed.header_missing.join(', ')} (eLibrary format changed?)`;
  if (parsed.truncated_rows > 0) return `${parsed.truncated_rows} row(s) are cut off (fewer cells than the header); the file is incomplete`;
  if (parsed.rows.length === 0) return 'the file has no holder rows (header-only or empty download); refusing to load 0 holders';
  return null;
}

