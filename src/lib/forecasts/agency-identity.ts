/**
 * THE ONE forecast agency resolver — canonical agency identity for `agency_forecasts`.
 *
 * ── WHY THIS EXISTS (audit 2026-09-14) ───────────────────────────────────────────────────
 * Forecast agency matching was raw SUBSTRING ILIKE against `department` and/or `source_agency`,
 * implemented FOUR separate times (map-data's applyForecastFilters, forecasts/query.ts for MCP,
 * api/forecasts/route.ts, and a private regex list in utils/agency-forecasts-live.ts). That
 * produced two opposite failures at once, both measured live on prod:
 *
 *  1. FALSE NEGATIVES — 9 of the 16 map Agency presets returned ZERO forecasts. The presets send
 *     needles built for SAM's `department` text ("DEFENSE", "HEALTH AND HUMAN SERVICES"), but
 *     forecast rows store an ABBREVIATION in `source_agency` and `department` is NULL for 78% of
 *     the corpus. Unreachable by agency: DoD 11,789 · HHS 5,504 · DHS 1,644 · DOE 1,301 · DOJ 619 ·
 *     NASA 189 · EPA 50. Only 7,672 of 35,751 rows (21.5%) could be reached by agency at all.
 *  2. FALSE POSITIVES — `agency=EPA` returned 7,246 rows against a real EPA corpus of 50, because
 *     "D-EPA-RTMENT" contains "EPA". `agency=SEC` returned 170 rows: "Social SEC-urity
 *     Administration". A substring is not an identity.
 *
 * ── THE FIX: `source_agency` IS A CLOSED VOCABULARY ──────────────────────────────────────
 * `agency_forecasts.source_agency` is 100% populated and holds exactly 20 distinct values
 * (verified 2026-09-14 over all 35,751 rows). So agency identity resolves to a SET OF EXACT
 * CODES and filters with `source_agency.in.(…)` — never a substring. That single change kills
 * both failure classes, and because every surface calls this one resolver, Maps / MCP / the
 * saved-search alert evaluator can no longer disagree about what an agency name MEANS.
 *
 * ── ROLLUP IS PARENT → CHILD ONLY, NEVER CHILD → PARENT ──────────────────────────────────
 * "DOD" rolls up to the DoD components we actually hold (NAVY, ONR, NRL, USACE). "TSA" does NOT
 * roll up to DHS: a child inheriting its parent's department-level rows is the EPA bug wearing a
 * different hat — it would answer a narrow question with 1,644 rows that are not about TSA. A
 * child with no forecasts of its own resolves to ZERO rows and reports `coverage:'none'` plus the
 * `parentWithData` that does publish, so the surface can say so honestly instead of inventing a
 * match. See docs/REPAIR-LEDGER.md and the DLA/USFS parent-firehose note in gov-contacts/agency-search.ts.
 *
 * Alias text is NOT re-invented here: `src/data/agency-aliases.json` (454 curated aliases, 9 other
 * importers) still owns "PENTAGON"/"DoD"/"DEFENSE" → "Department of Defense". This module adds the
 * one mapping that exists nowhere else — canonical identity → forecast `source_agency` codes.
 */
import aliasData from '@/data/agency-aliases.json';

/**
 * The CLOSED set of `source_agency` values. Verified against all 35,751 rows on 2026-09-14
 * (20 distinct, zero NULL). If an ingest ever writes a 21st code, add it here AND give it an
 * identity below — otherwise it is reachable only by its literal code.
 */
export const FORECAST_SOURCE_AGENCY_CODES = [
  'DHS', 'DOE', 'DOI', 'DOJ', 'DOL', 'DOT', 'EPA', 'GSA', 'HHS', 'NASA',
  'NAVY', 'NRC', 'NRL', 'NSF', 'ONR', 'SSA', 'STATE', 'Treasury', 'USACE', 'USDA', 'VA',
] as const;
export type ForecastSourceAgencyCode = (typeof FORECAST_SOURCE_AGENCY_CODES)[number];

const CODE_BY_UPPER = new Map<string, string>(
  FORECAST_SOURCE_AGENCY_CODES.map((c) => [c.toUpperCase(), c]),
);

/** How completely this identity is represented in the forecast corpus. */
export type ForecastAgencyCoverage =
  | 'represented'  // we hold forecasts published under this identity
  | 'partial'      // only SOME components of this identity publish forecasts (e.g. Army → USACE only)
  | 'none';        // a known agency we hold NO forecasts for — an honest zero, never a guess

export interface ForecastAgencyIdentity {
  /** Stable key, also accepted as an input term. */
  key: string;
  /** Human label for honest UI/agent copy. */
  label: string;
  /** Exact `source_agency` codes this identity resolves to. Empty = no coverage. */
  codes: string[];
  coverage: ForecastAgencyCoverage;
  /** Set when coverage !== 'represented': the parent that DOES publish, for honest messaging. */
  parentWithData?: string;
  /** Extra accepted spellings beyond the shared alias corpus. */
  aliases?: string[];
  /** Why coverage is partial/none — surfaced verbatim so nobody re-derives it. */
  note?: string;
}

/**
 * Identity table. Keyed by canonical agency identity, NOT by source code — several identities
 * (DOD, ARMY) map to multiple codes, and several (FAA, TSA, FBI…) map to none.
 */
export const FORECAST_AGENCY_IDENTITIES: ForecastAgencyIdentity[] = [
  // ── Parent rollups (parent → the children we actually hold) ──────────────────────────
  {
    key: 'DOD', label: 'Department of Defense',
    codes: ['NAVY', 'ONR', 'NRL', 'USACE'], coverage: 'partial',
    aliases: ['DOD', 'DD', 'DEFENSE', 'DEPARTMENT OF DEFENSE', 'DEPT OF DEFENSE', 'PENTAGON', 'MILITARY'],
    note: 'DoD forecasts come from the Navy (LRAE), ONR, NRL and the Army Corps. Air Force, Army proper, DLA, DISA and DARPA publish no forecast feed we ingest.',
  },
  {
    key: 'NAVY', label: 'Department of the Navy',
    codes: ['NAVY', 'ONR', 'NRL'], coverage: 'represented',
    // NAVFAC / NAVAIR / NAVSEA are CHILD identities (DoDAAC-anchored) — NOT aliases of the parent.
    // Leaving them here made each command return all 8,881 Navy rows (21,961 false-positive returns).
    // NAVSUP is deliberately unresolved (free-text "NAVSUP WSS" has no DoDAAC) — do not add it.
    aliases: ['NAVY', 'DON', 'DEPARTMENT OF THE NAVY', 'US NAVY', 'U S NAVY'],
    note: 'Navy rolls up its research labs (ONR, NRL), which publish under their own source codes but are Department of the Navy. Command-level children (NAVFAC/NAVAIR/NAVSEA) are separate identities.',
  },
  {
    key: 'ARMY', label: 'Department of the Army',
    codes: ['USACE'], coverage: 'partial', parentWithData: 'DOD',
    aliases: ['ARMY', 'DEPARTMENT OF THE ARMY', 'DEPT OF THE ARMY', 'US ARMY', 'U S ARMY'],
    note: 'PARTIALLY REPRESENTED THROUGH USACE. The Army Corps of Engineers is the only Army component publishing a forecast feed we ingest — this is neither full Army coverage nor an absence of Army forecasts.',
  },

  // ── Directly represented identities ──────────────────────────────────────────────────
  { key: 'USACE', label: 'U.S. Army Corps of Engineers', codes: ['USACE'], coverage: 'represented',
    aliases: ['USACE', 'ARMY CORPS OF ENGINEERS', 'CORPS OF ENGINEERS', 'US ARMY CORPS OF ENGINEERS', 'U S ARMY CORPS OF ENGINEERS', 'ARMY CORPS'] },
  { key: 'ONR', label: 'Office of Naval Research', codes: ['ONR'], coverage: 'represented',
    aliases: ['ONR', 'OFFICE OF NAVAL RESEARCH'] },
  { key: 'NRL', label: 'Naval Research Laboratory', codes: ['NRL'], coverage: 'represented',
    aliases: ['NRL', 'NAVAL RESEARCH LABORATORY', 'NAVAL RESEARCH LAB'] },
  { key: 'HHS', label: 'Department of Health and Human Services', codes: ['HHS'], coverage: 'represented',
    aliases: ['HHS', 'HEALTH AND HUMAN SERVICES', 'DEPARTMENT OF HEALTH AND HUMAN SERVICES', 'HEALTH & HUMAN SERVICES', 'DHHS'] },
  { key: 'DHS', label: 'Department of Homeland Security', codes: ['DHS'], coverage: 'represented',
    aliases: ['DHS', 'HOMELAND SECURITY', 'DEPARTMENT OF HOMELAND SECURITY'] },
  { key: 'DOE', label: 'Department of Energy', codes: ['DOE'], coverage: 'represented',
    aliases: ['DOE', 'ENERGY', 'DEPARTMENT OF ENERGY'] },
  { key: 'DOJ', label: 'Department of Justice', codes: ['DOJ'], coverage: 'represented',
    aliases: ['DOJ', 'JUSTICE', 'DEPARTMENT OF JUSTICE'] },
  { key: 'NASA', label: 'NASA', codes: ['NASA'], coverage: 'represented',
    aliases: ['NASA', 'NATIONAL AERONAUTICS AND SPACE ADMINISTRATION', 'NATIONAL AERONAUTICS'] },
  { key: 'EPA', label: 'Environmental Protection Agency', codes: ['EPA'], coverage: 'represented',
    aliases: ['EPA', 'ENVIRONMENTAL PROTECTION AGENCY', 'ENVIRONMENTAL PROTECTION'] },
  { key: 'GSA', label: 'General Services Administration', codes: ['GSA'], coverage: 'represented',
    aliases: ['GSA', 'GENERAL SERVICES ADMINISTRATION', 'GENERAL SERVICES'] },
  { key: 'VA', label: 'Department of Veterans Affairs', codes: ['VA'], coverage: 'represented',
    aliases: ['VA', 'VETERANS AFFAIRS', 'DEPARTMENT OF VETERANS AFFAIRS', 'VETERANS'] },
  { key: 'DOI', label: 'Department of the Interior', codes: ['DOI'], coverage: 'represented',
    aliases: ['DOI', 'INTERIOR', 'DEPARTMENT OF THE INTERIOR'] },
  { key: 'USDA', label: 'Department of Agriculture', codes: ['USDA'], coverage: 'represented',
    aliases: ['USDA', 'AGRICULTURE', 'DEPARTMENT OF AGRICULTURE'] },
  { key: 'DOT', label: 'Department of Transportation', codes: ['DOT'], coverage: 'represented',
    aliases: ['DOT', 'TRANSPORTATION', 'DEPARTMENT OF TRANSPORTATION'] },
  { key: 'DOL', label: 'Department of Labor', codes: ['DOL'], coverage: 'represented',
    aliases: ['DOL', 'LABOR', 'DEPARTMENT OF LABOR'] },
  { key: 'Treasury', label: 'Department of the Treasury', codes: ['Treasury'], coverage: 'represented',
    aliases: ['TREASURY', 'DEPARTMENT OF THE TREASURY', 'DEPT OF THE TREASURY'] },
  { key: 'SSA', label: 'Social Security Administration', codes: ['SSA'], coverage: 'represented',
    aliases: ['SSA', 'SOCIAL SECURITY', 'SOCIAL SECURITY ADMINISTRATION'] },
  { key: 'NRC', label: 'Nuclear Regulatory Commission', codes: ['NRC'], coverage: 'represented',
    aliases: ['NRC', 'NUCLEAR REGULATORY COMMISSION', 'NUCLEAR REGULATORY'] },
  { key: 'NSF', label: 'National Science Foundation', codes: ['NSF'], coverage: 'represented',
    aliases: ['NSF', 'NATIONAL SCIENCE FOUNDATION', 'NATIONAL SCIENCE'] },
  // Department of State — the SEVENTH slice of the SAME `forecast_gsa_gateway` FCO source. State
  // joined FCO upstream on 2026-08-19/20 (396 rows in a two-day window). The identity is registered
  // ahead of the canonical CSV ingest so the resolver is ready and every surface agrees the moment
  // the rows land; until then `STATE` resolves to an HONEST ZERO rather than a substring guess.
  // ⚠️ "STATE" is a dangerous needle — it appears inside "United States", "Real Estate",
  // "Interstate". Exact controlled identity ONLY; never a substring match.
  { key: 'STATE', label: 'Department of State', codes: ['STATE'], coverage: 'represented',
    aliases: ['STATE', 'DEPARTMENT OF STATE', 'US DEPARTMENT OF STATE', 'U S DEPARTMENT OF STATE',
              'STATE DEPARTMENT', 'DOS', 'STATE DEPARTMENT OF'],
    note: 'Seventh GSA Gateway (FCO) CSV slice — same canonical source instance forecast_gsa_gateway, NOT a separate source.' },

  // ── Known agencies with NO forecast coverage ─────────────────────────────────────────
  // FAA, FBI, DEA and ATF were here as coverage:'none' until 2026-12-12. The read-only measurement of
  // 2026-12-12T18:53:34.447Z found their rows HELD under DOT/DOJ bureau values, so — like TSA before them —
  // each is now a real CHILD identity below. Exactly one record per agency, never two.
  // These resolve to ZERO rows on purpose. Before this table they were silently substring-
  // matched into whatever text happened to contain their letters (SEC → 170 "Social SECurity"
  // rows). A recognised identity with an honest zero beats a confident wrong answer.
  // TSA was here as coverage:'none' until 2026-09-14. It is now a real CHILD identity — DHS's
  // APFS `bureau` carries "TSA" on 83 rows — so it lives in FORECAST_CHILD_IDENTITIES instead.
  // Two contradictory records of one agency is how a resolver starts lying; there is exactly one.
  { key: 'DLA', label: 'Defense Logistics Agency', codes: [], coverage: 'none', parentWithData: 'DOD',
    aliases: ['DLA', 'DEFENSE LOGISTICS AGENCY', 'DEFENSE LOGISTICS'],
    note: 'Mindy holds no DLA forecast rows. DLA Distribution posts a "Business Opportunities Forecast" PDF on dla.mil, but the site refuses automated access (HTTP 403, 2026-12-13), so it is not held. DLA buying demand is covered by the DIBBS RFQ dataset, not agency_forecasts.' },
  { key: 'SOCOM', label: 'U.S. Special Operations Command', codes: [], coverage: 'none', parentWithData: 'DOD',
    aliases: [
      'SOCOM', 'USSOCOM', 'U.S. SPECIAL OPERATIONS COMMAND', 'US SPECIAL OPERATIONS COMMAND',
      'UNITED STATES SPECIAL OPERATIONS COMMAND', 'SPECIAL OPERATIONS', 'SPECIAL OPS',
      'U.S. SPECIAL OPERATIONS COMMAND (SOCOM)',
    ],
    note: 'No SOCOM/USSOCOM forecast publisher in agency_forecasts. DoD coverage is Navy/ONR/NRL/USACE only — not USSOCOM. Alias matching is not coverage.' },
  { key: 'SEC', label: 'Securities and Exchange Commission', codes: [], coverage: 'none',
    aliases: ['SEC', 'SECURITIES AND EXCHANGE COMMISSION', 'SECURITIES AND EXCHANGE'],
    note: 'SEC publishes a public procurement forecast (a PDF of expiring contracts: "SEC FY2027 and Q1 FY2028 Procurement Forecast", sec.gov, dated 2026-11-10) that Mindy does not hold yet, so this is a coverage gap, not an agency that publishes nothing. Previously substring-matched 170 "Social SECurity Administration" rows.' },
  // ── Dispositions (coverage loop, docs/agents/coverage-team.md, 2026-12-12) ────────────────────
  // Large buyers that read as "unresolved" although we KNOW there is no forecast to hold. A known
  // no-publisher answer is more honest than an unknown name, and the surfaces then point to what
  // we do hold. Each carries its evidence; revisit when the evidence changes.
  { key: 'AIR_FORCE', label: 'Department of the Air Force', codes: [], coverage: 'none', parentWithData: 'DOD',
    aliases: ['AIR FORCE', 'USAF', 'US AIR FORCE', 'U S AIR FORCE', 'UNITED STATES AIR FORCE', 'DEPARTMENT OF THE AIR FORCE', 'DEPT OF THE AIR FORCE', 'AFMC', 'AFLCMC'],
    note: 'No public Air Force forecast: AFMC shares expiring-contract lists by email request only and the AFLCMC file refuses automated access (docs/FORECAST-SOURCE-LEDGER.md, verified 2026-08-01). Air Force expiring contracts are held in the recompete data instead.' },
  { key: 'US_MINT', label: 'United States Mint', codes: [], coverage: 'none', parentWithData: 'Treasury',
    aliases: ['US MINT', 'U S MINT', 'UNITED STATES MINT', 'THE MINT'],
    note: "Treasury's published forecast does not include the Mint: its 7 bureaus measured live on 2026-12-12 (IRS, BEP, Fiscal Service, FinCEN, TTB, TIGTA, CDFI) and no Mint rows held." },
  { key: 'ASPR', label: 'HHS Administration for Strategic Preparedness and Response', codes: [], coverage: 'none', parentWithData: 'HHS',
    aliases: ['ASPR', 'ADMINISTRATION FOR STRATEGIC PREPAREDNESS AND RESPONSE', 'OFFICE OF ASSISTANT SECRETARY FOR PREPAREDNESS AND RESPONSE', 'OFFICE OF THE ASSISTANT SECRETARY FOR PREPAREDNESS AND RESPONSE', 'ASSISTANT SECRETARY FOR PREPAREDNESS AND RESPONSE'],
    note: 'No ASPR rows in the HHS forecast we hold (read-only measurement 2026-12-12T18:53:34.447Z). BARDA/ASPR acquisitions are not in the HHS published forecast.' },
  // DoD probe 2026-12-12 (coverage loop). Each read "unresolved"; the probe established what exists. DHA, USTRANSCOM and DCSA are NOT here:
  // each publishes a public forecast a script can read (DHA a PDF on dha.mil; USTRANSCOM a workbook and DCSA a PDF, both attached
  // to SAM.gov special notices we already sync) and gets a real identity once its rows are loaded.
  { key: 'MDA', label: 'Missile Defense Agency', codes: [], coverage: 'none', parentWithData: 'DOD',
    aliases: ['MDA', 'MISSILE DEFENSE AGENCY'],
    note: 'No current public MDA acquisition forecast (DoD probe 2026-12-12: only 2015-16 conference slides; mda.mil business pages do not serve one). MDA planned buys surface as SAM.gov notices.' },
  { key: 'DISA', label: 'Defense Information Systems Agency', codes: [], coverage: 'none', parentWithData: 'DOD',
    aliases: ['DISA', 'DEFENSE INFORMATION SYSTEMS AGENCY'],
    note: 'DISA publishes its procurement forecast at its Forecast to Industry event and through GovWin (login required); no public file a script can read (DoD probe 2026-12-12).' },
  { key: 'DTRA', label: 'Defense Threat Reduction Agency', codes: [], coverage: 'none', parentWithData: 'DOD',
    aliases: ['DTRA', 'DEFENSE THREAT REDUCTION AGENCY'],
    note: 'DTRA publishes dated acquisition-forecast PDFs on dtra.mil, but the site refuses automated access (HTTP 403, DoD probe 2026-12-12); not held.' },
];

/**
 * ── SUBAGENCY (CHILD) IDENTITY ───────────────────────────────────────────────────────────
 *
 * A child market (USCG, NAVFAC, NIH…) has no `source_agency` of its own — its rows live inside a
 * PARENT corpus. Audited 2026-09-14 (`tasks/subagency-forecast-anchor-audit-2026-09-14.md`).
 *
 * TWO FAILURES THIS CLOSES, both measured on prod:
 *   • `NAVFAC`/`NAVAIR`/`NAVSEA` each returned ALL 8,881 Navy rows — 21,961 false-positive
 *     row-returns — because the alias resolved to the Navy parent identity.
 *   • `USCG`, `CBP`, `FEMA`, `TSA`, `USSS`, `CMS`, `NIH`, `FWS`, `NPS`, `Forest Service`, `FAS`,
 *     `PBS` all returned 0 — 3,004 rows owned and unreachable.
 *
 * ⚠️ AN ALIAS RESOLVES AN IDENTITY. A STRUCTURED ANCHOR SELECTS THE ROWS.
 * Alias text is NEVER the row selector. No title/description matching, no `%term%` — that is the
 * exact defect the department-level fix removed ("d-EPA-rtment" matched EPA).
 *
 * The anchor FIELD differs per source family, and that is stated rather than hidden:
 *   • DHS `api`        — `bureau` is a source-native APFS component path ("USCG/CG-SHORE"); the
 *                        child is the segment before the first "/".
 *   • HHS `sbcx_api`   — `bureau` is "HHS <COMPONENT>"; exact value.
 *   • DOI/USDA/GSA     — `bureau` is the source's own bureau name; exact value.
 *   • NAVY `lrae_xlsx` — `bureau` is FLAT ("Department of the Navy" on 8,754 of 8,821 rows), so the
 *                        command comes from `contracting_office` (a DoDAAC) resolved through the
 *                        FPDS-derived `dodaac_directory`. Curated into a fixed code set below.
 */
export type ForecastChildAnchor =
  /**
   * `bureau` equals one of these exactly (DOI / USDA / GSA / HHS). Optional `offices`: OR
   * `contracting_office` equals one of these exactly. Gateway exports (DOI / DOT / USDA) often carry
   * the department name in `bureau` and the real buyer only in `contracting_office`, so a bureau-only
   * anchor is a SUBSET of the child's rows. Each office value is a measured, curated source string;
   * never a substring and never free text.
   */
  | { kind: 'bureau_exact'; values: string[]; offices?: string[] }
  /** `bureau` is "<COMPONENT>" or starts "<COMPONENT>/" (DHS APFS component path). */
  | { kind: 'bureau_component'; components: string[] }
  /** `contracting_office` is one of these DoDAACs (NAVY commands). */
  | { kind: 'office_code'; codes: string[] };

export interface ForecastChildIdentity {
  key: string;
  label: string;
  /** Parent identity key in FORECAST_AGENCY_IDENTITIES. */
  parent: string;
  /** The single `source_agency` the child's rows live under — scoped FIRST, always. */
  parentSourceAgency: string;
  /** Resolve the IDENTITY only. Never used to select rows. */
  aliases: string[];
  anchor: ForecastChildAnchor;
  /** THIN = real but small; PARTIAL = known mapping gaps. Never presented as comprehensive. */
  coverage: 'represented' | 'partial' | 'thin';
  confidence: 'deterministic' | 'high_confidence';
  /**
   * Row count measured at audit time — a regression FLOOR, not a runtime value. The forecast corpus grows daily
   * (sync crons), so the live count is expected to be ≥ this; a live count BELOW it means the anchor lost rows and
   * fails `npm run verify:forecast-agency`. Re-audit when growth makes the floor stale.
   */
  auditedRows: number;
  note?: string;
}

/**
 * The 40 shipped child identities. Values are COPIED FROM MEASURED EVIDENCE (the audit queries),
 * never reconstructed from memory. Re-derive with `npm run verify:forecast-agency` before editing.
 */
export const FORECAST_CHILD_IDENTITIES: ForecastChildIdentity[] = [
  // ── DHS — source-native APFS component path ("USCG/CG-SHORE") ─────────────────────────
  { key: 'USCG', label: 'U.S. Coast Guard', parent: 'DHS', parentSourceAgency: 'DHS',
    aliases: ['USCG', 'COAST GUARD', 'US COAST GUARD', 'U S COAST GUARD', 'UNITED STATES COAST GUARD'],
    anchor: { kind: 'bureau_component', components: ['USCG'] },
    coverage: 'represented', confidence: 'deterministic', auditedRows: 702 },
  { key: 'CBP', label: 'U.S. Customs and Border Protection', parent: 'DHS', parentSourceAgency: 'DHS',
    aliases: ['CBP', 'CUSTOMS AND BORDER PROTECTION', 'US CUSTOMS AND BORDER PROTECTION', 'CUSTOMS AND BORDER'],
    anchor: { kind: 'bureau_component', components: ['CBP'] },
    coverage: 'represented', confidence: 'deterministic', auditedRows: 256 },
  { key: 'FEMA', label: 'Federal Emergency Management Agency', parent: 'DHS', parentSourceAgency: 'DHS',
    aliases: ['FEMA', 'FEDERAL EMERGENCY MANAGEMENT AGENCY', 'EMERGENCY MANAGEMENT AGENCY'],
    anchor: { kind: 'bureau_component', components: ['FEMA'] },
    coverage: 'represented', confidence: 'deterministic', auditedRows: 117 },
  { key: 'TSA', label: 'Transportation Security Administration', parent: 'DHS', parentSourceAgency: 'DHS',
    aliases: ['TSA', 'TRANSPORTATION SECURITY ADMINISTRATION', 'TRANSPORTATION SECURITY'],
    anchor: { kind: 'bureau_component', components: ['TSA'] },
    coverage: 'represented', confidence: 'deterministic', auditedRows: 83 },
  { key: 'USSS', label: 'U.S. Secret Service', parent: 'DHS', parentSourceAgency: 'DHS',
    aliases: ['USSS', 'SECRET SERVICE', 'US SECRET SERVICE', 'U S SECRET SERVICE'],
    anchor: { kind: 'bureau_component', components: ['USSS'] },
    coverage: 'represented', confidence: 'deterministic', auditedRows: 59 },

  // MEASURED 2026-12-12T16:05:40Z (read-only, Eric's local session): ICE = exact "ICE" (1) plus 10 "ICE/…" office
  // paths (165), 166 rows total; USCIS = "USCIS" (116). No other DHS bureau starts with ICE or USCIS.
  { key: 'ICE', label: 'U.S. Immigration and Customs Enforcement', parent: 'DHS', parentSourceAgency: 'DHS',
    aliases: ['ICE', 'IMMIGRATION AND CUSTOMS ENFORCEMENT', 'US IMMIGRATION AND CUSTOMS ENFORCEMENT', 'U S IMMIGRATION AND CUSTOMS ENFORCEMENT'],
    anchor: { kind: 'bureau_component', components: ['ICE'] },
    coverage: 'represented', confidence: 'deterministic', auditedRows: 166 },
  { key: 'USCIS', label: 'U.S. Citizenship and Immigration Services', parent: 'DHS', parentSourceAgency: 'DHS',
    aliases: ['USCIS', 'CITIZENSHIP AND IMMIGRATION SERVICES', 'US CITIZENSHIP AND IMMIGRATION SERVICES', 'U S CITIZENSHIP AND IMMIGRATION SERVICES'],
    anchor: { kind: 'bureau_component', components: ['USCIS'] },
    coverage: 'represented', confidence: 'deterministic', auditedRows: 116 },

  // ── HHS — source-native "HHS <COMPONENT>" ─────────────────────────────────────────────
  { key: 'CMS', label: 'Centers for Medicare & Medicaid Services', parent: 'HHS', parentSourceAgency: 'HHS',
    aliases: ['CMS', 'CENTERS FOR MEDICARE AND MEDICAID SERVICES', 'CENTERS FOR MEDICARE MEDICAID SERVICES', 'MEDICARE AND MEDICAID'],
    anchor: { kind: 'bureau_exact', values: ['HHS CMS'] },
    // RE-AUDITED 2026-12-12T16:05:40Z (read-only, Eric's local session): 144 rows (was 80 at the 2026-09-14 audit).
    coverage: 'represented', confidence: 'deterministic', auditedRows: 144 },
  { key: 'NIH', label: 'National Institutes of Health', parent: 'HHS', parentSourceAgency: 'HHS',
    aliases: ['NIH', 'NATIONAL INSTITUTES OF HEALTH', 'NATIONAL INSTITUTE OF HEALTH'],
    anchor: { kind: 'bureau_exact', values: ['HHS NIH'] },
    // RE-AUDITED 2026-12-12T16:05:40Z: 290 rows (was 34 at the 2026-09-14 audit).
    coverage: 'represented', confidence: 'deterministic', auditedRows: 290 },
  // MEASURED 2026-12-12T16:05:40Z: bureau "HHS FDA" (1,033 rows), "HHS CDC" (560 rows).
  { key: 'FDA', label: 'Food and Drug Administration', parent: 'HHS', parentSourceAgency: 'HHS',
    aliases: ['FDA', 'FOOD AND DRUG ADMINISTRATION', 'US FOOD AND DRUG ADMINISTRATION', 'U S FOOD AND DRUG ADMINISTRATION'],
    anchor: { kind: 'bureau_exact', values: ['HHS FDA'] },
    coverage: 'represented', confidence: 'deterministic', auditedRows: 1033 },
  { key: 'CDC', label: 'Centers for Disease Control and Prevention', parent: 'HHS', parentSourceAgency: 'HHS',
    aliases: ['CDC', 'CENTERS FOR DISEASE CONTROL AND PREVENTION', 'CENTERS FOR DISEASE CONTROL', 'CENTER FOR DISEASE CONTROL'],
    anchor: { kind: 'bureau_exact', values: ['HHS CDC'] },
    coverage: 'represented', confidence: 'deterministic', auditedRows: 560 },
  // MEASURED 2026-12-12T18:53:34.447Z (read-only, Eric's local session): bureau "HHS IHS" (4,059 rows).
  { key: 'IHS', label: 'Indian Health Service', parent: 'HHS', parentSourceAgency: 'HHS',
    aliases: ['IHS', 'INDIAN HEALTH SERVICE', 'INDIAN HEALTH'],
    anchor: { kind: 'bureau_exact', values: ['HHS IHS'] },
    coverage: 'represented', confidence: 'deterministic', auditedRows: 4059 },

  // ── Treasury — source-native bureau name ──────────────────────────────────────────────
  // MEASURED 2026-12-12T16:05:40Z: bureau "INTERNAL REVENUE SERVICE" (71 rows).
  { key: 'IRS', label: 'Internal Revenue Service', parent: 'Treasury', parentSourceAgency: 'Treasury',
    aliases: ['IRS', 'INTERNAL REVENUE SERVICE', 'THE INTERNAL REVENUE SERVICE'],
    anchor: { kind: 'bureau_exact', values: ['INTERNAL REVENUE SERVICE'] },
    coverage: 'represented', confidence: 'deterministic', auditedRows: 71 },
  // MEASURED 2026-12-12T18:53:34.447Z: bureau "BUREAU OF ENGRAVING AND PRINTING" (23 rows).
  { key: 'BEP', label: 'Bureau of Engraving and Printing', parent: 'Treasury', parentSourceAgency: 'Treasury',
    aliases: ['BEP', 'BUREAU OF ENGRAVING AND PRINTING', 'ENGRAVING AND PRINTING'],
    anchor: { kind: 'bureau_exact', values: ['BUREAU OF ENGRAVING AND PRINTING'] },
    coverage: 'represented', confidence: 'deterministic', auditedRows: 23 },
  // MEASURED 2026-12-12T18:53:34.447Z (held rows) and confirmed the same day against the live Treasury source: the
  // source's bureau Name is written verbatim as `bureau` (treasury-forecast.ts), and the live counts equal the held ones.
  { key: 'FISCAL_SERVICE', label: 'Bureau of the Fiscal Service', parent: 'Treasury', parentSourceAgency: 'Treasury',
    aliases: ['FISCAL SERVICE', 'BUREAU OF THE FISCAL SERVICE', 'BUREAU OF FISCAL SERVICE', 'BFS'],
    anchor: { kind: 'bureau_exact', values: ['BUREAU OF THE FISCAL SERVICE'] },
    coverage: 'represented', confidence: 'deterministic', auditedRows: 31 },
  { key: 'FINCEN', label: 'Financial Crimes Enforcement Network', parent: 'Treasury', parentSourceAgency: 'Treasury',
    aliases: ['FINCEN', 'FINANCIAL CRIMES ENFORCEMENT NETWORK', 'FINANCIAL CRIME ENFORCEMENT NETWORK'],
    anchor: { kind: 'bureau_exact', values: ['FINANCIAL CRIME ENFORCEMENT NETWORK'] },
    coverage: 'represented', confidence: 'deterministic', auditedRows: 53 },
  { key: 'TTB', label: 'Alcohol and Tobacco Tax and Trade Bureau', parent: 'Treasury', parentSourceAgency: 'Treasury',
    aliases: ['TTB', 'ALCOHOL AND TOBACCO TAX AND TRADE BUREAU', 'ALCOHOL AND TOBACCO TAX'],
    anchor: { kind: 'bureau_exact', values: ['ALCOHOL AND TOBACCO TAX AND TRADE BUREAU'] },
    coverage: 'represented', confidence: 'deterministic', auditedRows: 18 },

  // ── DOJ — source-native bureau name with a code suffix ("BOP-1540") ──────────────────
  // MEASURED 2026-12-12T18:53:34.447Z. DOJ bureau and contracting_office values are identical.
  // FBI/DEA/ATF sat above as coverage:'none' until this measurement found their bureau rows.
  { key: 'BOP', label: 'Federal Bureau of Prisons', parent: 'DOJ', parentSourceAgency: 'DOJ',
    aliases: ['BOP', 'BUREAU OF PRISONS', 'FEDERAL BUREAU OF PRISONS', 'FEDERAL PRISON SYSTEM', 'FEDERAL PRISON SYSTEM / BUREAU OF PRISONS'],
    anchor: { kind: 'bureau_exact', values: ['BOP-1540'] },
    coverage: 'represented', confidence: 'deterministic', auditedRows: 417 },
  { key: 'FBI', label: 'Federal Bureau of Investigation', parent: 'DOJ', parentSourceAgency: 'DOJ',
    aliases: ['FBI', 'FEDERAL BUREAU OF INVESTIGATION'],
    anchor: { kind: 'bureau_exact', values: ['FBI-1549'] },
    coverage: 'represented', confidence: 'deterministic', auditedRows: 164 },
  { key: 'DEA', label: 'Drug Enforcement Administration', parent: 'DOJ', parentSourceAgency: 'DOJ',
    aliases: ['DEA', 'DRUG ENFORCEMENT ADMINISTRATION', 'DRUG ENFORCEMENT'],
    anchor: { kind: 'bureau_exact', values: ['DEA-1524'] },
    coverage: 'represented', confidence: 'deterministic', auditedRows: 63 },
  { key: 'USMS', label: 'U.S. Marshals Service', parent: 'DOJ', parentSourceAgency: 'DOJ',
    aliases: ['USMS', 'US MARSHALS SERVICE', 'U S MARSHALS SERVICE', 'MARSHALS SERVICE', 'US MARSHALS', 'U S MARSHALS'],
    anchor: { kind: 'bureau_exact', values: ['USMS-1544'] },
    coverage: 'represented', confidence: 'deterministic', auditedRows: 53 },
  { key: 'ATF', label: 'Bureau of Alcohol, Tobacco, Firearms and Explosives', parent: 'DOJ', parentSourceAgency: 'DOJ',
    aliases: ['ATF', 'BATFE', 'ALCOHOL TOBACCO FIREARMS', 'BUREAU OF ALCOHOL TOBACCO FIREARMS AND EXPLOSIVES',
      'BUREAU OF ALCOHOL, TOBACCO, FIREARMS AND EXPLOSIVES ACQUISITION AND PROPERTY MANAGEMENT DIVISION'],
    anchor: { kind: 'bureau_exact', values: ['ATF-1560'] },
    coverage: 'represented', confidence: 'deterministic', auditedRows: 43 },
  { key: 'OBDS', label: 'DOJ Offices, Boards and Divisions', parent: 'DOJ', parentSourceAgency: 'DOJ',
    aliases: ['OBDS', 'OFFICES BOARDS AND DIVISIONS', 'OFFICES, BOARDS AND DIVISIONS'],
    anchor: { kind: 'bureau_exact', values: ['OBDs-1501'] },
    coverage: 'represented', confidence: 'deterministic', auditedRows: 29 },
  // MEASURED 2026-12-12T18:53:34.447Z (same read-only measurement as batch 2; listed then as bonus bureaus).
  { key: 'FPI', label: 'Federal Prison Industries (UNICOR)', parent: 'DOJ', parentSourceAgency: 'DOJ',
    aliases: ['FPI', 'UNICOR', 'FEDERAL PRISON INDUSTRIES', 'FEDERAL PRISON INDUSTRIES / UNICOR'],
    anchor: { kind: 'bureau_exact', values: ['FPI-1542'] },
    coverage: 'represented', confidence: 'deterministic', auditedRows: 57 },
  { key: 'OJP', label: 'Office of Justice Programs', parent: 'DOJ', parentSourceAgency: 'DOJ',
    aliases: ['OJP', 'OFFICE OF JUSTICE PROGRAMS'],
    anchor: { kind: 'bureau_exact', values: ['OJP-1550'] },
    coverage: 'represented', confidence: 'deterministic', auditedRows: 52 },

  // ── DOL — source-native bureau name ───────────────────────────────────────────────────
  // MEASURED 2026-12-12T18:53:34.447Z: two OASAM bureau spellings, 46 + 2 = 48 rows.
  { key: 'OASAM', label: 'DOL Office of the Assistant Secretary for Administration and Management', parent: 'DOL', parentSourceAgency: 'DOL',
    aliases: ['OASAM', 'OFFICE OF THE ASSISTANT SECRETARY FOR ADMINISTRATION AND MANAGEMENT', 'ASSISTANT SECRETARY FOR ADMINISTRATION AND MANAGEMENT'],
    anchor: { kind: 'bureau_exact', values: ['OASAM-Office of Chief Information Officer', 'OASAM-Office of the Assistant Secretary for Administration and Management'] },
    coverage: 'represented', confidence: 'deterministic', auditedRows: 48 },

  // ── DOT — source-native bureau name ───────────────────────────────────────────────────
  // MEASURED 2026-12-12T18:53:34.447Z. PARTIAL: 237 DOT rows carry the department-generic bureau
  // "Department of Transportation" with the real office only in contracting_office, so a bureau
  // anchor is a deterministic SUBSET (FHWA 204 of 282 by office; MARAD 36 of 72; FAA 287 of 359).
  // An office-text anchor extension is tracked in docs/DATA-GAP-CENSUS-2026-12-12.md.
  { key: 'FHWA', label: 'Federal Highway Administration', parent: 'DOT', parentSourceAgency: 'DOT',
    aliases: ['FHWA', 'FEDERAL HIGHWAY ADMINISTRATION', 'FEDERAL HIGHWAY'],
    anchor: { kind: 'bureau_exact', values: ['Federal Highway Administration (FHWA)'], offices: ['Federal Highway Administration (FHWA)'] },
    coverage: 'represented', confidence: 'deterministic', auditedRows: 204,
    note: 'Bureau OR contracting_office. Was PARTIAL (bureau-only): 282 rows carry FHWA in contracting_office, 78 under the department-generic bureau (2026-12-12). The floor stays the bureau-only audit until verify:forecast-agency re-audits.' },
  { key: 'MARAD', label: 'Maritime Administration', parent: 'DOT', parentSourceAgency: 'DOT',
    aliases: ['MARAD', 'MARITIME ADMINISTRATION'],
    anchor: { kind: 'bureau_exact', values: ['Maritime Administration (MARAD)', 'MARAD – New York - Kings Point', 'MARAD – Office of Acquisition', 'MARAD – South Atlantic Region'], offices: ['Maritime Administration (MARAD)', 'MARAD – New York - Kings Point', 'MARAD – Office of Acquisition', 'MARAD – South Atlantic Region'] },
    coverage: 'represented', confidence: 'deterministic', auditedRows: 36,
    note: 'Bureau OR contracting_office. Was PARTIAL (bureau-only): 72 rows carry MARAD in contracting_office (2026-12-12). The three regional values use an en dash (U+2013), as the source does.' },
  { key: 'FAA', label: 'Federal Aviation Administration', parent: 'DOT', parentSourceAgency: 'DOT',
    aliases: ['FAA', 'FEDERAL AVIATION ADMINISTRATION', 'FEDERAL AVIATION'],
    anchor: { kind: 'bureau_exact', values: ['FAA - Mike Monroney Aeronautical Center', 'FAA - Central Service Area', 'FAA - Western Service Area', 'FAA - FAA National Headquarters', 'FAA - William J. Hughes Technical Center', 'FAA - Eastern Service Area'], offices: ['FAA - Mike Monroney Aeronautical Center', 'FAA - Central Service Area', 'FAA - Western Service Area', 'FAA - FAA National Headquarters', 'FAA - William J. Hughes Technical Center', 'FAA - Eastern Service Area'] },
    coverage: 'represented', confidence: 'deterministic', auditedRows: 287,
    note: 'Bureau OR contracting_office (6 FAA service-area values). Was PARTIAL (bureau-only): 359 rows carry FAA in contracting_office (2026-12-12). Was coverage:none until 2026-12-12.' },
  // MEASURED 2026-12-13 through get_agency_forecasts on production (read-only), every fiscal year FY2019–FY2031 plus
  // undated, deduped by id: exact contracting_office strings. Counts are LOWER BOUNDS (the tool caps at 200 per call and
  // 6 calls were capped), so each floor can only be exceeded. `npm run verify:forecast-agency` re-proves them.
  { key: 'NHTSA', label: 'National Highway Traffic Safety Administration', parent: 'DOT', parentSourceAgency: 'DOT',
    aliases: ['NHTSA', 'NATIONAL HIGHWAY TRAFFIC SAFETY ADMINISTRATION'],
    anchor: { kind: 'bureau_exact', values: ['National Highway Traffic Safety Administration (NHTSA)'], offices: ['National Highway Traffic Safety Administration (NHTSA)'] },
    coverage: 'represented', confidence: 'deterministic', auditedRows: 27 },
  { key: 'FRA', label: 'Federal Railroad Administration', parent: 'DOT', parentSourceAgency: 'DOT',
    aliases: ['FRA', 'FEDERAL RAILROAD ADMINISTRATION'],
    anchor: { kind: 'bureau_exact', values: ['Federal Railroad Administration (FRA)'], offices: ['Federal Railroad Administration (FRA)'] },
    coverage: 'represented', confidence: 'deterministic', auditedRows: 17 },
  { key: 'FMCSA', label: 'Federal Motor Carrier Safety Administration', parent: 'DOT', parentSourceAgency: 'DOT',
    aliases: ['FMCSA', 'FEDERAL MOTOR CARRIER SAFETY ADMINISTRATION'],
    anchor: { kind: 'bureau_exact', values: ['Federal Motor Carrier Safety Administration (FMCSA)'], offices: ['Federal Motor Carrier Safety Administration (FMCSA)'] },
    coverage: 'represented', confidence: 'deterministic', auditedRows: 9 },
  { key: 'FTA', label: 'Federal Transit Administration', parent: 'DOT', parentSourceAgency: 'DOT',
    aliases: ['FEDERAL TRANSIT ADMINISTRATION'],
    anchor: { kind: 'bureau_exact', values: ['Federal Transit Administration (FTA)'], offices: ['Federal Transit Administration (FTA)'] },
    coverage: 'represented', confidence: 'deterministic', auditedRows: 6 },
  { key: 'DOT_OST', label: 'DOT Office of the Secretary', parent: 'DOT', parentSourceAgency: 'DOT',
    aliases: ['IMMEDIATE OFFICE OF THE SECRETARY OF TRANSPORTATION', 'OFFICE OF THE SECRETARY OF TRANSPORTATION', 'DOT OFFICE OF THE SECRETARY', 'DOT OST'],
    anchor: { kind: 'bureau_exact', values: ['Office of the Secretary (OST)', 'OS-Office of the Secretary', 'Office of the Secretary'], offices: ['Office of the Secretary (OST)', 'OS-Office of the Secretary', 'Office of the Secretary'] },
    coverage: 'represented', confidence: 'deterministic', auditedRows: 21 },
  { key: 'VOLPE', label: 'DOT Office of Research and Technology (Volpe Center)', parent: 'DOT', parentSourceAgency: 'DOT',
    aliases: ['VOLPE', 'VOLPE CENTER', 'VOLPE NATIONAL TRANSPORTATION SYSTEMS CENTER', 'OST-R', 'OST R'],
    anchor: { kind: 'bureau_exact', values: ['Office of Research and Technology (OST-R/Volpe)'], offices: ['Office of Research and Technology (OST-R/Volpe)'] },
    coverage: 'represented', confidence: 'deterministic', auditedRows: 8 },

  // ── DOI / USDA / GSA — source-native bureau name ──────────────────────────────────────
  { key: 'FWS', label: 'U.S. Fish and Wildlife Service', parent: 'DOI', parentSourceAgency: 'DOI',
    aliases: ['FWS', 'USFWS', 'FISH AND WILDLIFE SERVICE', 'US FISH AND WILDLIFE SERVICE', 'FISH AND WILDLIFE'],
    anchor: { kind: 'bureau_exact', values: ['Fish and Wildlife Service'], offices: ['Fish and Wildlife Service'] },
    coverage: 'represented', confidence: 'deterministic', auditedRows: 710 },
  { key: 'NPS', label: 'National Park Service', parent: 'DOI', parentSourceAgency: 'DOI',
    aliases: ['NPS', 'NATIONAL PARK SERVICE', 'PARK SERVICE'],
    anchor: { kind: 'bureau_exact', values: ['National Park Service'], offices: ['National Park Service'] },
    coverage: 'thin', confidence: 'deterministic', auditedRows: 14,
    note: 'THIN — only 14 forecast rows carry an NPS bureau. Real and correctly attributed, but NOT comprehensive NPS coverage. (A keyword pass once claimed 221 by matching the word "park", which is a location word, not an identity.)' },
  // MEASURED 2026-12-12T18:53:34.447Z. PARTIAL: 3,871 DOI rows carry the department-generic bureau
  // "Department of the Interior" with the real office only in contracting_office (BOR 2,209 by office,
  // BLM 448 by office); the bureau anchors below are deterministic subsets.
  { key: 'BOR', label: 'Bureau of Reclamation', parent: 'DOI', parentSourceAgency: 'DOI',
    aliases: ['BOR', 'BUREAU OF RECLAMATION', 'US BUREAU OF RECLAMATION', 'U S BUREAU OF RECLAMATION'],
    anchor: { kind: 'bureau_exact', values: ['U.S. Bureau of Reclamation', 'Bureau of Reclamation'], offices: ['U.S. Bureau of Reclamation', 'Bureau of Reclamation'] },
    coverage: 'represented', confidence: 'deterministic', auditedRows: 1103,
    note: 'Bureau OR contracting_office (two source spellings). Was PARTIAL (bureau-only, 903 + 200): 2,209 rows carry BOR in contracting_office (2026-12-12).' },
  { key: 'BLM', label: 'Bureau of Land Management', parent: 'DOI', parentSourceAgency: 'DOI',
    aliases: ['BLM', 'BUREAU OF LAND MANAGEMENT', 'LAND MANAGEMENT'],
    anchor: { kind: 'bureau_exact', values: ['Bureau of Land Management'], offices: ['Bureau of Land Management'] },
    coverage: 'represented', confidence: 'deterministic', auditedRows: 222,
    note: 'Bureau OR contracting_office. Was PARTIAL (bureau-only): 448 rows carry BLM in contracting_office (2026-12-12).' },
  // MEASURED 2026-12-13 through get_agency_forecasts on production (read-only), every fiscal year FY2019–FY2031 plus
  // undated, deduped by id: exact contracting_office strings. Counts are LOWER BOUNDS (the tool caps at 200 per call and
  // 6 calls were capped), so each floor can only be exceeded. `npm run verify:forecast-agency` re-proves them.
  { key: 'USGS', label: 'U.S. Geological Survey', parent: 'DOI', parentSourceAgency: 'DOI',
    aliases: ['USGS', 'U S GEOLOGICAL SURVEY', 'US GEOLOGICAL SURVEY', 'UNITED STATES GEOLOGICAL SURVEY', 'GEOLOGICAL SURVEY'],
    anchor: { kind: 'bureau_exact', values: ['USGS - U. S. Geological Survey'], offices: ['USGS - U. S. Geological Survey'] },
    coverage: 'represented', confidence: 'deterministic', auditedRows: 17 },
  { key: 'BIA', label: 'Bureau of Indian Affairs', parent: 'DOI', parentSourceAgency: 'DOI',
    aliases: ['BIA', 'BUREAU OF INDIAN AFFAIRS', 'BUREAU OF INDIAN AFFAIRS AND BUREAU OF INDIAN EDUCATION', 'INDIAN AFFAIRS'],
    anchor: { kind: 'bureau_exact', values: ['Bureau of Indian Affairs'], offices: ['Bureau of Indian Affairs'] },
    coverage: 'thin', confidence: 'deterministic', auditedRows: 5,
    note: 'THIN — 5 forecast rows seen carrying a BIA contracting office (a lower bound). Real and correctly attributed, but NOT comprehensive BIA coverage.' },
  { key: 'FOREST_SERVICE', label: 'U.S. Forest Service', parent: 'USDA', parentSourceAgency: 'USDA',
    aliases: ['USFS', 'FOREST SERVICE', 'US FOREST SERVICE', 'U S FOREST SERVICE'],
    anchor: { kind: 'bureau_exact', values: ['Forest Service'], offices: ['Forest Service'] },
    coverage: 'represented', confidence: 'deterministic', auditedRows: 639 },
  // MEASURED 2026-12-12T18:53:34.447Z. PARTIAL: 2,519 USDA rows carry the department-generic bureau
  // "Department of Agriculture" with the office only in contracting_office (AMS 2,806 by office).
  { key: 'AMS', label: 'Agricultural Marketing Service', parent: 'USDA', parentSourceAgency: 'USDA',
    aliases: ['AMS', 'AGRICULTURAL MARKETING SERVICE', 'AGRICULTURAL MARKETING'],
    anchor: { kind: 'bureau_exact', values: ['Agricultural Marketing Service'], offices: ['Agricultural Marketing Service'] },
    coverage: 'represented', confidence: 'deterministic', auditedRows: 1403,
    note: 'Bureau OR contracting_office. Was PARTIAL (bureau-only): 2,806 rows carry AMS in contracting_office (2026-12-12).' },
  // MEASURED 2026-12-13 through get_agency_forecasts on production (read-only), every fiscal year FY2019–FY2031 plus
  // undated, deduped by id: exact contracting_office strings. Counts are LOWER BOUNDS (the tool caps at 200 per call and
  // 6 calls were capped), so each floor can only be exceeded. `npm run verify:forecast-agency` re-proves them.
  { key: 'ARS', label: 'Agricultural Research Service', parent: 'USDA', parentSourceAgency: 'USDA',
    aliases: ['ARS', 'AGRICULTURAL RESEARCH SERVICE', 'USDA ARS'],
    anchor: { kind: 'bureau_exact', values: ['Agricultural Research Service'], offices: ['Agricultural Research Service'] },
    coverage: 'represented', confidence: 'deterministic', auditedRows: 32 },
  { key: 'APHIS', label: 'Animal and Plant Health Inspection Service', parent: 'USDA', parentSourceAgency: 'USDA',
    aliases: ['APHIS', 'ANIMAL AND PLANT HEALTH INSPECTION SERVICE', 'USDA APHIS'],
    anchor: { kind: 'bureau_exact', values: ['Animal and Plant Health Inspection Service'], offices: ['Animal and Plant Health Inspection Service'] },
    coverage: 'represented', confidence: 'deterministic', auditedRows: 14 },
  { key: 'FAS', label: 'GSA Federal Acquisition Service', parent: 'GSA', parentSourceAgency: 'GSA',
    aliases: ['FAS', 'FEDERAL ACQUISITION SERVICE', 'GSA FAS'],
    anchor: { kind: 'bureau_exact', values: ['FAS-Federal Acquisition Service'] },
    coverage: 'represented', confidence: 'deterministic', auditedRows: 182 },
  { key: 'PBS', label: 'GSA Public Buildings Service', parent: 'GSA', parentSourceAgency: 'GSA',
    aliases: ['PBS', 'PUBLIC BUILDINGS SERVICE', 'PUBLIC BUILDING SERVICE', 'GSA PBS'],
    anchor: { kind: 'bureau_exact', values: ['PBS-Public Building Service'] },
    coverage: 'represented', confidence: 'deterministic', auditedRows: 28 },

  // ── NAVY commands — DoDAAC code sets resolved via dodaac_directory (FPDS-derived) ──────
  // PARTIAL: directory has known FALSE-NEGATIVE gaps. Phase-5 independent check (2026-09-14):
  //   • MEASURED 2026-09-14: dodaac_directory HAS N44255 = "NAVFACSYSCOM NORTHWEST", but the
  //     forecast rows carry N442*2*5 (119 rows) — a transposed digit. Geography corroborates
  //     (66 of the 119 are in WA; NAVFAC NW is at Silverdale WA). That is a strong lead for a
  //     SOURCE-SIDE correction, NOT a mapping to encode here: matching across a presumed typo is
  //     inference, and this table only accepts trusted-authority evidence. N44225 stays EXCLUDED.
  //   • Forecast corpus: N44225 has 119 rows — but N44225 is ABSENT from dodaac_directory.
  // So N44225 ≠ verified Northwest under the directory authority. EXCLUDED. Ships at 2,278 —
  // not the 2,402 keyword estimate. Structured evidence wins; do not tune to the old number.
  { key: 'NAVFAC', label: 'Naval Facilities Engineering Systems Command', parent: 'NAVY', parentSourceAgency: 'NAVY',
    aliases: ['NAVFAC', 'NAVFACSYSCOM', 'NAVAL FACILITIES ENGINEERING SYSTEMS COMMAND', 'NAVAL FACILITIES ENGINEERING COMMAND', 'NAVAL FACILITIES'],
    anchor: { kind: 'office_code', codes: ['N33191','N40080','N40084','N40085','N40192','N62470','N62473','N62478','N62742','N69450'] },
    coverage: 'partial', confidence: 'high_confidence', auditedRows: 2278,
    note: 'PARTIAL — DoDAAC→command from dodaac_directory. N44225 (119 rows) excluded: directory maps Northwest to N44255 (0 forecast rows), not N44225.' },
  { key: 'NAVAIR', label: 'Naval Air Systems Command', parent: 'NAVY', parentSourceAgency: 'NAVY',
    aliases: ['NAVAIR', 'NAVAL AIR SYSTEMS COMMAND', 'NAVAL AIR SYSTEMS', 'NAWC', 'NAWCAD'],
    anchor: { kind: 'office_code', codes: ['N00019','N00421','N61340','N68335','N68520','N68936'] },
    coverage: 'partial', confidence: 'high_confidence', auditedRows: 1631,
    note: 'PARTIAL — same dodaac_directory coverage caveat as NAVFAC.' },
  { key: 'NAVSEA', label: 'Naval Sea Systems Command', parent: 'NAVY', parentSourceAgency: 'NAVY',
    aliases: ['NAVSEA', 'NAVAL SEA SYSTEMS COMMAND', 'NAVAL SEA SYSTEMS', 'NSWC', 'NUWC'],
    anchor: { kind: 'office_code', codes: ['N00024','N00164','N00167','N00174','N00178','N32253','N39040','N40027','N42158','N4523A','N55236','N61331','N64267','N64498','N66604'] },
    coverage: 'partial', confidence: 'high_confidence', auditedRows: 773,
    note: 'PARTIAL — same dodaac_directory coverage caveat as NAVFAC.' },

  // ⚠️ NAVSUP IS DELIBERATELY NOT SHIPPED. Its largest group is the FREE-TEXT contracting_office
  // "NAVSUP WSS" (949 rows) with no DoDAAC to anchor on. A free-text alias would be exactly the
  // substring matching this module exists to remove. Needs source-side office normalisation first.
];

/** Uppercase, punctuation-stripped, whitespace-collapsed — the lookup key shape. */
function normalize(term: string): string {
  return String(term || '')
    .toUpperCase()
    .replace(/[.,/&()]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

/** term → identity. Built once from the identity table's keys + aliases + labels. */
const IDENTITY_BY_TERM = new Map<string, ForecastAgencyIdentity>();
for (const id of FORECAST_AGENCY_IDENTITIES) {
  const terms = [id.key, id.label, ...(id.aliases || [])];
  for (const t of terms) {
    const k = normalize(t);
    if (k && !IDENTITY_BY_TERM.has(k)) IDENTITY_BY_TERM.set(k, id);
  }
}

/**
 * Canonical full name (from the shared alias corpus) → identity. Lets "PENTAGON" resolve via
 * agency-aliases.json ("Department of Defense") without duplicating 454 aliases here.
 */
/** term → CHILD identity. Children are matched BEFORE parents so "NAVFAC" cannot fall through
 *  to the Navy parent identity (that fall-through is what returned all 8,881 Navy rows). */
const CHILD_BY_TERM = new Map<string, ForecastChildIdentity>();
for (const c of FORECAST_CHILD_IDENTITIES) {
  for (const t of [c.key, c.label, ...c.aliases]) {
    const k = normalize(t);
    if (k && !CHILD_BY_TERM.has(k)) CHILD_BY_TERM.set(k, c);
  }
}

const IDENTITY_BY_CANONICAL_NAME = new Map<string, ForecastAgencyIdentity>();
for (const id of FORECAST_AGENCY_IDENTITIES) {
  IDENTITY_BY_CANONICAL_NAME.set(normalize(id.label), id);
}
// A couple of canonical names in the shared corpus differ from our labels; map them explicitly
// rather than loosening the matcher (a loose matcher is what this whole module exists to remove).
for (const [canonical, key] of [
  ['U S ARMY CORPS OF ENGINEERS CIVIL WORKS', 'USACE'],
  ['DEPARTMENT OF HEALTH AND HUMAN SERVICES', 'HHS'],
  ['NATIONAL AERONAUTICS AND SPACE ADMINISTRATION', 'NASA'],
  ['U S SPECIAL OPERATIONS COMMAND SOCOM', 'SOCOM'],
  ['U S SPECIAL OPERATIONS COMMAND', 'SOCOM'],
] as const) {
  const id = FORECAST_AGENCY_IDENTITIES.find((x) => x.key === key);
  if (id) IDENTITY_BY_CANONICAL_NAME.set(normalize(canonical), id);
}

const SHARED_ALIASES = (aliasData as { aliases?: Record<string, string> }).aliases || {};
const SHARED_ALIAS_BY_UPPER = new Map<string, string>();
for (const [k, v] of Object.entries(SHARED_ALIASES)) {
  const nk = normalize(k);
  if (nk && !SHARED_ALIAS_BY_UPPER.has(nk)) SHARED_ALIAS_BY_UPPER.set(nk, v);
}

export interface ForecastAgencyResolution {
  /** Exact `source_agency` codes to filter on. Empty → this needle matches no forecast rows. */
  codes: string[];
  /** Identities we recognised, in input order. */
  identities: ForecastAgencyIdentity[];
  /** CHILD identities recognised. Each contributes its own structured anchor, NEVER its parent. */
  children: ForecastChildIdentity[];
  /** Needles we could NOT resolve — callers fall back to a word-boundary text match for these. */
  unresolved: string[];
  /** True when the caller supplied no agency filter at all (do not filter). */
  empty: boolean;
}

/** Resolve ONE needle to a CHILD identity, or null. Exact term match only — never a substring. */
export function resolveForecastChildIdentity(term: string): ForecastChildIdentity | null {
  const k = normalize(term);
  return k ? (CHILD_BY_TERM.get(k) ?? null) : null;
}

/** Resolve ONE needle to an identity, or null. Never a substring match. */
export function resolveForecastAgencyIdentity(term: string): ForecastAgencyIdentity | null {
  const k = normalize(term);
  if (!k) return null;
  const direct = IDENTITY_BY_TERM.get(k);
  if (direct) return direct;
  // Reuse the shared 454-alias corpus: alias → canonical name → identity.
  const canonical = SHARED_ALIAS_BY_UPPER.get(k);
  if (canonical) {
    const viaCanonical = IDENTITY_BY_CANONICAL_NAME.get(normalize(canonical)) || IDENTITY_BY_TERM.get(normalize(canonical));
    if (viaCanonical) return viaCanonical;
  }
  return null;
}

/** Words that describe a KIND of organisation, never which one. A fragment of only these is noise. */
const GENERIC_FRAGMENT_WORDS = new Set(['DEPARTMENT', 'DEPARTMENTS', 'DEPT', 'OF', 'THE', 'AND', 'FOR', 'BUREAU', 'OFFICE', 'AGENCY', 'ADMINISTRATION', 'US', 'U', 'S']);
function isGenericFragment(term: string): boolean {
  const words = normalize(term).split(' ').filter(Boolean);
  return words.length > 0 && words.every((w) => GENERIC_FRAGMENT_WORDS.has(w));
}

/**
 * Resolve an agency filter value to exact `source_agency` codes.
 *
 * Accepts what every surface actually passes: a pipe-joined multi-select ("NAVY|HHS"), a single
 * free-text needle, a comma-joined list (MCP's documented shape), or a real array (saved_searches
 * .filters can store one — see the multiAgency docblock in opportunities/agency-match.ts).
 */
export function resolveForecastAgencies(input: unknown): ForecastAgencyResolution {
  const raw = Array.isArray(input)
    ? input.filter((x) => typeof x === 'string' || typeof x === 'number').map(String).join('|')
    : typeof input === 'string' || typeof input === 'number'
      ? String(input)
      : '';
  // WHOLE NAME FIRST, then comma fragments (#1666, 2026-09-23). The pipe separates buyers (the Maps
  // multi-select joins on pipe precisely because an agency name can contain a comma). A comma is
  // EITHER part of a SAM-style name ("STATE, DEPARTMENT OF" — normalize() makes it "STATE DEPARTMENT
  // OF", a registered alias) OR MCP's documented comma list ("NAVY,HHS"). So each pipe part is
  // resolved WHOLE; only when that fails is it split on commas.
  // ⚠️ A fragment made ONLY of generic words ("DEPARTMENT", "DEPARTMENT OF", "THE", "BUREAU OF") is
  // never an identity and never a text-fallback needle. Splitting first used to send "DEPARTMENT"
  // to `department.imatch.\mDEPARTMENT\M`, which matches every "Department of …" row: measured
  // 7,196 Interior/Agriculture/VA/Transportation/Labor/Navy forecasts for "STATE, DEPARTMENT"
  // (State holds 0), 7,195 for "COMMERCE, DEPARTMENT OF", 3,190 for "SENATE, THE".
  const parts = [...new Set(raw.split('|').map((s) => s.trim()).filter(Boolean))];
  if (!parts.length) return { codes: [], identities: [], children: [], unresolved: [], empty: true };

  const codes: string[] = [];
  const identities: ForecastAgencyIdentity[] = [];
  const children: ForecastChildIdentity[] = [];
  const unresolved: string[] = [];
  const resolveOne = (n: string): boolean => {
    // CHILD FIRST. "NAVFAC" must resolve to the NAVFAC command, not to the Navy parent — the
    // parent fall-through is precisely the 8,881-row false positive this closes.
    const child = resolveForecastChildIdentity(n);
    if (child) { if (!children.includes(child)) children.push(child); return true; }
    const id = resolveForecastAgencyIdentity(n);
    if (id) {
      if (!identities.includes(id)) identities.push(id);
      for (const c of id.codes) if (!codes.includes(c)) codes.push(c);
      return true;
    }
    // A bare code we have not given an identity to (future-proofing the closed vocabulary).
    const asCode = CODE_BY_UPPER.get(normalize(n));
    if (asCode) { if (!codes.includes(asCode)) codes.push(asCode); return true; }
    return false;
  };
  for (const part of parts) {
    if (resolveOne(part)) continue;
    const fragments = part.includes(',') ? part.split(',').map((s) => s.trim()).filter(Boolean) : [part];
    for (const f of fragments) {
      if (fragments.length > 1 && isGenericFragment(f)) continue;
      if (fragments.length > 1 && resolveOne(f)) continue;
      if (!unresolved.includes(f)) unresolved.push(f);
    }
  }
  return { codes, identities, children, unresolved, empty: false };
}

/** Regex-escape for a PostgREST `imatch` pattern, and strip `.or()` structural characters. */
function escapeForImatch(s: string): string {
  return s.replace(/[%,()]/g, ' ').trim().replace(/[.*+?^${}|[\]\\]/g, '\\$&');
}

/**
 * PostgREST `.or()` fragment for a resolved agency filter, or null for "apply no agency filter".
 *
 * Resolved identities become an EXACT `source_agency.in.(…)`. Unresolved long-tail needles fall
 * back to a WORD-BOUNDARY regex (`\m…\M`) over source_agency + department — never a bare
 * substring, which is what let "EPA" match "dEPArtment" and "SEC" match "Social SECurity".
 * Same `\m…\M` imatch form already used by mi-dashboard/search.ts for code-like terms.
 */
export function forecastAgencyOrExpr(res: ForecastAgencyResolution): string | null {
  if (res.empty) return null;
  const clauses: string[] = [];
  if (res.codes.length) clauses.push(`source_agency.in.(${res.codes.join(',')})`);
  // CHILD identities → an AND group scoped to the parent source_agency, so a child can never
  // return the parent corpus. PostgREST allows and()/or() nested inside or(), which keeps this a
  // SINGLE .or() string — every surface's call site stays unchanged.
  for (const c of res.children) clauses.push(childAnchorExpr(c));
  for (const n of res.unresolved) {
    const words = escapeForImatch(n).split(/\s+/).filter(Boolean);
    if (!words.length) continue;
    const pattern = `\\m${words.join('[^a-zA-Z0-9]+')}\\M`;
    clauses.push(`source_agency.imatch.${pattern}`, `department.imatch.${pattern}`);
  }
  // Asked for an agency, and nothing could match it → match NOTHING, never the unfiltered corpus.
  if (!clauses.length) return `source_agency.is.null`;
  return clauses.join(',');
}


/** Quote a value for a PostgREST `in.(…)` list — values can contain spaces and dashes. */
function quoteInValue(v: string): string {
  // A double quote would break out of the quoted list. These are curated constants, never user
  // input, so a stray quote means the table itself is wrong — fail loudly rather than emit it.
  if (v.includes('"')) throw new Error(`forecast child anchor value must not contain a quote: ${v}`);
  return `"${v}"`;
}

/**
 * The structured row selector for ONE child identity, as a PostgREST `and(…)` group.
 *
 * ALWAYS scoped to `source_agency.eq.<parent>` first, so a child is a strict SUBSET of its parent
 * and can never inherit the parent corpus. The anchor is an exact value/code set or a source-native
 * component path — never a substring, never title/description text.
 */
export function childAnchorExpr(c: ForecastChildIdentity): string {
  const scope = `source_agency.eq.${c.parentSourceAgency}`;
  const a = c.anchor;
  if (a.kind === 'office_code') {
    return `and(${scope},contracting_office.in.(${a.codes.join(',')}))`;
  }
  if (a.kind === 'bureau_exact') {
    const bureau = `bureau.in.(${a.values.map(quoteInValue).join(',')})`;
    if (!a.offices?.length) return `and(${scope},${bureau})`;
    return `and(${scope},or(${bureau},contracting_office.in.(${a.offices.map(quoteInValue).join(',')})))`;
  }
  // bureau_component — DHS APFS path: the component alone, or the component followed by "/…".
  // `like.X/*` is an ANCHORED prefix on a structured path separator, NOT a %substring% match.
  const parts = a.components.flatMap((comp) => [`bureau.eq.${comp}`, `bureau.like.${comp}/*`]);
  return `and(${scope},or(${parts.join(',')}))`;
}

/** Every child identity whose parent is the given identity key (for parent→child rollup docs). */
export function childrenOfForecastParent(parentKey: string): ForecastChildIdentity[] {
  return FORECAST_CHILD_IDENTITIES.filter((c) => c.parent === parentKey);
}
