/**
 * Treasury "Dynamic Forecast" (osdbu.forecast.treasury.gov).
 *
 * A Salesforce Experience Cloud site. Its data comes from
 * `/webruntime/api/apex/execute?...&asGuest=true` — explicitly UNAUTHENTICATED,
 * so this is automatable despite treasury.gov's other host (sbecs.treas.gov)
 * being WAF'd.
 *
 * WHY THIS WAS ALMOST MISSED: probing guessed URLs returned 404 and I recorded
 * Treasury as "no public forecast". The real page was two links deep from
 * home.treasury.gov and is served by a dedicated subdomain. Guessing paths
 * proves nothing; find the page, then watch what it calls.
 *
 * SHAPE: one payload carries 7 BUREAUS, each holding several typed arrays of
 * opportunities (above250kData, recompeteOppData, newOppData,
 * simplifiedAcquisitionAwardData, micropurchaseAwardData). Separate payloads
 * are LOOKUP TABLES — {Key, Value} pairs mapping Salesforce record ids to NAICS
 * codes, PSC codes and vendor names. Without them, naics/psc/incumbent come
 * through as opaque ids like "a0QSJ000002PSgM2AW".
 */

/** The arrays on a bureau object that hold opportunity records. */
export const TREASURY_DATA_KEYS = [
  'above250kData',
  'recompeteOppData',
  'newOppData',
  'simplifiedAcquisitionAwardData',
  'micropurchaseAwardData',
] as const;

export interface TreasuryForecastRow {
  id: string;
  title: string;
  description?: string;
  bureau?: string;
  requirementType?: string;
  acquisitionPhase?: string;
  shopCartReq?: string;
  naicsCode?: string;
  naicsDescription?: string;
  pscCode?: string;
  pscDescription?: string;
  valueRange?: string;
  valueMin?: number;
  valueMax?: number;
  setAside?: string;
  contractType?: string;
  awardType?: string;
  contractVehicle?: string;
  competition?: string;
  fiscalYear?: string;
  quarter?: string;
  popState?: string;
  popCountry?: string;
  incumbentName?: string;
  bureauPoc?: string;
  programOfficePoc?: string;
  listingStage?: string;
  bucket: string;
  raw: Record<string, unknown>;
}

const BLANK = /^(tbd|tba|n\/?a|na|none|unknown|null|undefined|-{1,}|\.)$/i;

export function tCell(v: unknown): string | undefined {
  if (v === null || v === undefined || typeof v === 'boolean') return undefined;
  const s = String(v).replace(/\s+/g, ' ').trim();
  if (!s || BLANK.test(s)) return undefined;
  return s;
}

/** A Salesforce record id (15 or 18 char alphanumeric). */
export function isSalesforceId(v: unknown): boolean {
  return typeof v === 'string' && /^[a-zA-Z0-9]{15,18}$/.test(v);
}

/** Build the id→label map from the lookup payloads. */
export function buildTreasuryLookups(payloads: unknown[]): Map<string, string> {
  const m = new Map<string, string>();
  for (const p of payloads) {
    const rv = (p as { returnValue?: unknown })?.returnValue;
    if (!Array.isArray(rv)) continue;
    for (const e of rv) {
      const k = (e as { Key?: string })?.Key;
      const v = (e as { Value?: string })?.Value;
      if (typeof k === 'string' && typeof v === 'string') m.set(k, v);
    }
  }
  return m;
}

/** "541519-Other Computer Related Services" → { code, label }. */
export function splitCodedLabel(v: string | undefined): { code?: string; label?: string } {
  if (!v) return {};
  const m = /^([A-Z0-9]{2,6})\s*[-–:]\s*(.+)$/i.exec(v.trim());
  if (m) return { code: m[1].toUpperCase(), label: m[2].trim() };
  return { label: v.trim() };
}

/** "> $250K to < or = $750K" / "$1M - $5M" → bounds. */
export function treasuryValueRange(v: string | undefined): { min?: number; max?: number } {
  if (!v) return {};
  const toks = v.match(/\$\s?[\d,.]+\s*[KMB]?/gi) || [];
  const nums = toks.map(t => {
    const m = /\$\s?([\d,.]+)\s*([KMB])?/i.exec(t);
    if (!m) return NaN;
    const n = parseFloat(m[1].replace(/,/g, ''));
    const mult = { K: 1e3, M: 1e6, B: 1e9 }[(m[2] || '').toUpperCase() as 'K' | 'M' | 'B'] ?? 1;
    return Math.round(n * mult); // whole dollars: agency_forecasts.estimated_value_* are BIGINT
  }).filter(n => Number.isFinite(n) && n > 0);
  if (!nums.length) return {};
  const min = Math.round(Math.min(...nums)), max = Math.round(Math.max(...nums));
  // A federal forecast bounded below $1,000 is a malformed cell, not a figure.
  if (min < 1000) return max >= 1000 ? { max } : {};
  return { min, max };
}

/** "FY 2025 Q2" → { fy: "FY2025", quarter: "Q2" }. */
export function treasuryTiming(v: string | undefined): { fy?: string; quarter?: string } {
  const s = v || '';
  const fm = /FY\s?(\d{4})|FY\s?(\d{2})\b|\b(20\d{2})\b/i.exec(s);
  let fy: string | undefined;
  if (fm) {
    const y = fm[1] || (fm[2] ? `20${fm[2]}` : fm[3]);
    const n = Number(y);
    if (n >= 2020 && n <= 2040) fy = `FY${y}`;
  }
  const qm = /\bQ([1-4])\b/i.exec(s);
  return { fy, quarter: qm ? `Q${qm[1]}` : undefined };
}

/** Treasury set-aside text → the app's vocabulary. */
export function treasurySetAside(typeOfSbsa: string | undefined, isSetAside: string | undefined, extent: string | undefined): string | undefined {
  const t = `${typeOfSbsa || ''} ${extent || ''}`.toLowerCase();
  if (/8\s?\(?a\)?/.test(t)) return '8(a)';
  if (/sdvosb|service[-\s]?disabled/.test(t)) return 'SDVOSB';
  if (/hubzone/.test(t)) return 'HUBZone';
  if (/wosb|edwosb|women[-\s]?owned/.test(t)) return 'WOSB';
  if (/vosb|veteran[-\s]?owned/.test(t)) return 'VOSB';
  // "SB" is Treasury's own abbreviation in sbfTypeofSBSA__c.
  if (/\bsb\b|small business/.test(t)) return 'Small Business';
  if (/full and open|unrestricted/.test(t)) return 'Full and Open';
  if (/sole source/.test(t)) return 'Sole Source';
  // Fall back to the yes/no flag when the type field is empty.
  if (/^yes$/i.test(String(isSetAside || '').trim())) return 'Small Business';
  return undefined;
}

export interface TreasuryParseResult {
  rows: TreasuryForecastRow[];
  bureaus: number;
  skipped: number;
}

/**
 * Parse the bureau payload into flat opportunity rows.
 * `lookups` decodes the Salesforce ids on naics/psc/incumbent.
 */
export function parseTreasuryForecast(
  bureauPayload: unknown,
  lookups: Map<string, string>,
): TreasuryParseResult {
  const rv = (bureauPayload as { returnValue?: unknown })?.returnValue;
  if (!Array.isArray(rv)) return { rows: [], bureaus: 0, skipped: 0 };

  const rows: TreasuryForecastRow[] = [];
  let skipped = 0;

  const deref = (v: unknown): string | undefined => {
    const s = tCell(v);
    if (!s) return undefined;
    return isSalesforceId(s) ? (lookups.get(s) ?? undefined) : s;
  };

  for (const bureau of rv) {
    const bureauName = tCell((bureau as { Name?: string })?.Name);
    for (const key of TREASURY_DATA_KEYS) {
      const arr = (bureau as Record<string, unknown>)[key];
      if (!Array.isArray(arr)) continue;
      for (const rec of arr) {
        const r = rec as Record<string, unknown>;
        const title = tCell(r.Name);
        // No title = not an opportunity (Salesforce returns shell rows).
        if (!title || title.length < 4) { skipped++; continue; }

        const naics = splitCodedLabel(deref(r.sbfNAICSCode__c));
        const psc = splitCodedLabel(deref(r.sbfPSCCode__c));
        const valueRange = tCell(r.sbfEstimatedTotalContractValue__c);
        const val = treasuryValueRange(valueRange);
        const timing = treasuryTiming(tCell(r.sbfFiscalYear_QtrforAward__c));

        rows.push({
          id: String(r.Id ?? ''),
          title,
          description: tCell(r.Description__c),
          bureau: bureauName,
          requirementType: tCell(r.sbfTypeofRequirement__c),
          acquisitionPhase: tCell(r.sbfAcquisitionPhase__c),
          shopCartReq: tCell(r.sbfShopCart_req__c),
          naicsCode: naics.code,
          naicsDescription: naics.label,
          pscCode: psc.code,
          pscDescription: psc.label,
          valueRange,
          valueMin: val.min,
          valueMax: val.max,
          setAside: treasurySetAside(
            tCell(r.sbfTypeofSBSA__c),
            tCell(r.sbfSmallBusinessSetaside__c),
            tCell(r.sbfExtentCompeted__c),
          ),
          contractType: tCell(r.sbfProjectedContractType__c),
          awardType: tCell(r.sbfProjectedAwardType__c),
          contractVehicle: tCell(r.sbfProjectedContractVehicle__c),
          competition: tCell(r.sbfExtentCompeted__c),
          fiscalYear: timing.fy,
          quarter: timing.quarter,
          popState: tCell(r.sbfPlaceofPerformanceState__c)?.toUpperCase().slice(0, 2),
          popCountry: tCell(r.sbfPlaceofPerformanceCountry__c),
          incumbentName: deref(r.sbfIncumbentVendorName__c),
          bureauPoc: tCell(r.sbfBureauPointofContact__c),
          programOfficePoc: tCell(r.sbfProgramOfficePointofContact__c),
          listingStage: tCell(r.sbfListingID__c),
          bucket: key,
          raw: r,
        });
      }
    }
  }

  return { rows, bureaus: rv.length, skipped };
}

/**
 * Deterministic id. Treasury's Salesforce record Id is genuinely unique and
 * stable across refreshes, so it is the key — no content hash needed, unlike
 * the sources whose titles repeat across offices.
 */
export function treasuryExternalId(r: TreasuryForecastRow): string {
  return `TREAS-${(r.id || r.title).toUpperCase().replace(/[^A-Z0-9]+/g, '-').slice(0, 110)}`;
}

// ── Direct fetch (no browser) ────────────────────────────────────────────────────────────────
// Measured 2026-12-12: the guest apex endpoint answers a plain POST — no session, no cookies, no
// headless browser — with every live record (202 distinct forecasts, 7 bureaus). The classnames are Salesforce-generated
// ids of the site's Apex controllers; if Treasury republishes the site they can change, and the
// fetch then FAILS LOUD (HTTP error / no returnValue / zero rows), never "succeeds" with nothing.

export const TREASURY_APEX_URL =
  'https://osdbu.forecast.treasury.gov/webruntime/api/apex/execute?language=en-US&asGuest=true&htmlEncode=false';
export const TREASURY_SOURCE_URL = 'https://osdbu.forecast.treasury.gov/forecast';
const DATA_CLASS = '@udd/01pSJ000000H5BV';
const LOOKUP_CLASS = '@udd/01pSJ000000H5BR';
const EMPTY_FILTERS = {
  fiscalYearFilter: [], bureauFilter: [], NAICSFilter: [], PSCFilter: [], setAsideFilter: [],
  periodOfPerformanceFilter: [], totalContractValueFilter: [], vendorNameFilter: [],
  placeOfPerformanceFilter: [], opportunityTypeFilter: [],
};
/** Vendor names arrive only as Salesforce ids on the records; NAICS/PSC lookups back up the __r labels. */
export const TREASURY_LOOKUP_METHODS = ['getListForFilter_VendorName', 'getListForFilter_NAICS', 'getListForFilter_Psc'] as const;

export function treasuryApexBody(kind: 'data' | (typeof TREASURY_LOOKUP_METHODS)[number]): string {
  if (kind === 'data') {
    return JSON.stringify({ namespace: '', classname: DATA_CLASS, method: 'getData', isContinuation: false, params: EMPTY_FILTERS, cacheable: false });
  }
  return JSON.stringify({ namespace: '', classname: LOOKUP_CLASS, method: kind, isContinuation: false, cacheable: false });
}

/** NAICS/PSC labels carried on the record itself (`sbfNAICSCode__r`, `sbfPSCCode__r`), keyed by their ids. */
export function treasuryInlineLookups(bureauPayload: unknown): Map<string, string> {
  const m = new Map<string, string>();
  const rv = (bureauPayload as { returnValue?: unknown })?.returnValue;
  if (!Array.isArray(rv)) return m;
  for (const b of rv) {
    for (const key of TREASURY_DATA_KEYS) {
      const arr = (b as Record<string, unknown>)[key];
      if (!Array.isArray(arr)) continue;
      for (const r of arr as Array<Record<string, any>>) {
        const n = r.sbfNAICSCode__r, p = r.sbfPSCCode__r;
        if (n?.Id && typeof n.SBF_NAICS_Description__c === 'string') m.set(n.Id, n.SBF_NAICS_Description__c);
        if (p?.Id && typeof p.sbfPSCCodeandDefinition__c === 'string') m.set(p.Id, p.sbfPSCCodeandDefinition__c);
      }
    }
  }
  return m;
}

/** One parsed Treasury row → an agency_forecasts row. Point-of-contact fields are deliberately not written. */
export function treasuryForecastToDbRow(r: TreasuryForecastRow, opts: { syncedAt: string }): Record<string, unknown> {
  return {
    source_agency: 'Treasury',
    source_type: 'osdbu_salesforce',
    source_url: TREASURY_SOURCE_URL,
    external_id: treasuryExternalId(r),
    title: r.title,
    description: r.description || null,
    bureau: r.bureau || null,
    contracting_office: r.bureau || null,
    naics_code: r.naicsCode || null,
    naics_description: r.naicsDescription || null,
    psc_code: r.pscCode || null,
    fiscal_year: r.fiscalYear || null,
    anticipated_quarter: r.quarter || null,
    estimated_value_min: r.valueMin ?? null,
    estimated_value_max: r.valueMax ?? null,
    estimated_value_range: r.valueRange || null,
    set_aside_type: r.setAside || null,
    contract_type: r.contractType || null,
    incumbent_name: r.incumbentName || null,
    pop_state: r.popState || null,
    status: 'forecasted',
    last_synced_at: opts.syncedAt,
  };
}

/**
 * ONE deadline for all (≤ 5) Treasury requests. Treasury is fetched last, then everything is upserted, so a hung
 * endpoint would otherwise run out the route's 120 s maxDuration and lose the DHS and DOE rows already fetched.
 */
export const TREASURY_FETCH_TIMEOUT_MS = 25_000;

type FetchLike = (url: string, init: { method: string; headers: Record<string, string>; body: string; signal?: AbortSignal }) => Promise<{ ok: boolean; status: number; json: () => Promise<unknown> }>;

async function apex(fetchImpl: FetchLike, body: string, label: string, signal: AbortSignal): Promise<unknown> {
  const res = await fetchImpl(TREASURY_APEX_URL, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'user-agent': 'Mozilla/5.0 (compatible; MindyForecastSync/1.0; +https://getmindy.ai)' },
    body,
    signal,
  });
  if (!res.ok) throw new Error(`Treasury ${label} HTTP ${res.status}`);
  const j = await res.json();
  if (!j || typeof j !== 'object' || !('returnValue' in (j as object))) throw new Error(`Treasury ${label}: no returnValue — the site's Apex controller changed`);
  return j;
}

/**
 * Fetch the live Treasury forecast and map it to agency_forecasts rows. Sequential calls (≤ 4, ~1 s apart in
 * production is not needed: 4 requests per daily run). Throws on any failure or an empty result — never returns [].
 */
export async function fetchTreasuryForecastRows(
  fetchImpl: FetchLike = fetch as unknown as FetchLike,
  now: () => Date = () => new Date(),
  timeoutMs: number = TREASURY_FETCH_TIMEOUT_MS,
): Promise<Record<string, unknown>[]> {
  const signal = AbortSignal.timeout(timeoutMs);
  const data = await apex(fetchImpl, treasuryApexBody('data'), 'getData', signal);
  const lookupPayloads: unknown[] = [];
  for (const m of TREASURY_LOOKUP_METHODS) lookupPayloads.push(await apex(fetchImpl, treasuryApexBody(m), m, signal));
  const lookups = buildTreasuryLookups(lookupPayloads);
  for (const [k, v] of treasuryInlineLookups(data)) if (!lookups.has(k)) lookups.set(k, v);
  const parsed = parseTreasuryForecast(data, lookups);
  if (!parsed.rows.length) throw new Error(`Treasury getData parsed to 0 rows (${parsed.bureaus} bureaus) — refusing empty upsert`);
  const syncedAt = now().toISOString();
  // One forecast is listed in several of a bureau's arrays (an above-$250K item is also a recompete), so the payload
  // double-counts: measured 2026-12-12, 404 array entries = 202 distinct forecasts. Keep the first listing per id.
  const byId = new Map<string, Record<string, unknown>>();
  for (const r of parsed.rows) {
    const row = treasuryForecastToDbRow(r, { syncedAt });
    if (!byId.has(String(row.external_id))) byId.set(String(row.external_id), row);
  }
  return [...byId.values()];
}
