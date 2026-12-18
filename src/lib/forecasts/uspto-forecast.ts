/**
 * U.S. Patent and Trademark Office (USPTO) procurement forecast.
 *
 * Source (measured 2026-12-13): USPTO's vendor-information page (www.uspto.gov/about-us/vendor-information) links a
 * public XLSX, "USPTOProcurementForecastFY27-FY28.xlsx", one sheet ("FY27-28"), 15 planned buys with a 15-column header:
 * fiscal year, description, type, IT/non-IT, procurement type (New/Recompete), estimated solicitation release ("FY 2027
 * Q2"), value band ("$2.5-$5 Million", "Under $1M"), projected start, NAICS ("541519 - …"), existing contract number,
 * extent the EXISTING contract was competed, place of performance, anticipated contract type, ANTICIPATED set-aside,
 * contracting officer ("Name email"). USPTO was $0.9B of FY2025 contract obligations with 0 forecast rows held (coverage
 * census: no source for the sub-agency or its parent, Commerce).
 *
 * The file name carries the fiscal years, so it rotates each edition: the adapter finds the link on the vendor page.
 *
 * Honesty rules: "TBD", "N/A", "Off-Site" and blanks are unknown, never 0 and never a place. The existing contract's
 * competition is the CURRENT contract's, kept as labelled text; the ANTICIPATED set-aside is the planned one. A value
 * band keeps its bounds only.
 *
 * DARK ADAPTER (docs/agents/coverage-team.md, ladder D2): parse + map + fetch only. Nothing schedules it and no agency
 * identity resolves "USPTO" yet; loading is Eric's step (publisher backfill + floor activation).
 */
import { buildDeterministicExternalId } from './types';

export const USPTO_SOURCE_AGENCY = 'USPTO';
export const USPTO_SOURCE_TYPE = 'osbp_xlsx';
export const USPTO_VENDOR_PAGE = 'https://www.uspto.gov/about-us/vendor-information';

const COLUMNS = {
  fiscalYear: /^fiscal year/i,
  title: /^procurement plan description/i,
  requirementType: /^type of requirement/i,
  procurementType: /^procurement type/i,
  release: /^estimated solicitation release/i,
  value: /^estimated contract award value/i,
  start: /^projected period of performance start/i,
  naics: /^naics/i,
  contractNumber: /^existing contract/i,
  currentCompetition: /^extent existing contract/i,
  place: /^predomin\w* place of performance/i,
  contractType: /^anticipated contract type/i,
  setAside: /^anticipated set.?aside/i,
  officer: /^contracting officer/i,
} as const;
type Field = keyof typeof COLUMNS;
const REQUIRED: Field[] = ['title', 'value', 'naics', 'setAside'];

export interface UsptoForecastRow {
  title: string;
  fiscalYear?: string;
  quarter?: string;
  releaseFiscalYear?: string;
  procurementType?: string;
  requirementType?: string;
  valueRange?: string;
  valueMin?: number;
  valueMax?: number;
  startDate?: string;
  naicsCode?: string;
  naicsDescription?: string;
  contractNumber?: string;
  currentCompetition?: string;
  popCity?: string;
  popState?: string;
  contractType?: string;
  setAside?: string;
  pocName?: string;
  pocEmail?: string;
}

const UNKNOWN = /^(tbd|n\/?a|none|-+|off-?site|various|)$/i;
const clean = (v: unknown): string | undefined => {
  const s = String(v ?? '').replace(/\s+/g, ' ').trim();
  return UNKNOWN.test(s) ? undefined : s;
};

/** "FY 2027 Q2" / "FY2027 Q1" → { FY2027, Q2 }; "TBD" → unknown. */
export function usptoRelease(raw: unknown): { fy?: string; quarter?: string } {
  const m = /^FY\s*(\d{4}|\d{2})\s*[/ -]?\s*Q([1-4])$/i.exec(String(raw ?? '').trim());
  if (!m) return {};
  return { fy: `FY${m[1].length === 2 ? 2000 + Number(m[1]) : Number(m[1])}`, quarter: `Q${m[2]}` };
}

/** "$2.5-$5 Million", "$1-3 Million", "$3-$6Million", "$5 - $7 Million", "Under $1M" → bounds; anything else unknown. */
export function usptoValue(raw: unknown): { min?: number; max?: number } {
  const s = String(raw ?? '').replace(/,/g, '').trim();
  const unit = (u: string | undefined) => (/^b/i.test(u ?? '') ? 1e9 : /^k|thousand/i.test(u ?? '') ? 1e3 : 1e6);
  let m: RegExpExecArray | null;
  if ((m = /^under\s+\$?\s*([\d.]+)\s*(m|million|k|thousand|b|billion)?$/i.exec(s))) return { max: Number(m[1]) * unit(m[2]) };
  if ((m = /^\$?\s*([\d.]+)\s*-\s*\$?\s*([\d.]+)\s*(m|million|k|thousand|b|billion)$/i.exec(s))) {
    const a = Number(m[1]) * unit(m[3]);
    const b = Number(m[2]) * unit(m[3]);
    return { min: Math.min(a, b), max: Math.max(a, b) };
  }
  return {};
}

/** Excel serial → ISO date; anything else unknown. */
export function usptoDate(raw: unknown): string | undefined {
  if (typeof raw !== 'number' || raw < 20000 || raw > 80000) return undefined;
  return new Date(Date.UTC(1899, 11, 30) + raw * 86400000).toISOString().slice(0, 10);
}

/** "541519 - Other Computer …" / "519290-I…" / "TBD" → code + description. */
export function usptoNaics(raw: unknown): { code?: string; description?: string } {
  const s = String(raw ?? '').replace(/\s+/g, ' ').trim();
  const m = /^(\d{6})\b\s*-?\s*(.*)$/.exec(s);
  return m ? { code: m[1], description: m[2].trim() || undefined } : {};
}

/** The planned set-aside, as USPTO abbreviates it. Unknown values stay unknown. */
export function usptoSetAside(raw: unknown): string | undefined {
  const s = clean(raw);
  if (!s) return undefined;
  if (/^sb$/i.test(s)) return 'Small Business';
  if (/^otsb$/i.test(s)) return 'Full & Open';
  if (/^8\s*\(?a\)?$/i.test(s)) return '8(a)';
  if (/sdvosb/i.test(s)) return 'SDVOSB';
  if (/hub\s*zone/i.test(s)) return 'HUBZone';
  if (/wosb/i.test(s)) return 'WOSB';
  return s;
}

/** "Alexandria, VA" → city + state; "Off-Site" / "TBD" → unknown. */
export function usptoPlace(raw: unknown): { city?: string; state?: string } {
  const s = clean(raw);
  const m = s ? /^(.+?),\s*([A-Z]{2})$/.exec(s) : null;
  return m ? { city: m[1].trim(), state: m[2] } : {};
}

/** "Name Surname name@uspto.gov" → name + email. */
export function usptoOfficer(raw: unknown): { name?: string; email?: string } {
  const s = clean(raw);
  if (!s) return {};
  const email = /[^\s@]+@uspto\.gov/i.exec(s)?.[0];
  const name = (email ? s.replace(email, '') : s).trim() || undefined;
  return { name, email: email?.toLowerCase() };
}

export interface WorkbookLike { SheetNames: string[]; sheet: (name: string) => unknown[][] }

export interface UsptoParseResult { rows: UsptoForecastRow[]; unparsed: string[] }

export function parseUsptoWorkbook(wb: WorkbookLike): UsptoParseResult {
  const rows: UsptoForecastRow[] = [];
  const unparsed: string[] = [];
  let found = false;
  for (const name of wb.SheetNames) {
    const grid = wb.sheet(name);
    const hdrAt = grid.findIndex((r) => r.some((c) => /^procurement plan description/i.test(String(c ?? '').trim())));
    if (hdrAt < 0) continue;
    found = true;
    const header = grid[hdrAt].map((c) => String(c ?? '').replace(/\s+/g, ' ').trim());
    const col = {} as Record<Field, number>;
    for (const f of Object.keys(COLUMNS) as Field[]) col[f] = header.findIndex((h) => COLUMNS[f].test(h));
    const missing = REQUIRED.filter((f) => col[f] < 0);
    if (missing.length) throw new Error(`USPTO forecast sheet "${name}": header drift — missing ${missing.join(', ')}`);
    const at = (r: unknown[], f: Field) => (col[f] < 0 ? undefined : r[col[f]]);
    for (const r of grid.slice(hdrAt + 1)) {
      const filled = r.filter((c) => String(c ?? '').trim()).length;
      if (!filled) continue;
      const title = clean(at(r, 'title'));
      if (!title) { if (filled > 3) unparsed.push(`${name}: ${r.map(String).join(' | ').slice(0, 160)}`); continue; }
      const rel = usptoRelease(at(r, 'release'));
      const v = usptoValue(at(r, 'value'));
      const n = usptoNaics(at(r, 'naics'));
      const p = usptoPlace(at(r, 'place'));
      const o = usptoOfficer(at(r, 'officer'));
      const fy = /^FY\s*(\d{2}|\d{4})$/i.exec(String(at(r, 'fiscalYear') ?? '').trim());
      rows.push({
        title,
        fiscalYear: fy ? `FY${fy[1].length === 2 ? 2000 + Number(fy[1]) : fy[1]}` : undefined,
        quarter: rel.quarter,
        releaseFiscalYear: rel.fy,
        procurementType: clean(at(r, 'procurementType')),
        requirementType: clean(at(r, 'requirementType')),
        valueRange: clean(at(r, 'value')),
        valueMin: v.min,
        valueMax: v.max,
        startDate: usptoDate(at(r, 'start')),
        naicsCode: n.code,
        naicsDescription: n.description,
        contractNumber: clean(at(r, 'contractNumber')),
        currentCompetition: clean(at(r, 'currentCompetition')),
        popCity: p.city,
        popState: p.state,
        contractType: clean(at(r, 'contractType')),
        setAside: usptoSetAside(at(r, 'setAside')),
        pocName: o.name,
        pocEmail: o.email,
      });
    }
  }
  if (!found) throw new Error('USPTO forecast: no sheet carries the forecast header — layout changed');
  return { rows, unparsed };
}

/** Stable id: the existing contract number when there is one (survives editions), else the description. */
export function usptoExternalId(r: UsptoForecastRow): string {
  return r.contractNumber ? buildDeterministicExternalId('USPTO', [r.contractNumber]) : buildDeterministicExternalId('USPTO', [r.title]);
}

export function usptoForecastToDbRow(r: UsptoForecastRow, opts: { syncedAt: string; sourceUrl: string }): Record<string, unknown> {
  const description = [
    r.requirementType && `${r.requirementType}.`,
    r.procurementType && `Procurement type: ${r.procurementType}.`,
    r.currentCompetition && `Current contract (not the planned acquisition) competed: ${r.currentCompetition}.`,
  ].filter(Boolean).join(' ');
  return {
    source_agency: USPTO_SOURCE_AGENCY,
    source_type: USPTO_SOURCE_TYPE,
    source_url: opts.sourceUrl,
    external_id: usptoExternalId(r),
    title: r.title,
    description: description || null,
    department: 'Department of Commerce',
    bureau: 'U.S. Patent and Trademark Office',
    naics_code: r.naicsCode ?? null,
    naics_description: r.naicsDescription ?? null,
    fiscal_year: r.releaseFiscalYear ?? r.fiscalYear ?? null,
    anticipated_quarter: r.quarter ?? null,
    estimated_value_min: r.valueMin ?? null,
    estimated_value_max: r.valueMax ?? null,
    estimated_value_range: r.valueRange ?? null,
    contract_type: r.contractType ?? null,
    set_aside_type: r.setAside ?? null,
    incumbent_contract_number: r.contractNumber ?? null,
    pop_city: r.popCity ?? null,
    pop_state: r.popState ?? null,
    poc_name: r.pocName ?? null,
    poc_email: r.pocEmail ?? null,
    status: 'forecasted',
    last_synced_at: opts.syncedAt,
  };
}

/** The forecast workbook link on the vendor page (the file name rotates with the fiscal years). */
export function discoverUsptoForecastUrl(html: string, base = USPTO_VENDOR_PAGE): string | null {
  const hrefs = [...String(html ?? '').matchAll(/href="([^"]+\.xlsx)"/gi)].map((m) => m[1]);
  const pick = hrefs.find((h) => /procurement\s*forecast|procurementforecast/i.test(decodeURIComponent(h)));
  return pick ? new URL(pick, base).toString() : null;
}

type FetchLike = (url: string, init: { headers: Record<string, string>; signal?: AbortSignal }) => Promise<{ ok: boolean; status: number; text: () => Promise<string>; arrayBuffer: () => Promise<ArrayBuffer> }>;
export type ReadWorkbook = (buf: Buffer) => WorkbookLike;

/** Vendor page → workbook link → parse. Fails LOUD (no link, HTTP error, not an xlsx, drift, untitled row, 0 rows). */
export async function fetchUsptoForecastRows(
  readWorkbook: ReadWorkbook,
  fetchImpl: FetchLike = fetch as unknown as FetchLike,
  now: () => Date = () => new Date(),
): Promise<{ rows: Record<string, unknown>[]; sourceUrl: string }> {
  const headers = { 'user-agent': 'Mozilla/5.0 (compatible; MindyForecastSync/1.0; +https://getmindy.ai)' };
  const page = await fetchImpl(USPTO_VENDOR_PAGE, { headers, signal: AbortSignal.timeout(30_000) });
  if (!page.ok) throw new Error(`USPTO vendor page HTTP ${page.status}`);
  const url = discoverUsptoForecastUrl(await page.text());
  if (!url) throw new Error('USPTO vendor page links no procurement forecast workbook — the page changed');
  const res = await fetchImpl(url, { headers, signal: AbortSignal.timeout(30_000) });
  if (!res.ok) throw new Error(`USPTO forecast workbook HTTP ${res.status}`);
  const buf = Buffer.from(await res.arrayBuffer());
  if (buf.subarray(0, 2).toString('latin1') !== 'PK') throw new Error('USPTO forecast link is not an xlsx — the file changed');
  const parsed = parseUsptoWorkbook(readWorkbook(buf));
  if (parsed.unparsed.length) throw new Error(`USPTO forecast: ${parsed.unparsed.length} data line(s) without a description — layout changed: ${parsed.unparsed[0]}`);
  if (!parsed.rows.length) throw new Error('USPTO forecast parsed to 0 rows — refusing an empty load');
  const syncedAt = now().toISOString();
  const byId = new Map<string, Record<string, unknown>>();
  for (const r of parsed.rows) {
    const row = usptoForecastToDbRow(r, { syncedAt, sourceUrl: url });
    if (!byId.has(String(row.external_id))) byId.set(String(row.external_id), row);
  }
  return { rows: [...byId.values()], sourceUrl: url };
}

/** Adapter for the `xlsx` package: header-row grids with raw cell values (dates stay Excel serials). */
export function usptoXlsxReader(XLSX: { read: (b: Buffer, o: { type: 'buffer' }) => { SheetNames: string[]; Sheets: Record<string, unknown> }; utils: { sheet_to_json: (s: unknown, o: { header: 1; blankrows: boolean; defval: string; raw: boolean }) => unknown[][] } }): ReadWorkbook {
  return (buf) => {
    const wb = XLSX.read(buf, { type: 'buffer' });
    return { SheetNames: wb.SheetNames, sheet: (n) => XLSX.utils.sheet_to_json(wb.Sheets[n], { header: 1, blankrows: false, defval: '', raw: true }) };
  };
}
