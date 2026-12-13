/**
 * HUD Office of Inspector General forecast — the second workbook on HUD's OSDBU page.
 *
 * Source (measured 2026-12-13): www.hud.gov/stat/sdb/forecast links "HUD-OIG-Forecast.xlsx" (October 2026): 48 rows, a
 * 15-column header — Title (a stable code such as "AS0580", unique on every row), Project/Service Description, NAICS
 * Code, Current Vendor, Office, Requirement Type, Contract, Req Start Date ("08/01/2027"), Total Period of Performance,
 * Annual Cost, Award Type (the set-aside), Competition Type, COR Name, COR Email, Product or Service.
 *
 * Honesty rules: Annual Cost is an ANNUAL figure, not a contract value, so it is kept as labelled text and never written
 * to the value columns. "Competition Type" mixes contract types and vehicles ("Firm Fixed Price", "NASA SEWP"), so it is
 * labelled text too. "Not Applicable", "TBD" and blanks are unknown. "GPC" (purchase card) is not a contract number.
 *
 * DARK ADAPTER: parse + map + fetch only, like ./hud-forecast.ts.
 */
import { HUD_FORECAST_PAGE, HUD_SOURCE_AGENCY, HUD_SOURCE_TYPE, fiscalQuarter, hudDate, type ReadWorkbook, type WorkbookLike } from './hud-forecast';

const COLUMNS = {
  code: /^title$/i,
  description: /^project\/service description/i,
  naics: /^naics/i,
  vendor: /^current vendor/i,
  office: /^office$/i,
  requirementType: /^requirement type/i,
  contract: /^contract$/i,
  start: /^req start date/i,
  annualCost: /^annual cost/i,
  awardType: /^award type/i,
  competition: /^competition type/i,
  corName: /^cor name/i,
  corEmail: /^cor email/i,
} as const;
type Field = keyof typeof COLUMNS;
const REQUIRED: Field[] = ['code', 'description', 'naics', 'office', 'start', 'awardType'];

export interface HudOigForecastRow {
  code: string;
  title: string;
  naicsCode?: string;
  vendor?: string;
  office?: string;
  requirementType?: string;
  contractNumber?: string;
  startDate?: string;
  fiscalYear?: string;
  quarter?: string;
  annualCost?: number;
  setAside?: string;
  competition?: string;
  pocName?: string;
  pocEmail?: string;
}

const UNKNOWN = /^(tbd|n\/?a|none|not applicable|-+|)$/i;
const clean = (v: unknown): string | undefined => {
  const s = String(v ?? '').replace(/\s+/g, ' ').trim();
  return UNKNOWN.test(s) ? undefined : s;
};

/** "08/01/2027" / "6/1/2026" → ISO; an Excel serial is accepted too; anything else unknown. */
export function hudSlashDate(raw: unknown): string | undefined {
  if (typeof raw === 'number') return hudDate(raw);
  const m = /^(\d{1,2})\/(\d{1,2})\/(\d{4})$/.exec(String(raw ?? '').trim());
  if (!m) return undefined;
  const [mo, d, y] = [Number(m[1]), Number(m[2]), Number(m[3])];
  if (mo < 1 || mo > 12 || d < 1 || d > 31) return undefined;
  return `${y}-${String(mo).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
}

/** Federal fiscal year of an ISO date (October starts the next FY). */
export function fiscalYearOf(iso: string | undefined): string | undefined {
  if (!iso) return undefined;
  const y = Number(iso.slice(0, 4));
  const mo = Number(iso.slice(5, 7));
  return y && mo ? `FY${mo >= 10 ? y + 1 : y}` : undefined;
}

/** OIG "Award Type" is the set-aside. "Not Applicable" and blank say nothing, so they stay unknown. */
export function hudOigSetAside(raw: unknown): string | undefined {
  const s = clean(raw);
  if (!s) return undefined;
  if (/^small business$/i.test(s)) return 'Small Business';
  if (/hub\s*zone/i.test(s)) return 'HUBZone';
  if (/^small disadvantaged/i.test(s)) return 'Small Disadvantaged Business';
  if (/^other than small/i.test(s) || /^unrestricted$/i.test(s)) return 'Full & Open';
  return s;
}

export function parseHudOigWorkbook(wb: WorkbookLike): { rows: HudOigForecastRow[]; unparsed: string[] } {
  const rows: HudOigForecastRow[] = [];
  const unparsed: string[] = [];
  let found = false;
  for (const name of wb.SheetNames) {
    const grid = wb.sheet(name);
    const hdrAt = grid.findIndex((r) => r.some((c) => /^project\/service description/i.test(String(c ?? '').trim())));
    if (hdrAt < 0) continue;
    found = true;
    const header = grid[hdrAt].map((c) => String(c ?? '').replace(/\s+/g, ' ').trim());
    const col = {} as Record<Field, number>;
    for (const f of Object.keys(COLUMNS) as Field[]) col[f] = header.findIndex((h) => COLUMNS[f].test(h));
    const missing = REQUIRED.filter((f) => col[f] < 0);
    if (missing.length) throw new Error(`HUD OIG forecast sheet "${name}": header drift — missing ${missing.join(', ')}`);
    const at = (r: unknown[], f: Field) => (col[f] < 0 ? undefined : r[col[f]]);
    for (const r of grid.slice(hdrAt + 1)) {
      const filled = r.filter((c) => String(c ?? '').trim()).length;
      if (!filled) continue;
      const code = clean(at(r, 'code'));
      const title = clean(at(r, 'description'));
      if (!code || !title) { if (filled > 3) unparsed.push(`${name}: ${r.map(String).join(' | ').slice(0, 160)}`); continue; }
      const startDate = hudSlashDate(at(r, 'start'));
      const cost = at(r, 'annualCost');
      const contract = clean(at(r, 'contract'));
      const naics = /^(\d{6})$/.exec(String(at(r, 'naics') ?? '').trim());
      rows.push({
        code,
        title,
        naicsCode: naics?.[1],
        vendor: clean(at(r, 'vendor')),
        office: clean(at(r, 'office')),
        requirementType: clean(at(r, 'requirementType')),
        contractNumber: contract && !/^gpc$/i.test(contract) ? contract : undefined,
        startDate,
        fiscalYear: fiscalYearOf(startDate),
        quarter: fiscalQuarter(startDate),
        annualCost: typeof cost === 'number' && cost > 0 ? cost : undefined,
        setAside: hudOigSetAside(at(r, 'awardType')),
        competition: clean(at(r, 'competition')),
        pocName: clean(at(r, 'corName')),
        pocEmail: clean(at(r, 'corEmail'))?.toLowerCase(),
      });
    }
  }
  if (!found) throw new Error('HUD OIG forecast: no sheet carries the "Project/Service Description" header — layout changed');
  return { rows, unparsed };
}

export function hudOigExternalId(code: string): string {
  return `HUD-OIG-${code.toUpperCase().replace(/[^A-Z0-9-]+/g, '-')}`;
}

export function hudOigForecastToDbRow(r: HudOigForecastRow, opts: { syncedAt: string; sourceUrl: string }): Record<string, unknown> {
  const description = [
    r.requirementType && `${r.requirementType}.`,
    r.annualCost != null && `Annual cost (as published, not a contract value): $${r.annualCost.toLocaleString('en-US')}.`,
    r.competition && `HUD OIG competition/contract type: ${r.competition}.`,
  ].filter(Boolean).join(' ');
  return {
    source_agency: HUD_SOURCE_AGENCY,
    source_type: HUD_SOURCE_TYPE,
    source_url: opts.sourceUrl,
    external_id: hudOigExternalId(r.code),
    title: r.title,
    description: description || null,
    department: 'Department of Housing and Urban Development',
    bureau: 'HUD Office of Inspector General',
    contracting_office: r.office ?? null,
    naics_code: r.naicsCode ?? null,
    fiscal_year: r.fiscalYear ?? null,
    anticipated_quarter: r.quarter ?? null,
    anticipated_award_date: r.startDate ?? null,
    estimated_value_min: null,
    estimated_value_max: null,
    estimated_value_range: null,
    set_aside_type: r.setAside ?? null,
    incumbent_name: r.vendor ?? null,
    incumbent_contract_number: r.contractNumber ?? null,
    poc_name: r.pocName ?? null,
    poc_email: r.pocEmail ?? null,
    status: 'forecasted',
    last_synced_at: opts.syncedAt,
  };
}

export function discoverHudOigForecastUrl(html: string, base = HUD_FORECAST_PAGE): string | null {
  const hrefs = [...String(html ?? '').matchAll(/href="([^"]+\.xlsx)"/gi)].map((m) => m[1]);
  const pick = hrefs.find((h) => /HUD-OIG-Forecast[^/]*\.xlsx$/i.test(decodeURIComponent(h)));
  return pick ? new URL(pick, base).toString() : null;
}

type FetchLike = (url: string, init: { headers: Record<string, string>; signal?: AbortSignal }) => Promise<{ ok: boolean; status: number; text: () => Promise<string>; arrayBuffer: () => Promise<ArrayBuffer> }>;

/** Forecast page → OIG workbook → parse. Fails loud like the main workbook. */
export async function fetchHudOigForecastRows(
  readWorkbook: ReadWorkbook,
  fetchImpl: FetchLike = fetch as unknown as FetchLike,
  now: () => Date = () => new Date(),
): Promise<{ rows: Record<string, unknown>[]; sourceUrl: string }> {
  const headers = { 'user-agent': 'Mozilla/5.0 (compatible; MindyForecastSync/1.0; +https://getmindy.ai)' };
  const page = await fetchImpl(HUD_FORECAST_PAGE, { headers, signal: AbortSignal.timeout(30_000) });
  if (!page.ok) throw new Error(`HUD forecast page HTTP ${page.status}`);
  const url = discoverHudOigForecastUrl(await page.text());
  if (!url) throw new Error('HUD forecast page links no HUD-OIG-Forecast.xlsx — the page changed');
  const res = await fetchImpl(url, { headers, signal: AbortSignal.timeout(30_000) });
  if (!res.ok) throw new Error(`HUD OIG forecast workbook HTTP ${res.status}`);
  const buf = Buffer.from(await res.arrayBuffer());
  if (buf.subarray(0, 2).toString('latin1') !== 'PK') throw new Error('HUD OIG forecast link is not an xlsx — the file changed');
  const parsed = parseHudOigWorkbook(readWorkbook(buf));
  if (parsed.unparsed.length) throw new Error(`HUD OIG forecast: ${parsed.unparsed.length} data line(s) without a code or description — layout changed: ${parsed.unparsed[0]}`);
  if (!parsed.rows.length) throw new Error('HUD OIG forecast parsed to 0 rows — refusing an empty load');
  const syncedAt = now().toISOString();
  const byId = new Map<string, Record<string, unknown>>();
  for (const r of parsed.rows) {
    const row = hudOigForecastToDbRow(r, { syncedAt, sourceUrl: url });
    if (byId.has(String(row.external_id))) throw new Error(`HUD OIG forecast: duplicate code ${r.code} — identity is not unique`);
    byId.set(String(row.external_id), row);
  }
  return { rows: [...byId.values()], sourceUrl: url };
}
