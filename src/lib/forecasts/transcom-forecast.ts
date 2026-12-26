/**
 * U.S. Transportation Command (USTRANSCOM) procurement forecast.
 *
 * Source (measured 2026-12-12): USTRANSCOM's Directorate of Acquisition posts its forecast as an XLSX attached to a
 * quarterly SAM.gov SPECIAL NOTICE titled "USTRANSCOM Procurement Forecast …" — e.g. notice
 * 4720c1f01fd249cbbe1cf5bbf8191aec ("FY27-FY28 Quarter 3 Rev1", workbook "Updated 18 Nov 2026"). The workbook has a
 * Transportation sheet (100 rows) and an Information Technology (TCAQ-D) sheet (15 rows), each with a title line and an
 * 18–20 column header. The SAM attachment download is public (no API key). We already sync the notice nightly, so
 * discovery reads OUR `sam_opportunities` row (cache first) — never a live SAM search.
 *
 * Honesty rules encoded here:
 * - The set-aside / extent-competed / contract-type columns describe the CURRENT (incumbent) contract — the IT sheet
 *   says so in its headers, and the values are FPDS vocabulary. They are NOT the planned acquisition's set-aside, so
 *   they never land in `set_aside_type` / `competition_type` / `contract_type`; they are kept as labelled text.
 * - "TBD", "-" and blanks are unknown, never 0 and never a guess. A value band is stored as its bounds only.
 * - No place-of-performance column exists → rows stay unpinned (map-coverage NO_LOCATION_PUBLISHED).
 *
 * DARK ADAPTER (docs/agents/coverage-team.md, ladder D2): parse + map + fetch only. Nothing schedules it, and no agency
 * identity resolves "USTRANSCOM" yet; loading is Eric's step (publisher backfill + floor activation).
 */
import { buildDeterministicExternalId } from './types';
import { parseSamAttachment } from '../sam/attachment-metadata';

export const TRANSCOM_SOURCE_AGENCY = 'USTRANSCOM';
export const TRANSCOM_SOURCE_TYPE = 'sam_special_notice_xlsx';
export const TRANSCOM_NOTICE_TITLE_PREFIX = 'USTRANSCOM Procurement Forecast';
export const transcomNoticeUrl = (noticeId: string) => `https://sam.gov/opp/${noticeId}/view`;

/** Header → field. Matched case-insensitively on the start of the header cell; the IT sheet adds " - Current…" suffixes. */
const COLUMNS = {
  contractNumber: /^current contract( or new solicitation)? number/i,
  title: /^program\/contract title/i,
  division: /^division/i,
  description: /^requirement description/i,
  release: /^anticipated solicitation release date/i,
  strategy: /^anticipated acquisition strategy/i,
  naics: /^naics code/i,
  naicsDesc: /^naics desc/i,
  incumbentName: /^incumbent name/i,
  missionPartner: /^mission partner/i,
  completion: /^(ultimate completion date|current contract completion date)/i,
  value: /^projected value range/i,
  currentCompetition: /^extent competed/i,
  currentSetAside: /^type of set-aside/i,
  currentContractType: /^(contract type|current contract type)/i,
  contractingOfficer: /^(pre-award )?contracting officer/i,
} as const;
type Field = keyof typeof COLUMNS;
/** A sheet without these is not the forecast table (or the layout drifted) — fail loud. */
const REQUIRED: Field[] = ['contractNumber', 'title', 'release', 'naics', 'value'];

export interface TranscomForecastRow {
  sheet: string;
  title: string;
  description?: string;
  contractNumber?: string;
  division?: string;
  naicsCodes: string[];
  naicsDescription?: string;
  fiscalYear?: string;
  quarter?: string;
  releaseRaw?: string;
  valueRange?: string;
  valueMin?: number;
  valueMax?: number;
  incumbentName?: string;
  performanceEnd?: string;
  missionPartner?: string;
  strategy?: string;
  currentSetAside?: string;
  currentCompetition?: string;
  currentContractType?: string;
  contractingOfficer?: string;
}

const UNKNOWN = /^(tbd\b.*|-+|n\/?a|none|)$/i;
const clean = (v: unknown): string | undefined => {
  const s = String(v ?? '').replace(/\s+/g, ' ').trim();
  return UNKNOWN.test(s) ? undefined : s;
};

/** "FY27/Q2", "FY28 Q3", "FY2029/Q1" → { FY2027, Q2 }. Anything else (TBD) → unknown. */
export function transcomRelease(raw: unknown): { fy?: string; quarter?: string } {
  const m = /^FY\s*(\d{2}|\d{4})\s*[/ -]?\s*Q([1-4])$/i.exec(String(raw ?? '').trim());
  if (!m) return {};
  const y = m[1].length === 2 ? 2000 + Number(m[1]) : Number(m[1]);
  return { fy: `FY${y}`, quarter: `Q${m[2]}` };
}

const M = 1e6;
/** USTRANSCOM's fixed value bands. A band is stored as its bounds; "TBD (IGCE in prog.)" is unknown, never 0. */
export function transcomValue(raw: unknown): { min?: number; max?: number } {
  const s = String(raw ?? '').replace(/,/g, '').trim();
  let m: RegExpExecArray | null;
  if ((m = /^less than \$([\d.]+)M$/i.exec(s))) return { max: Number(m[1]) * M };
  if ((m = /^\$([\d.]+)M up to <\$([\d.]+)M$/i.exec(s))) return { min: Number(m[1]) * M, max: Number(m[2]) * M };
  if ((m = /^\$([\d.]+)M and above$/i.exec(s))) return { min: Number(m[1]) * M };
  return {};
}

/** Every 6-digit code in the cell ("481211\r\n481212" → both). A 5-digit value is not a NAICS code → none. */
export function transcomNaics(raw: unknown): string[] {
  return [...new Set(String(raw ?? '').match(/\b\d{6}\b/g) ?? [])];
}

/** Excel serial (46660) or a date string → ISO yyyy-mm-dd; anything else → unknown. */
export function transcomDate(raw: unknown): string | undefined {
  if (typeof raw === 'number' && raw > 20000 && raw < 80000) {
    const d = new Date(Date.UTC(1899, 11, 30) + raw * 86400000);
    return d.toISOString().slice(0, 10);
  }
  const m = /^(\d{1,2})\/(\d{1,2})\/(\d{4})$/.exec(String(raw ?? '').trim());
  if (!m) return undefined;
  return `${m[3]}-${m[1].padStart(2, '0')}-${m[2].padStart(2, '0')}`;
}

export interface TranscomParseResult {
  rows: TranscomForecastRow[];
  sheets: Array<{ name: string; rows: number }>;
  updatedAsOf?: string;
  /** Data lines with content but no title — a layout change shows up here, not as silence. */
  unparsed: string[];
}

type SheetRows = unknown[][];
export interface WorkbookLike { SheetNames: string[]; sheet: (name: string) => SheetRows }

/** Parse every sheet that carries the forecast header. Throws when a sheet has a partial header (drift). */
export function parseTranscomWorkbook(wb: WorkbookLike): TranscomParseResult {
  const rows: TranscomForecastRow[] = [];
  const sheets: Array<{ name: string; rows: number }> = [];
  const unparsed: string[] = [];
  let updatedAsOf: string | undefined;
  for (const name of wb.SheetNames) {
    const grid = wb.sheet(name);
    const hdrAt = grid.findIndex((r) => r.some((c) => /^naics code/i.test(String(c ?? '').trim())));
    if (hdrAt < 0) continue;
    for (const r of grid.slice(0, hdrAt)) {
      const t = /Updated\s+(\d{1,2}\s+\w{3,9}\s+\d{4})/i.exec(r.map(String).join(' '));
      if (t) updatedAsOf = t[1];
    }
    const header = grid[hdrAt].map((c) => String(c ?? '').replace(/\s+/g, ' ').trim());
    const col = {} as Record<Field, number>;
    for (const f of Object.keys(COLUMNS) as Field[]) col[f] = header.findIndex((h) => COLUMNS[f].test(h));
    const missing = REQUIRED.filter((f) => col[f] < 0);
    if (missing.length) throw new Error(`USTRANSCOM forecast sheet "${name}": header drift — missing ${missing.join(', ')}`);
    const at = (r: unknown[], f: Field) => (col[f] < 0 ? undefined : r[col[f]]);
    let n = 0;
    for (const r of grid.slice(hdrAt + 1)) {
      const filled = r.filter((c) => String(c ?? '').trim()).length;
      if (filled === 0) continue;
      const title = clean(at(r, 'title'));
      if (!title) { if (filled > 3) unparsed.push(`${name}: ${r.map(String).join(' | ').slice(0, 160)}`); continue; }
      const rel = transcomRelease(at(r, 'release'));
      const v = transcomValue(at(r, 'value'));
      rows.push({
        sheet: name,
        title,
        description: clean(at(r, 'description')),
        contractNumber: clean(at(r, 'contractNumber')),
        division: clean(at(r, 'division')),
        naicsCodes: transcomNaics(at(r, 'naics')),
        naicsDescription: clean(at(r, 'naicsDesc')),
        fiscalYear: rel.fy,
        quarter: rel.quarter,
        releaseRaw: clean(at(r, 'release')),
        valueRange: clean(at(r, 'value')),
        valueMin: v.min,
        valueMax: v.max,
        incumbentName: clean(at(r, 'incumbentName')),
        performanceEnd: transcomDate(at(r, 'completion')),
        missionPartner: clean(at(r, 'missionPartner')),
        strategy: clean(at(r, 'strategy')),
        currentSetAside: clean(at(r, 'currentSetAside')),
        currentCompetition: clean(at(r, 'currentCompetition')),
        currentContractType: clean(at(r, 'currentContractType')),
        contractingOfficer: clean(at(r, 'contractingOfficer')),
      });
      n++;
    }
    sheets.push({ name, rows: n });
  }
  return { rows, sheets, updatedAsOf, unparsed };
}

/** Stable id: the current contract number when there is one (it survives editions), else sheet + title. */
export function transcomExternalId(r: TranscomForecastRow): string {
  return r.contractNumber
    ? buildDeterministicExternalId('USTRANSCOM', [r.contractNumber])
    : buildDeterministicExternalId('USTRANSCOM', [r.sheet, r.title]);
}

const EMAIL = /^[^\s@]+@[^\s@]+\.(mil|gov)$/i;

export function transcomForecastToDbRow(r: TranscomForecastRow, opts: { syncedAt: string; noticeId: string }): Record<string, unknown> {
  const current = [
    r.currentContractType && `contract type ${r.currentContractType}`,
    r.currentCompetition && `competition ${r.currentCompetition}`,
    r.currentSetAside && `set-aside ${r.currentSetAside}`,
  ].filter(Boolean).join('; ');
  const description = [
    r.description && (/[.!?]$/.test(r.description) ? r.description : `${r.description}.`),
    r.strategy && `Anticipated acquisition strategy: ${r.strategy}.`,
    current && `Current contract (not the planned acquisition): ${current}.`,
  ].filter(Boolean).join(' ');
  return {
    source_agency: TRANSCOM_SOURCE_AGENCY,
    source_type: TRANSCOM_SOURCE_TYPE,
    source_url: transcomNoticeUrl(opts.noticeId),
    external_id: transcomExternalId(r),
    title: r.title,
    description: description || null,
    department: 'Department of Defense',
    bureau: 'U.S. Transportation Command',
    contracting_office: r.division ? `USTRANSCOM Directorate of Acquisition (${r.division})` : 'USTRANSCOM Directorate of Acquisition',
    program_office: r.missionPartner ?? null,
    naics_code: r.naicsCodes[0] ?? null,
    naics_description: r.naicsDescription ?? null,
    fiscal_year: r.fiscalYear ?? null,
    anticipated_quarter: r.quarter ?? null,
    performance_end_date: r.performanceEnd ?? null,
    estimated_value_min: r.valueMin ?? null,
    estimated_value_max: r.valueMax ?? null,
    estimated_value_range: r.valueRange ?? null,
    incumbent_name: r.incumbentName ?? null,
    incumbent_contract_number: r.contractNumber ?? null,
    poc_email: r.contractingOfficer && EMAIL.test(r.contractingOfficer) ? r.contractingOfficer.toLowerCase() : null,
    poc_name: r.contractingOfficer && !EMAIL.test(r.contractingOfficer) ? r.contractingOfficer : null,
    status: 'forecasted',
    last_synced_at: opts.syncedAt,
  };
}

// ── Discovery (cache first: our synced sam_opportunities row) ─────────────────────────────────────────────────────

export interface TranscomNotice { noticeId: string; title: string; postedDate: string | null; fileUrls: string[] }

type SelectChain = {
  ilike: (c: string, v: string) => SelectChain;
  eq: (c: string, v: unknown) => SelectChain;
  order: (c: string, o: { ascending: boolean }) => SelectChain;
  range: (a: number, b: number) => Promise<{ data: Array<Record<string, unknown>> | null; error: { message: string } | null }>;
};
export type SamReader = { from: (t: string) => { select: (cols: string) => SelectChain } };

/** Newest "USTRANSCOM Procurement Forecast" special notice we hold, with its attachment URLs. Throws when none. */
export async function findLatestTranscomForecastNotice(db: SamReader): Promise<TranscomNotice> {
  const { data, error } = await db.from('sam_opportunities')
    .select('notice_id, title, posted_date, attachments')
    .ilike('title', `${TRANSCOM_NOTICE_TITLE_PREFIX}%`)
    .eq('notice_type', 'Special Notice')
    .order('posted_date', { ascending: false })
    .range(0, 4);
  if (error) throw new Error(`USTRANSCOM forecast notice lookup failed: ${error.message}`);
  // `attachments` is mixed-shape (URL strings, {url,name} objects, or the {_no_attachments} sentinel): judge by parsed URLs.
  const urls = (d: Record<string, unknown>) => (Array.isArray(d.attachments) ? d.attachments : [])
    .map((a) => parseSamAttachment(a)?.url).filter((u): u is string => !!u);
  const row = (data ?? []).find((d) => urls(d).length);
  if (!row) throw new Error('No USTRANSCOM Procurement Forecast special notice with an attachment is held — check sam_opportunities sync');
  return { noticeId: String(row.notice_id), title: String(row.title), postedDate: (row.posted_date as string) ?? null, fileUrls: urls(row) };
}

// ── Fetch + parse ─────────────────────────────────────────────────────────────────────────────────────────────────

type FetchLike = (url: string, init: { headers: Record<string, string>; signal?: AbortSignal }) => Promise<{ ok: boolean; status: number; arrayBuffer: () => Promise<ArrayBuffer> }>;
export type ReadWorkbook = (buf: Buffer) => WorkbookLike;

/** The SAM attachment link is public; never send or log a key that a stored URL may carry. */
export function publicFileUrl(url: string): string {
  const u = new URL(url);
  u.searchParams.delete('api_key');
  return u.toString();
}

/**
 * Download each attachment of the notice until one is the forecast workbook. Fails LOUD: HTTP error, no workbook among
 * the attachments, a drifted header, an unparsed data line, or zero rows — never an empty success.
 */
export async function fetchTranscomForecastRows(
  notice: Pick<TranscomNotice, 'noticeId' | 'fileUrls'>,
  readWorkbook: ReadWorkbook,
  fetchImpl: FetchLike = fetch as unknown as FetchLike,
  now: () => Date = () => new Date(),
): Promise<{ rows: Record<string, unknown>[]; updatedAsOf?: string; sheets: TranscomParseResult['sheets'] }> {
  const tried: string[] = [];
  for (const raw of notice.fileUrls) {
    const url = publicFileUrl(raw);
    const res = await fetchImpl(url, {
      headers: { 'user-agent': 'Mozilla/5.0 (compatible; MindyForecastSync/1.0; +https://getmindy.ai)' },
      signal: AbortSignal.timeout(60_000),
    });
    if (!res.ok) throw new Error(`USTRANSCOM forecast attachment HTTP ${res.status}`);
    const buf = Buffer.from(await res.arrayBuffer());
    if (buf.subarray(0, 2).toString('latin1') !== 'PK') { tried.push('not an xlsx'); continue; } // XLSX is a zip
    const parsed = parseTranscomWorkbook(readWorkbook(buf));
    if (!parsed.sheets.length) { tried.push('xlsx without the forecast header'); continue; }
    if (parsed.unparsed.length) throw new Error(`USTRANSCOM forecast: ${parsed.unparsed.length} data line(s) without a title — layout changed: ${parsed.unparsed[0]}`);
    if (!parsed.rows.length) throw new Error('USTRANSCOM forecast parsed to 0 rows — refusing an empty load');
    const syncedAt = now().toISOString();
    const byId = new Map<string, Record<string, unknown>>();
    for (const r of parsed.rows) {
      const row = transcomForecastToDbRow(r, { syncedAt, noticeId: notice.noticeId });
      if (!byId.has(String(row.external_id))) byId.set(String(row.external_id), row);
    }
    return { rows: [...byId.values()], updatedAsOf: parsed.updatedAsOf, sheets: parsed.sheets };
  }
  throw new Error(`USTRANSCOM forecast notice ${notice.noticeId}: no forecast workbook among ${notice.fileUrls.length} attachment(s) (${tried.join(', ') || 'none'})`);
}

/** Adapter for the `xlsx` package: header-row grids with raw cell values (dates stay Excel serials). */
export function xlsxReader(XLSX: { read: (b: Buffer, o: { type: 'buffer' }) => { SheetNames: string[]; Sheets: Record<string, unknown> }; utils: { sheet_to_json: (s: unknown, o: { header: 1; blankrows: boolean; defval: string; raw: boolean }) => unknown[][] } }): ReadWorkbook {
  return (buf) => {
    const wb = XLSX.read(buf, { type: 'buffer' });
    return { SheetNames: wb.SheetNames, sheet: (n) => XLSX.utils.sheet_to_json(wb.Sheets[n], { header: 1, blankrows: false, defval: '', raw: true }) };
  };
}
