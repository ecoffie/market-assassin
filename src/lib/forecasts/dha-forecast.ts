/**
 * Defense Health Agency (DHA) Long Range Acquisition Forecast.
 *
 * Source: a public, one-page PDF on dha.mil (no login, no WAF), measured 2026-12-12:
 *   https://dha.mil/Reference-Library/f/y/2/FY2027-Long-Range-Acquisition-Forecast  ("Last updated as of 29 October 2026")
 * 26 planned procurements, columns: Description · NAICS (code, TBD, or a NAICS *title*) · PSC · Base+All Options value ·
 * Estimated start date. DHA was $18.4B of FY2025 contract obligations with ZERO forecast rows held (coverage census).
 *
 * DARK ADAPTER (docs/agents/coverage-team.md, ladder D2): parse + map + fetch only. Nothing schedules it, and no agency
 * identity resolves "DHA" yet — an identity before the rows are loaded would call an empty corpus "covered". Loading is
 * Eric's step (publisher backfill + floor activation); the identity lands with that activation.
 */
import { buildDeterministicExternalId } from './types';

export const DHA_FORECAST_URL = 'https://dha.mil/Reference-Library/f/y/2/FY2027-Long-Range-Acquisition-Forecast';
export const DHA_SOURCE_AGENCY = 'DHA';

export interface DhaForecastRow {
  title: string;
  naicsCode?: string;
  naicsDescription?: string;
  pscCode?: string;
  valueRange?: string;
  valueMin?: number;
  valueMax?: number;
  startDate?: string;   // ISO yyyy-mm-dd
  fiscalYear?: string;  // FY2027 (federal FY: Oct 1 starts the next FY)
  quarter?: string;     // Q1..Q4 of the federal FY
}

/** NAICS titles the PDF prints in place of a code. Only exact, official titles — never a guess. */
const NAICS_BY_TITLE: Record<string, string> = {
  'DIRECT HEALTH AND MEDICAL INSURANCE CARRIERS': '524114',
};

const DATE_AT_END = /(\d{1,2})\/(\d{1,2})\/(\d{2}|\d{4})$/;
const escapeRe = (t: string) => t.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
// <description> <naics: 6 digits | TBD | a KNOWN NAICS title> <psc: 4 chars | TBD> <value> <date>. The title branch is a
// closed list: an open "any words" branch let a lazy match read "Information" as the description and the rest as a title.
const NAICS_TITLE_ALT = Object.keys(NAICS_BY_TITLE).map((t) => escapeRe(t).replace(/ /g, '\\s+')).join('|');
const ROW = new RegExp(`^(.+?)\\s+(\\d{6}|TBD|${NAICS_TITLE_ALT})\\s+([A-Z0-9]{4}|TBD)\\s+(.+?)\\s+(\\d{1,2}\\/\\d{1,2}\\/(?:\\d{2}|\\d{4}))$`, 'i');

const UNIT: Record<string, number> = { K: 1e3, M: 1e6, B: 1e9 };

/** "<$60M" → {max}, ">$10M" → {min}, "$10B" → {min,max}, "$60-$70M" / "$750M - $1B" → both, "TBD" → {} (unknown, never 0). */
export function dhaValue(raw: string | undefined): { min?: number; max?: number } {
  const s = (raw ?? '').replace(/,/g, '').trim();
  if (!s || /^tbd$/i.test(s)) return {};
  const nums = [...s.matchAll(/\$?\s*([\d.]+)\s*([KMB])?/gi)].map((m) => ({ n: parseFloat(m[1]), u: (m[2] ?? '').toUpperCase() }));
  if (!nums.length || nums.some((x) => !Number.isFinite(x.n))) return {};
  // "$60-$70M": the first number inherits the last unit.
  const lastUnit = [...nums].reverse().find((x) => x.u)?.u ?? '';
  const dollars = nums.map((x) => Math.round(x.n * (UNIT[x.u || lastUnit] ?? 1)));
  if (dollars.some((d) => d < 1000)) return {}; // a federal estimate under $1,000 is a malformed cell, not a figure
  if (s.startsWith('<')) return { max: dollars[0] };
  if (s.startsWith('>')) return { min: dollars[0] };
  if (dollars.length >= 2) return { min: Math.min(dollars[0], dollars[1]), max: Math.max(dollars[0], dollars[1]) };
  return { min: dollars[0], max: dollars[0] };
}

/** "12/31/27" → { iso: 2027-12-31, fy: FY2028, quarter: Q1 }. Federal FY starts Oct 1. */
export function dhaDate(raw: string): { iso?: string; fy?: string; quarter?: string } {
  const m = DATE_AT_END.exec(raw.trim());
  if (!m) return {};
  const mo = Number(m[1]);
  const d = Number(m[2]);
  const y = m[3].length === 2 ? 2000 + Number(m[3]) : Number(m[3]);
  if (mo < 1 || mo > 12 || d < 1 || d > 31) return {};
  const fyYear = mo >= 10 ? y + 1 : y;
  const quarter = `Q${mo >= 10 ? 1 : mo <= 3 ? 2 : mo <= 6 ? 3 : 4}`;
  return { iso: `${y}-${String(mo).padStart(2, '0')}-${String(d).padStart(2, '0')}`, fy: `FY${fyYear}`, quarter };
}

export interface DhaParseResult {
  rows: DhaForecastRow[];
  /** Data lines that ended a record but did not match the row shape — a layout change shows up here, not as silence. */
  unparsed: string[];
  updatedAsOf?: string;
}

/**
 * Parse the text the app's PDF extractor (src/lib/sam/pdf-extract.ts → pdf-parse) yields for the LRAF.
 * A record is complete when a line ends in a date; wrapped description / NAICS-title lines are joined until then.
 */
export function parseDhaForecastText(text: string): DhaParseResult {
  const lines = text.split(/\r?\n/).map((l) => l.replace(/\s+/g, ' ').trim()).filter(Boolean);
  const updatedAsOf = /Last updated as of (.+)$/i.exec(lines.find((l) => /Last updated as of/i.test(l)) ?? '')?.[1];
  const start = lines.findIndex((l) => /^Start Date$/i.test(l) || /Estimated Start Date$/i.test(l));
  const rows: DhaForecastRow[] = [];
  const unparsed: string[] = [];
  let buf: string[] = [];
  for (const line of lines.slice(start < 0 ? 0 : start + 1)) {
    if (/^Stay Connected/i.test(line) || /^Page \d+ of \d+$/i.test(line)) break;
    buf.push(line);
    if (!DATE_AT_END.test(line)) continue;
    const joined = buf.join(' ');
    buf = [];
    const m = ROW.exec(joined);
    if (!m) { unparsed.push(joined); continue; }
    const [, title, naicsRaw, psc, value, date] = m;
    const naicsTitle = /^\d{6}$/.test(naicsRaw) || /^TBD$/i.test(naicsRaw) ? undefined : naicsRaw.trim();
    const naicsCode = /^\d{6}$/.test(naicsRaw) ? naicsRaw : naicsTitle ? NAICS_BY_TITLE[naicsTitle.toUpperCase().replace(/\s+/g, ' ')] : undefined;
    const v = dhaValue(value);
    const dt = dhaDate(date);
    rows.push({
      title: title.trim(),
      naicsCode,
      naicsDescription: naicsTitle,
      pscCode: /^TBD$/i.test(psc) ? undefined : psc,
      valueRange: /^TBD$/i.test(value.trim()) ? undefined : value.trim(),
      valueMin: v.min,
      valueMax: v.max,
      startDate: dt.iso,
      fiscalYear: dt.fy,
      quarter: dt.quarter,
    });
  }
  return { rows, unparsed, updatedAsOf };
}

/** Stable id: the requirement title (start dates slip between editions; titles do not). */
export function dhaExternalId(r: DhaForecastRow): string {
  return buildDeterministicExternalId('DHA', [r.title]);
}

export function dhaForecastToDbRow(r: DhaForecastRow, opts: { syncedAt: string }): Record<string, unknown> {
  return {
    source_agency: DHA_SOURCE_AGENCY,
    source_type: 'osbp_pdf',
    source_url: DHA_FORECAST_URL,
    external_id: dhaExternalId(r),
    title: r.title,
    department: 'Department of Defense',
    bureau: 'Defense Health Agency',
    naics_code: r.naicsCode ?? null,
    naics_description: r.naicsDescription ?? null,
    psc_code: r.pscCode ?? null,
    estimated_value_min: r.valueMin ?? null,
    estimated_value_max: r.valueMax ?? null,
    estimated_value_range: r.valueRange ?? null,
    anticipated_award_date: r.startDate ?? null,
    fiscal_year: r.fiscalYear ?? null,
    anticipated_quarter: r.quarter ?? null,
    status: 'forecasted',
    last_synced_at: opts.syncedAt,
  };
}

type FetchLike = (url: string, init: { headers: Record<string, string>; signal?: AbortSignal }) => Promise<{ ok: boolean; status: number; headers: { get(n: string): string | null }; arrayBuffer: () => Promise<ArrayBuffer> }>;

/**
 * Download + extract + parse. Fails LOUD on HTTP error, a non-PDF body, zero rows or any unparsed record line —
 * never returns an empty success. `extract` is injected so tests do not need pdf.js.
 */
export async function fetchDhaForecastRows(
  extract: (buf: Buffer) => Promise<{ text: string }>,
  fetchImpl: FetchLike = fetch as unknown as FetchLike,
  now: () => Date = () => new Date(),
): Promise<{ rows: Record<string, unknown>[]; updatedAsOf?: string }> {
  const res = await fetchImpl(DHA_FORECAST_URL, {
    headers: { 'user-agent': 'Mozilla/5.0 (compatible; MindyForecastSync/1.0; +https://getmindy.ai)' },
    signal: AbortSignal.timeout(30_000),
  });
  if (!res.ok) throw new Error(`DHA forecast HTTP ${res.status}`);
  const type = res.headers.get('content-type') ?? '';
  if (!/pdf/i.test(type)) throw new Error(`DHA forecast is not a PDF (${type || 'no content-type'}) — the link moved or changed`);
  const { text } = await extract(Buffer.from(await res.arrayBuffer()));
  const parsed = parseDhaForecastText(text);
  if (parsed.unparsed.length) throw new Error(`DHA forecast: ${parsed.unparsed.length} record line(s) did not parse — layout changed: ${parsed.unparsed[0].slice(0, 120)}`);
  if (!parsed.rows.length) throw new Error('DHA forecast parsed to 0 rows — refusing an empty load');
  const syncedAt = now().toISOString();
  const byId = new Map<string, Record<string, unknown>>();
  for (const r of parsed.rows) {
    const row = dhaForecastToDbRow(r, { syncedAt });
    if (!byId.has(String(row.external_id))) byId.set(String(row.external_id), row);
  }
  return { rows: [...byId.values()], updatedAsOf: parsed.updatedAsOf };
}
