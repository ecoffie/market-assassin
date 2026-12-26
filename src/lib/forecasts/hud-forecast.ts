/**
 * Department of Housing and Urban Development (HUD) Forecast of Contracting Opportunities.
 *
 * Source (measured 2026-12-13): HUD's OSDBU page www.hud.gov/stat/sdb/forecast links the same table as PDF and XLSX
 * ("HUD-Forecast-FY27-28.xlsx", dated 11/30/2026), one sheet, a title block then an 18-column header: HUD Office, Fiscal
 * Year, Plan Number, Requirement Type (Recompete / New Contract), Description (title, then "Current Contract Number: …"
 * on its own line), Primary NAICS Code, MACs or GWACs, Type of Competition, Total Contract Value Dollar Range (base and
 * all options), Point of Contact Email, Solicitation Release Date (Month), Award Date (Month), Contract Length,
 * Contract Status, Modified. 167 rows, every Plan Number unique, every NAICS six digits, dates are Excel serials.
 * HUD had NO forecast publisher identity before this ("unresolved_publisher"). A separate HUD OIG workbook on the same
 * page has a different layout and is not read here.
 *
 * Honesty rules: "N/A" and blanks are unknown, never 0. A value band keeps its stated bounds ("$150 million or more" has
 * no maximum). A row whose Contract Status is "Cancelled" is NOT a planned buy and is not loaded (it is counted).
 *
 * DARK ADAPTER (docs/agents/coverage-team.md, ladder D2): parse + map + fetch only. Nothing schedules it and no agency
 * identity resolves "HUD" yet; loading is Eric's step (publisher backfill, then identity + floor).
 */
export const HUD_SOURCE_AGENCY = 'HUD';
export const HUD_SOURCE_TYPE = 'osdbu_xlsx';
export const HUD_FORECAST_PAGE = 'https://www.hud.gov/stat/sdb/forecast';

const COLUMNS = {
  office: /^hud office/i,
  fiscalYear: /^fiscal year/i,
  planNumber: /^plan number/i,
  requirementType: /^requirement type/i,
  description: /^description/i,
  naics: /^primary naics/i,
  vehicle: /^macs or gwacs/i,
  competition: /^type of competition/i,
  value: /^total contract value/i,
  pocEmail: /^point of contact email/i,
  solicitation: /^solicitation release/i,
  award: /^award date/i,
  length: /^contract length/i,
  status: /^contract status/i,
} as const;
type Field = keyof typeof COLUMNS;
const REQUIRED: Field[] = ['office', 'fiscalYear', 'planNumber', 'description', 'naics', 'competition', 'value'];

export interface HudForecastRow {
  planNumber: string;
  title: string;
  office?: string;
  fiscalYear?: string;
  requirementType?: string;
  contractNumber?: string;
  naicsCode?: string;
  vehicle?: string;
  competition?: string;
  setAside?: string;
  valueRange?: string;
  valueMin?: number;
  valueMax?: number;
  pocEmail?: string;
  solicitationDate?: string;
  awardDate?: string;
  awardQuarter?: string;
  contractLength?: string;
}

const UNKNOWN = /^(tbd|n\/?a|none|-+|)$/i;
const clean = (v: unknown): string | undefined => {
  const s = String(v ?? '').replace(/\s+/g, ' ').trim();
  return UNKNOWN.test(s) ? undefined : s;
};

/** "Title\r\nCurrent Contract Number: X" → title + contract number. */
export function hudDescription(raw: unknown): { title?: string; contractNumber?: string } {
  const lines = String(raw ?? '').split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  let contractNumber: string | undefined;
  const rest: string[] = [];
  for (const l of lines) {
    const m = /^current contract number\s*:\s*(.*)$/i.exec(l);
    if (m) contractNumber = clean(m[1]);
    else rest.push(l);
  }
  return { title: clean(rest.join(' ')), contractNumber };
}

/** "$200,000 to $500,000", "$5 million to $10 million", "$150 million or more" → bounds; anything else unknown. */
export function hudValue(raw: unknown): { min?: number; max?: number } {
  const s = String(raw ?? '').replace(/,/g, '').trim();
  const amt = (n: string, unit?: string) => Number(n) * (/^b/i.test(unit ?? '') ? 1e9 : /^m/i.test(unit ?? '') ? 1e6 : /^(k|thousand)/i.test(unit ?? '') ? 1e3 : 1);
  let m: RegExpExecArray | null;
  if ((m = /^\$\s*([\d.]+)\s*(million|billion|thousand)?\s+or\s+more$/i.exec(s))) return { min: amt(m[1], m[2]) };
  if ((m = /^\$\s*([\d.]+)\s*(million|billion|thousand)?\s+to\s+\$\s*([\d.]+)\s*(million|billion|thousand)?$/i.exec(s))) {
    return { min: amt(m[1], m[2] ?? m[4]), max: amt(m[3], m[4]) };
  }
  return {};
}

/** HUD's competition label → the planned set-aside. "UNRESTRICTED" is full and open; "N/A" stays unknown. */
export function hudSetAside(raw: unknown): string | undefined {
  const s = clean(raw);
  if (!s) return undefined;
  if (/^sole source 8\s*\(?a\)?$/i.test(s)) return '8(a) Sole Source';
  if (/8\s*\(?a\)?/i.test(s)) return '8(a)';
  if (/^(total sb|total small business)$/i.test(s)) return 'Small Business';
  if (/^unrestricted$/i.test(s)) return 'Full & Open';
  if (/hub\s*zone/i.test(s)) return 'HUBZone';
  if (/^(woman|women)-?owned/i.test(s) || /wosb/i.test(s)) return 'WOSB';
  if (/sdvosb/i.test(s)) return 'SDVOSB';
  return s;
}

/** Excel serial → ISO date; anything else unknown. */
export function hudDate(raw: unknown): string | undefined {
  if (typeof raw !== 'number' || raw < 20000 || raw > 80000) return undefined;
  return new Date(Date.UTC(1899, 11, 30) + raw * 86400000).toISOString().slice(0, 10);
}

/** ISO date → federal fiscal quarter (Oct–Dec = Q1). */
export function fiscalQuarter(iso: string | undefined): string | undefined {
  if (!iso) return undefined;
  const month = Number(iso.slice(5, 7));
  return month ? `Q${Math.floor(((month + 2) % 12) / 3) + 1}` : undefined;
}

export interface WorkbookLike { SheetNames: string[]; sheet: (name: string) => unknown[][] }

export interface HudParseResult { rows: HudForecastRow[]; cancelled: number; unparsed: string[] }

export function parseHudWorkbook(wb: WorkbookLike): HudParseResult {
  const rows: HudForecastRow[] = [];
  const unparsed: string[] = [];
  let cancelled = 0;
  let found = false;
  for (const name of wb.SheetNames) {
    const grid = wb.sheet(name);
    const hdrAt = grid.findIndex((r) => r.some((c) => /^plan number$/i.test(String(c ?? '').trim())));
    if (hdrAt < 0) continue;
    found = true;
    const header = grid[hdrAt].map((c) => String(c ?? '').replace(/\s+/g, ' ').trim());
    const col = {} as Record<Field, number>;
    for (const f of Object.keys(COLUMNS) as Field[]) col[f] = header.findIndex((h) => COLUMNS[f].test(h));
    const missing = REQUIRED.filter((f) => col[f] < 0);
    if (missing.length) throw new Error(`HUD forecast sheet "${name}": header drift — missing ${missing.join(', ')}`);
    const at = (r: unknown[], f: Field) => (col[f] < 0 ? undefined : r[col[f]]);
    for (const r of grid.slice(hdrAt + 1)) {
      const filled = r.filter((c) => String(c ?? '').trim()).length;
      if (!filled) continue;
      const planNumber = clean(at(r, 'planNumber'));
      const d = hudDescription(at(r, 'description'));
      if (!planNumber || !d.title) { if (filled > 3) unparsed.push(`${name}: ${r.map(String).join(' | ').slice(0, 160)}`); continue; }
      if (/^cancel/i.test(clean(at(r, 'status')) ?? '')) { cancelled += 1; continue; }
      const fy = /^(?:FY\s*)?(\d{4})$/i.exec(String(at(r, 'fiscalYear') ?? '').trim());
      const naics = /^(\d{6})$/.exec(String(at(r, 'naics') ?? '').trim());
      const v = hudValue(at(r, 'value'));
      const awardDate = hudDate(at(r, 'award'));
      rows.push({
        planNumber,
        title: d.title,
        office: clean(at(r, 'office')),
        fiscalYear: fy ? `FY${fy[1]}` : undefined,
        requirementType: clean(at(r, 'requirementType')),
        contractNumber: d.contractNumber,
        naicsCode: naics?.[1],
        vehicle: clean(at(r, 'vehicle')),
        competition: clean(at(r, 'competition')),
        setAside: hudSetAside(at(r, 'competition')),
        valueRange: clean(at(r, 'value')),
        valueMin: v.min,
        valueMax: v.max,
        pocEmail: clean(at(r, 'pocEmail'))?.toLowerCase(),
        solicitationDate: hudDate(at(r, 'solicitation')),
        awardDate,
        awardQuarter: fiscalQuarter(awardDate),
        contractLength: clean(at(r, 'length')),
      });
    }
  }
  if (!found) throw new Error('HUD forecast: no sheet carries the "Plan Number" header — layout changed');
  return { rows, cancelled, unparsed };
}

/** Stable id: HUD's own plan number (e.g. "APP-A-2027-014"), unique per row and carried across editions. */
export function hudExternalId(r: Pick<HudForecastRow, 'planNumber'>): string {
  return `HUD-${r.planNumber.toUpperCase().replace(/[^A-Z0-9-]+/g, '-')}`;
}

export function hudForecastToDbRow(r: HudForecastRow, opts: { syncedAt: string; sourceUrl: string }): Record<string, unknown> {
  const description = [
    r.requirementType && `${r.requirementType}.`,
    r.vehicle && `Planned vehicle: ${r.vehicle}.`,
    r.contractLength && `Contract length: ${r.contractLength}.`,
    r.competition && r.setAside !== r.competition && `HUD competition type: ${r.competition}.`,
  ].filter(Boolean).join(' ');
  return {
    source_agency: HUD_SOURCE_AGENCY,
    source_type: HUD_SOURCE_TYPE,
    source_url: opts.sourceUrl,
    external_id: hudExternalId(r),
    title: r.title,
    description: description || null,
    department: 'Department of Housing and Urban Development',
    bureau: r.office ?? null,
    contracting_office: r.office ?? null,
    naics_code: r.naicsCode ?? null,
    fiscal_year: r.fiscalYear ?? null,
    anticipated_quarter: r.awardQuarter ?? null,
    solicitation_date: r.solicitationDate ?? null,
    anticipated_award_date: r.awardDate ?? null,
    estimated_value_min: r.valueMin ?? null,
    estimated_value_max: r.valueMax ?? null,
    estimated_value_range: r.valueRange ?? null,
    set_aside_type: r.setAside ?? null,
    incumbent_contract_number: r.contractNumber ?? null,
    poc_email: r.pocEmail ?? null,
    status: 'forecasted',
    last_synced_at: opts.syncedAt,
  };
}

/** The main forecast workbook on the OSDBU page (the file name rotates with the fiscal years; the OIG file is excluded). */
export function discoverHudForecastUrl(html: string, base = HUD_FORECAST_PAGE): string | null {
  const hrefs = [...String(html ?? '').matchAll(/href="([^"]+\.xlsx)"/gi)].map((m) => m[1]);
  const pick = hrefs.find((h) => /HUD-Forecast-FY\d{2}-\d{2}\.xlsx$/i.test(decodeURIComponent(h)));
  return pick ? new URL(pick, base).toString() : null;
}

export type FetchLike = (url: string, init: { headers: Record<string, string>; signal?: AbortSignal }) => Promise<{ ok: boolean; status: number; text: () => Promise<string>; arrayBuffer: () => Promise<ArrayBuffer> }>;
export type ReadWorkbook = (buf: Buffer) => WorkbookLike;

/**
 * hud.gov flaps between 200 and 503 (measured 2026-12-13: four requests in ten minutes, two 503s and a timeout), so a
 * single attempt would fail a daily sync at random. Retry 5xx / 429 and thrown errors (timeouts) with backoff, like
 * src/lib/forecasts/http-retry.ts does for DHS; a 4xx or the last attempt is returned as-is so callers still fail loud.
 */
export function withRetry(fetchImpl: FetchLike, attempts = 4, baseMs = 1500): FetchLike {
  return async (url, init) => {
    let lastError: unknown;
    for (let i = 1; i <= attempts; i++) {
      try {
        const res = await fetchImpl(url, { ...init, signal: AbortSignal.timeout(30_000) });
        if (res.ok || i === attempts || !(res.status >= 500 || res.status === 429)) return res;
        lastError = new Error(`HTTP ${res.status}`);
      } catch (err) {
        lastError = err;
        if (i === attempts) throw err;
      }
      if (baseMs > 0) await new Promise((r) => setTimeout(r, baseMs * 2 ** (i - 1)));
    }
    throw lastError;
  };
}

/** Forecast page → workbook link → parse. Fails LOUD (no link, HTTP error, not an xlsx, drift, unparsed row, 0 rows). */
export async function fetchHudForecastRows(
  readWorkbook: ReadWorkbook,
  fetchImpl: FetchLike = fetch as unknown as FetchLike,
  now: () => Date = () => new Date(),
  retryBaseMs = 1500,
): Promise<{ rows: Record<string, unknown>[]; sourceUrl: string; cancelled: number }> {
  const headers = { 'user-agent': 'Mozilla/5.0 (compatible; MindyForecastSync/1.0; +https://getmindy.ai)' };
  const get = withRetry(fetchImpl, 4, retryBaseMs);
  const page = await get(HUD_FORECAST_PAGE, { headers });
  if (!page.ok) throw new Error(`HUD forecast page HTTP ${page.status}`);
  const url = discoverHudForecastUrl(await page.text());
  if (!url) throw new Error('HUD forecast page links no HUD-Forecast-FYxx-yy.xlsx — the page changed');
  const res = await get(url, { headers });
  if (!res.ok) throw new Error(`HUD forecast workbook HTTP ${res.status}`);
  const buf = Buffer.from(await res.arrayBuffer());
  if (buf.subarray(0, 2).toString('latin1') !== 'PK') throw new Error('HUD forecast link is not an xlsx — the file changed');
  const parsed = parseHudWorkbook(readWorkbook(buf));
  if (parsed.unparsed.length) throw new Error(`HUD forecast: ${parsed.unparsed.length} data line(s) without a plan number or description — layout changed: ${parsed.unparsed[0]}`);
  if (!parsed.rows.length) throw new Error('HUD forecast parsed to 0 rows — refusing an empty load');
  const syncedAt = now().toISOString();
  const byId = new Map<string, Record<string, unknown>>();
  for (const r of parsed.rows) {
    const row = hudForecastToDbRow(r, { syncedAt, sourceUrl: url });
    if (byId.has(String(row.external_id))) throw new Error(`HUD forecast: duplicate plan number ${r.planNumber} — identity is not unique`);
    byId.set(String(row.external_id), row);
  }
  return { rows: [...byId.values()], sourceUrl: url, cancelled: parsed.cancelled };
}

/** Adapter for the `xlsx` package: header-row grids with raw cell values (dates stay Excel serials). */
export function hudXlsxReader(XLSX: { read: (b: Buffer, o: { type: 'buffer' }) => { SheetNames: string[]; Sheets: Record<string, unknown> }; utils: { sheet_to_json: (s: unknown, o: { header: 1; blankrows: boolean; defval: string; raw: boolean }) => unknown[][] } }): ReadWorkbook {
  return (buf) => {
    const wb = XLSX.read(buf, { type: 'buffer' });
    return { SheetNames: wb.SheetNames, sheet: (n) => XLSX.utils.sheet_to_json(wb.Sheets[n], { header: 1, blankrows: false, defval: '', raw: true }) };
  };
}
