/**
 * MRR Phase 1 — §15 Market Intelligence / Industry Analysis.
 *
 * Reuses §5 coverage (market $ + NAICS shares) and §12 Rule-of-Two / socio
 * counts. Pricing is GSA CALC evidence ONLY — never the Independent Government
 * Estimate. The KO owns the IGE in Phase 2; this section must never present a
 * Mindy rate as that estimate.
 *
 * Spec: INTERFACE-CONTRACTS.md §15; mrw-phase1-dev-spec.md §15.
 */
import { readableTitle } from './readable-title';
import type { EvidenceRef, GroundedField, Requirement } from './types';
import { callTool, metaDegraded, metaGrounded, type ToolCall } from './mindy-client';
import { degraded, unknown, unknownFromError, value } from './grounding';
import { marketScopeFromRequirement, retrievalManifest, type RetrievalManifest } from './market-scope';
import { queryCodedMarket, type CodedMarketLookup, type CodedMarketResult } from './coded-market';
import { codedMarketOverstatement, naicsCodesForMarket } from './naics-2022-crosswalk';
import { evidence as makeEvidence, trueZero } from './grounding';

const SUPPORTING_NOT_IGE = 'supporting data, not the Government estimate';

export interface Section15 {
  /**
   * MRR-05: the CODED market (NAICS + PSC, office- or agency-scoped, last three complete fiscal years), the primary
   * measured-market figure. Concentration and diversity derive from it.
   */
  codedMarket: GroundedField<number>;
  codedMarketBasis: string;
  /** The earlier exact-phrase figure: a lower bound on spending for this exact phrase, not limited to the coded market's codes. It may be zero. */
  totalMarket: GroundedField<number>;
  marketBasis: string;
  /** NAICS composition of the exact-phrase subset (was mislabelled "supplier concentration"; MRR audit M7). */
  phraseComposition: GroundedField<string>;
  supplierConcentration: GroundedField<string>;
  marketDiversity: GroundedField<string>;
  sbFootprint: GroundedField<string>;
  socioeconomicFootprint: GroundedField<string>;
  pricingEvidence: GroundedField<string>;
  /** Compile-time constant — pricing is NEVER the IGE. */
  pricingIsIge: false;
  calls: ToolCall[];
  limitations: string[];
  retrievalManifests: RetrievalManifest[];
}

type CoverageShare = { code: string; pct: number; name?: string };

type Section5Slice = {
  marketTotal: GroundedField<number>;
  cumulativeCoveragePct: GroundedField<number>;
  coverageSet: GroundedField<CoverageShare[] | unknown>;
  marketBasis: string;
};

type Section12Slice = {
  /** §12's set-aside assessment (MRR-01). §15 reuses it instead of restating a determination. */
  assessment?: GroundedField<string>;
  capableFamilyCount: GroundedField<number>;
  determination: GroundedField<'met' | 'not_met' | 'undetermined'>;
  recommendation: GroundedField<string>;
  socioCounts: Array<{ designation: string; familyCount: GroundedField<number> }>;
};

type PricingOpts = {
  pricingResult?: unknown;
  pricingOk?: boolean;
  pricingError?: string;
  /** The coded-market aggregate (tests inject one; production queries the award record). */
  codedMarketLookup?: CodedMarketLookup;
};

/** Last complete fiscal year (FY N ends Sep 30; contract data is complete about Jan 1 of N+1). */
function lastCompleteFy(now: Date = new Date()): number {
  return now.getUTCFullYear() - 1;
}

const pct = (part: number, whole: number) => `${((part / whole) * 100).toFixed(1)}%`;

/** Pure: §15's coded-market fields from the aggregate. Failure → Unknown; an empty grounded result → measured zero. */
export function codedMarketFields(r: CodedMarketResult | null, basis: string, ev: EvidenceRef): {
  codedMarket: GroundedField<number>;
  supplierConcentration: GroundedField<string>;
  marketDiversity: GroundedField<string>;
} {
  if (!r) {
    const reason = 'not measured: no NAICS code was provided';
    return { codedMarket: unknown(reason, [ev]), supplierConcentration: unknown(`supplier concentration ${reason}`, [ev]), marketDiversity: unknown(`market diversity ${reason}`, [ev]) };
  }
  if (r.agencyUnresolved) {
    const name = r.query.agency || 'the named agency';
    const reason = `the agency name "${name}" did not match an awarding agency or sub-agency in the award record, so the coded market is unresolved`;
    return { codedMarket: unknown(`${reason}.`, [ev]), supplierConcentration: unknown(`Supplier concentration not established: ${reason}.`, [ev]), marketDiversity: unknown(`Market diversity not established: ${reason}.`, [ev]) };
  }
  if (!r.ok || r.obligated === null || r.recipients === null) {
    const reason = 'the coded-market query of the award record did not complete';
    return { codedMarket: unknown(`Coded market not measured: ${reason}.`, [ev]), supplierConcentration: unknown(`Supplier concentration not established: ${reason}.`, [ev]), marketDiversity: unknown(`Market diversity not established: ${reason}.`, [ev]) };
  }
  if (r.recipients === 0) {
    return {
      codedMarket: trueZero(`no obligations recorded for ${basis}`, ev),
      supplierConcentration: unknown(`Supplier concentration not applicable: no obligations were recorded for ${basis}.`, [ev]),
      marketDiversity: value(`0 recipients received obligations for ${basis}.`, ev),
    };
  }
  const total = r.obligated;
  const top = r.top;
  const top1 = top[0];
  const top4 = top.reduce((s, t) => s + t.obligated, 0);
  const concentration = total > 0 && top1
    ? value(
        `The largest recipient, ${top1.name}, received ${pct(top1.obligated, total)} of coded-market obligations` +
          (top.length > 1 ? `; the ${top.length} largest received ${pct(top4, total)}` : '') +
          ' (coded market above).',
        ev,
      )
    : unknown<string>('Supplier concentration not established: the coded market has no positive obligations to share out.', [ev]);
  return {
    codedMarket: value(total, ev),
    supplierConcentration: concentration,
    marketDiversity: value(
      `${r.recipients.toLocaleString('en-US')} recipient${r.recipients === 1 ? '' : 's'} received obligations across ${r.awardCount === null ? 'an unreported number of awards' : `${r.awardCount.toLocaleString('en-US')} award${r.awardCount === 1 ? '' : 's'}`} (coded market above).`,
      ev,
    ),
  };
}

/** Display a coverage share pct whether stored as 0–1 or already 0–100. */
function formatSharePct(pct: number): string {
  const display = pct >= 0 && pct <= 1 ? pct * 100 : pct;
  return `${display.toFixed(1)}%`;
}

function money(n: number): string {
  return `$${n.toLocaleString('en-US', { maximumFractionDigits: 0 })}`;
}

function fmtRate(n: number | null | undefined): string {
  if (n === null || n === undefined || Number.isNaN(n)) return '—';
  return `$${n.toFixed(2)}/hr`;
}

function asCoverageShares(raw: unknown): CoverageShare[] | null {
  if (!Array.isArray(raw)) return null;
  const out: CoverageShare[] = [];
  for (const row of raw) {
    if (!row || typeof row !== 'object') continue;
    const r = row as Record<string, unknown>;
    if (typeof r.code !== 'string' || typeof r.pct !== 'number') continue;
    out.push({
      code: r.code,
      pct: r.pct,
      ...(typeof r.name === 'string' ? { name: r.name } : {}),
    });
  }
  return out;
}

/**
 * Resolve pricing: prefer an injected opts result (orchestrator / hermetic tests),
 * otherwise call get_pricing_intel when a primary NAICS is present.
 */
async function resolvePricingCall(
  primaryNaics: string | undefined,
  opts?: PricingOpts,
): Promise<ToolCall | null> {
  if (!primaryNaics) return null;

  const args = { naics: primaryNaics };
  const injected =
    opts &&
    (opts.pricingResult !== undefined ||
      opts.pricingError !== undefined ||
      opts.pricingOk !== undefined);

  if (injected) {
    const evidence = {
      source: 'Mindy MCP get_pricing_intel',
      retrievedAt: new Date().toISOString(),
      query: { ...args },
    };
    if (opts!.pricingOk === false || opts!.pricingError) {
      return {
        tool: 'get_pricing_intel',
        args,
        evidence,
        error: opts!.pricingError ?? 'pricing call failed',
        ok: false,
      };
    }
    return {
      tool: 'get_pricing_intel',
      args,
      evidence,
      result: (opts!.pricingResult ?? {}) as Record<string, unknown>,
      ok: true,
    };
  }

  return callTool('get_pricing_intel', args);
}

function buildPricingEvidence(
  call: ToolCall | null,
  primaryNaics: string | undefined,
): GroundedField<string> {
  if (!primaryNaics) {
    return unknown(
      'not researched — no NAICS code was provided. Pricing here is supporting evidence only; the contracting officer owns the Independent Government Estimate.',
    );
  }
  if (!call) {
    return unknown('pricing call was not attempted');
  }
  if (!call.ok) {
    return unknownFromError(new Error(call.error ?? 'call failed'), call.evidence);
  }

  const grounded = metaGrounded(call.result);
  const isDegraded = metaDegraded(call.result) === true;

  if (isDegraded) {
    return degraded(
      'GSA CALC labor-rate data was unavailable when this report ran. Pricing here is supporting evidence only; the contracting officer owns the Independent Government Estimate.',
      [call.evidence],
    );
  }

  if (grounded === false) {
    return unknown(
      `GSA CALC returned no labor rates for NAICS ${primaryNaics}, so no rates are shown. Mindy does not estimate rates; the contracting officer owns the Independent Government Estimate.`,
      [call.evidence],
    );
  }

  if (grounded !== true) {
    return unknown(
      'get_pricing_intel did not report grounded:true — pricing evidence not established',
      [call.evidence],
    );
  }

  const pricing = (call.result as { pricing?: Record<string, unknown> | null } | undefined)?.pricing;
  if (!pricing || typeof pricing !== 'object') {
    return unknown(
      'get_pricing_intel was grounded but returned no pricing payload — rates not established',
      [call.evidence],
    );
  }

  const ptw = pricing.priceToWinGuidance as
    | { aggressiveRate?: number; competitiveRate?: number; premiumRate?: number }
    | undefined;
  const cats = Array.isArray(pricing.laborCategories) ? pricing.laborCategories : [];
  const records =
    typeof pricing.totalRecordsAnalyzed === 'number' ? pricing.totalRecordsAnalyzed : undefined;
  const top = cats[0] as { category?: string; median?: number; percentile25?: number; percentile75?: number } | undefined;

  const parts: string[] = [
    `GSA CALC labor-rate ${SUPPORTING_NOT_IGE} for NAICS ${primaryNaics}`,
  ];
  if (ptw) {
    parts.push(
      `price-to-win targets: aggressive ${fmtRate(ptw.aggressiveRate)} / competitive ${fmtRate(ptw.competitiveRate)} / premium ${fmtRate(ptw.premiumRate)}`,
    );
  }
  if (top?.category) {
    parts.push(
      `top category "${top.category}" median ${fmtRate(top.median)}` +
        (typeof top.percentile25 === 'number' && typeof top.percentile75 === 'number'
          ? ` (p25 ${fmtRate(top.percentile25)} – p75 ${fmtRate(top.percentile75)})`
          : ''),
    );
  }
  parts.push(
    `based on ${cats.length} labor categor${cats.length === 1 ? 'y' : 'ies'}` +
      (records !== undefined ? ` across ${records.toLocaleString('en-US')} awarded records` : ''),
  );
  parts.push(
    'These are Schedule labor-rate inputs for market research only; the Independent Government Estimate is Phase 2 and KO-owned',
  );

  return value(parts.join('. ') + '.', call.evidence);
}

/** Exported for tests only. */
export const buildSbFootprintForTest = (s12: Section12Slice): GroundedField<string> => buildSbFootprint(s12);

function buildSbFootprint(s12: Section12Slice): GroundedField<string> {
  const count = s12.capableFamilyCount;
  const det = s12.determination;
  const rec = s12.recommendation;

  // Prefer grounded pieces; never invent a determination or count.
  if (count.state === 'unknown' && det.state === 'unknown') {
    return unknown(
      '§12 capable-family count and Rule-of-Two determination were not established',
      [...(count.attemptedEvidence ?? []), ...(det.attemptedEvidence ?? [])],
    );
  }
  if (count.state === 'unknown') {
    return unknown(
      // §12's own reason, never a generic guess (an empty pool is not a "truncated sample").
      `Insufficient evidence for a market-wide small-business footprint: the section 12 count of capable small businesses is not established (${count.reason}). This is not a measured zero.`,
      [
        ...(count.attemptedEvidence ?? []),
        ...(det.state === 'value' ? [det.evidence] : []),
        ...(det.state === 'unknown' ? det.attemptedEvidence ?? [] : []),
      ],
    );
  }
  if (count.state === 'degraded' || det.state === 'degraded') {
    const reasons = [
      count.state === 'degraded' ? count.reason : null,
      det.state === 'degraded' ? det.reason : null,
    ].filter(Boolean);
    return degraded(
      `§12 small-business footprint degraded — ${reasons.join('; ')}`,
      [
        ...(count.state === 'degraded' ? count.evidence : []),
        ...(det.state === 'degraded' ? det.evidence : []),
        ...(count.state === 'value' || count.state === 'true_zero' ? [count.evidence] : []),
        ...(det.state === 'value' ? [det.evidence] : []),
      ],
    );
  }

  const detTxt = det.state === 'value' ? det.value : null;

  // MRR-01 (Reviewer B, #2870): reuse §12's set-aside ASSESSMENT verbatim, so §15 never says "did not determine" while
  // §12 says "supports considering".
  if (s12.assessment?.state === 'value' && (count.state === 'value' || count.state === 'true_zero')) {
    const n = count.state === 'value' ? count.value : 0;
    return value(
      `${s12.assessment.value} ${n} capable small-business parent compan${n === 1 ? 'y' : 'ies'} counted among the firms §11/§12 evaluated (not a market-wide supplier census).`,
      s12.assessment.evidence,
    );
  }

  // Undetermined RoT must not be narrated as a market-wide "0 capable" footprint.
  if (detTxt === 'undetermined') {
    return unknown(
      'not stated — §12 did not determine the Rule of Two, so a market-wide small-business footprint is not reported',
      [
        ...(count.state === 'value' || count.state === 'true_zero' ? [count.evidence] : []),
        ...(det.state === 'value' ? [det.evidence] : []),
      ],
    );
  }

  const countTxt =
    count.state === 'value'
      ? `${count.value}`
      : count.state === 'true_zero'
        ? '0'
        : null;

  if (countTxt === null || detTxt === null) {
    return unknown(
      '§12 small-business footprint incomplete — capable-family count or determination missing',
      [
        ...(det.state === 'unknown' ? det.attemptedEvidence ?? [] : []),
        ...(count.state === 'value' || count.state === 'true_zero' ? [count.evidence] : []),
        ...(det.state === 'value' ? [det.evidence] : []),
      ],
    );
  }

  // MRR-01: §15 reuses §12's set-aside ASSESSMENT wording, never a "Rule of Two met / not met" determination.
  const detLabel =
    detTxt === 'met' ? 'set-aside supported'
      : detTxt === 'not_met' ? 'set-aside not supported'
        : 'set-aside not established on this evidence';
  const recTail =
    rec.state === 'value' && rec.value.trim()
      ? ` Recommendation (from §12): ${rec.value}`
      : '';

  const text =
    `Small-business footprint (reused from §12): small-business ${detLabel}; ` +
    `${countTxt} capable small-business corporate famil${countTxt === '1' ? 'y' : 'ies'} counted ` +
    `(parent-deduplicated among the evaluated §11/§12 sample — not a market-wide supplier census).` +
    recTail;

  // Evidence from the determination (or count) — both are §12-sourced.
  const e =
    det.state === 'value'
      ? det.evidence
      : count.state === 'value' || count.state === 'true_zero'
        ? count.evidence
        : null;
  if (!e) {
    return unknown('§12 small-business footprint missing provenance');
  }
  return value(text, e);
}

function buildSocioFootprint(s12: Section12Slice): GroundedField<string> {
  const rows = s12.socioCounts ?? [];
  if (rows.length === 0) {
    return unknown('§12 reported no socioeconomic designation counts');
  }

  const parts: string[] = [];
  const evidenceRefs: EvidenceRef[] = [];
  let anyUnknown = false;
  let anyDegraded = false;
  let anyValue = false;

  for (const row of rows) {
    const fc = row.familyCount;
    if (fc.state === 'value' || fc.state === 'true_zero') {
      anyValue = true;
      parts.push(`${row.designation}: ${fc.value} famil${fc.value === 1 ? 'y' : 'ies'}`);
      evidenceRefs.push(fc.evidence);
    } else if (fc.state === 'degraded') {
      anyDegraded = true;
      parts.push(`${row.designation}: degraded (${fc.reason})`);
      evidenceRefs.push(...fc.evidence);
    } else {
      anyUnknown = true;
      parts.push(`${row.designation}: unknown`);
      if (fc.attemptedEvidence) evidenceRefs.push(...fc.attemptedEvidence);
    }
  }

  if (!anyValue && anyDegraded) {
    return degraded(
      `socioeconomic footprint degraded — ${parts.join('; ')}`,
      evidenceRefs,
    );
  }
  if (!anyValue) {
    return unknown(
      `socioeconomic footprint not established — ${parts.join('; ')}`,
      evidenceRefs,
    );
  }

  const text =
    `Designations listed in SAM (SBA certification not confirmed here): ${parts.join('; ')} (parent companies counted in §12).` +
    (anyUnknown || anyDegraded
      ? ' Some designation counts were not fully established (see per-designation notes).'
      : '');

  return value(text, evidenceRefs[0]);
}

function buildConcentrationAndDiversity(
  coverageSet: GroundedField<CoverageShare[] | unknown>,
): {
  supplierConcentration: GroundedField<string>;
  marketDiversity: GroundedField<string>;
} {
  if (coverageSet.state === 'unknown') {
    const r = coverageSet.reason;
    return {
      supplierConcentration: unknown(`supplier concentration not established — ${r}`, coverageSet.attemptedEvidence),
      marketDiversity: unknown(`market diversity not established — ${r}`, coverageSet.attemptedEvidence),
    };
  }
  if (coverageSet.state === 'degraded') {
    const r = coverageSet.reason;
    return {
      supplierConcentration: degraded(`supplier concentration degraded — ${r}`, coverageSet.evidence),
      marketDiversity: degraded(`market diversity degraded — ${r}`, coverageSet.evidence),
    };
  }
  // true_zero is not expected for an array field; treat like empty.
  if (coverageSet.state === 'true_zero') {
    return {
      supplierConcentration: unknown('coverage set empty — no NAICS shares to measure concentration', [coverageSet.evidence]),
      marketDiversity: value('Coverage set contains 0 NAICS codes (diversity proxy).', coverageSet.evidence),
    };
  }

  const shares = asCoverageShares(coverageSet.value);
  if (!shares || shares.length === 0) {
    return {
      supplierConcentration: unknown('coverage set empty — no NAICS shares to measure concentration', [coverageSet.evidence]),
      marketDiversity: unknown('coverage set empty — NAICS diversity not established', [coverageSet.evidence]),
    };
  }

  // Top share by pct (largest NAICS share in the measured coverage set).
  const top = [...shares].sort((a, b) => b.pct - a.pct)[0];
  const namePart = top.name ? ` (${top.name})` : '';
  const concentration = value(
    `Largest NAICS share ${formatSharePct(top.pct)} — ${top.code}${readableTitle(namePart)} of the measured keyword-coverage market`,
    coverageSet.evidence,
  );
  const diversity = value(
    `${shares.length} NAICS code${shares.length === 1 ? '' : 's'} in the §5 coverage set`,
    coverageSet.evidence,
  );
  return { supplierConcentration: concentration, marketDiversity: diversity };
}

function buildLimitations(
  req: Requirement,
  s5: Section5Slice,
  s12: Section12Slice,
  pricingEvidence: GroundedField<string>,
  concentration: GroundedField<string>,
  diversity: GroundedField<string>,
  coded: GroundedField<number>,
  codedBasis: string,
): string[] {
  const measured: string[] = [];
  const estimates: string[] = [];
  const unknowns: string[] = [];

  // MRR-05: the coded market is primary. The exact-phrase amount is the earlier exact-phrase figure.
  if (coded.state === 'value') {
    measured.push(`coded market ${money(coded.value)} (${codedBasis})`);
  } else if (coded.state === 'true_zero') {
    measured.push(`coded market recorded as 0 (${coded.label})`);
  } else {
    unknowns.push(`coded market not measured — ${coded.reason}`);
  }

  // Exact-phrase market $
  if (s5.marketTotal.state === 'value') {
    measured.push(`exact-phrase measure ${money(s5.marketTotal.value)} reused from §5 keyword coverage (${req.keyword})`);
  } else if (s5.marketTotal.state === 'true_zero') {
    measured.push(`exact-phrase measure recorded as 0 from §5 (${s5.marketTotal.label})`);
  } else if (s5.marketTotal.state === 'degraded') {
    unknowns.push(`exact-phrase measure degraded from §5 — ${s5.marketTotal.reason}`);
  } else {
    unknowns.push(`exact-phrase measure unknown from §5 — ${s5.marketTotal.reason}`);
  }

  if (concentration.state === 'value') {
    measured.push(`supplier concentration from the coded market's recipient obligations`);
  } else {
    unknowns.push(`supplier concentration not established (${concentration.state})`);
  }

  if (diversity.state === 'value') {
    measured.push(`market diversity as the coded market's distinct recipients (a count, not a formal concentration index)`);
  } else {
    unknowns.push(`market diversity not established (${diversity.state})`);
  }

  if (s12.capableFamilyCount.state === 'value' || s12.capableFamilyCount.state === 'true_zero') {
    measured.push(`§12 capable small-business family count reused`);
  } else {
    unknowns.push(`§12 capable-family count not established`);
  }

  if (pricingEvidence.state === 'value') {
    estimates.push(
      `GSA CALC labor rates are Schedule ${SUPPORTING_NOT_IGE}; they are not the Independent Government Estimate (Phase 2 / KO-owned)`,
    );
  } else if (pricingEvidence.state === 'degraded') {
    unknowns.push(`pricing evidence degraded — ${pricingEvidence.reason}`);
  } else if (pricingEvidence.state === 'unknown') {
    unknowns.push(`pricing evidence unknown — ${pricingEvidence.reason}`);
  } else {
    unknowns.push(`pricing evidence not established (${pricingEvidence.state})`);
  }

  estimates.push(
    '§15 does not auto-fill commerciality (§15b) — that determination remains Phase 2 / KO-owned',
  );
  estimates.push(
    'the exact-phrase measure reuses §5 keyword coverage (a single fiscal year, exact phrase) and is the earlier exact-phrase figure: a lower bound on spending for work described by this exact phrase, not limited to the codes above; it may be zero',
  );
  estimates.push(
    'the award record carries no business-size or set-aside field, so the small-business and socioeconomic lines come from §12\'s evaluated firms, not from the coded market',
  );

  const lines = [
    `Measured facts: ${measured.length ? measured.join('; ') : 'none established in this build'}.`,
    `Estimates / proxies: ${estimates.join('; ')}.`,
    `Unknowns: ${unknowns.length ? unknowns.join('; ') : 'none recorded'}.`,
  ];
  // One IN-list covers every year, so a 2022 successor also contains the other 2017 codes that merged into it.
  const overstatement = codedMarketOverstatement(req.naics ?? '');
  if (overstatement) lines.push(overstatement);
  return lines;
}

export async function buildSection15(
  req: Requirement,
  primaryNaics: string | undefined,
  s5: Section5Slice,
  s12: Section12Slice,
  opts?: PricingOpts,
): Promise<Section15> {
  const calls: ToolCall[] = [];

  // 1. Reuse §5 market $ + basis — do not re-fetch coverage.
  const totalMarket = s5.marketTotal;
  const marketBasis = s5.marketBasis;

  // MRR-05: the CODED market is the primary measure; concentration and diversity derive from it. The exact-phrase
  // coverage above is the earlier exact-phrase figure, and its NAICS shares are reported as composition.
  const naics = primaryNaics ?? req.naics;
  const scope0 = marketScopeFromRequirement(naics ? { ...req, naics } : req);
  const fyTo = lastCompleteFy();
  const fyFrom = fyTo - 2;
  const officeCode = scope0.contractingOfficeCode || undefined;
  const codedScope = officeCode ? `contracting office ${officeCode}` : req.agency ? req.agency : 'all agencies';
  const marketCodes = naics ? naicsCodesForMarket(naics) : [];
  const codedNaicsLabel = marketCodes.length > 1
    ? `NAICS ${marketCodes.join(' and ')} (NAICS 2022 concordance)`
    : `NAICS ${naics}`;
  const codedMarketBasis = naics
    ? `${codedNaicsLabel}${req.psc ? ` + PSC ${req.psc}` : ''}, ${codedScope}, FY${fyFrom}–FY${fyTo} obligations in the award record (USASpending)`
    : 'not measured: no NAICS code was provided';
  let codedResult: CodedMarketResult | null = null;
  if (naics) {
    const lookup = opts?.codedMarketLookup ?? queryCodedMarket;
    codedResult = await lookup({ naics, psc: req.psc, officeCode, agency: officeCode ? undefined : req.agency, fyFrom, fyTo });
    calls.push({
      tool: 'bq.awards.coded_market',
      args: { ...codedResult.query },
      evidence: makeEvidence('bq.usaspending.awards coded market', { ...codedResult.query }),
      ok: codedResult.ok,
      ...(codedResult.ok ? { result: { obligated: codedResult.obligated, recipients: codedResult.recipients, awardCount: codedResult.awardCount } } : {}),
      ...(codedResult.error ? { error: codedResult.error } : {}),
    });
  }
  const codedEv = makeEvidence('bq.usaspending.awards coded market', codedResult ? { ...codedResult.query } : { naics: null });
  const { codedMarket, supplierConcentration, marketDiversity } = codedMarketFields(codedResult, codedMarketBasis, codedEv);
  const { supplierConcentration: phraseComposition } = buildConcentrationAndDiversity(s5.coverageSet);

  // 4–5. SB + socio footprint from §12.
  const sbFootprint = buildSbFootprint(s12);
  const socioeconomicFootprint = buildSocioFootprint(s12);

  // 6–8. Pricing evidence (never IGE).
  const pricingCall = await resolvePricingCall(primaryNaics, opts);
  if (pricingCall) calls.push(pricingCall);
  const pricingEvidence = buildPricingEvidence(pricingCall, primaryNaics);

  const limitations = buildLimitations(
    req,
    s5,
    s12,
    pricingEvidence,
    supplierConcentration,
    marketDiversity,
    codedMarket,
    codedMarketBasis,
  );

  const scope = marketScopeFromRequirement(primaryNaics ? { ...req, naics: primaryNaics } : req);
  const asOf = pricingCall?.evidence.retrievedAt ?? new Date().toISOString();
  const retrievalManifests: RetrievalManifest[] = [
    retrievalManifest({
      section: '15',
      tool: 'get_keyword_coverage',
      requested: scope,
      consumed: { phrase: req.keyword },
      unsupported: {
        ...(scope.department ? { department: '§15 market $ reuses phrase coverage, not department history' } : {}),
        ...(scope.contractingOffice || scope.contractingOfficeCode
          ? { contracting_office: '§15 market $ is not office-scoped' }
          : {}),
        ...(scope.installation ? { installation: '§15 market $ is not installation-scoped' } : {}),
      },
      resultCount: totalMarket.state === 'value' ? 1 : totalMarket.state === 'true_zero' ? 0 : null,
      grounded: totalMarket.state === 'value' || totalMarket.state === 'true_zero',
      source: 'MRR §5 keyword coverage (reused)',
      asOf,
      evidenceClass: 'contextual',
    }),
    retrievalManifest({
      section: '15',
      tool: 'get_pricing_intel',
      requested: scope,
      consumed: primaryNaics ? { naics: primaryNaics } : {},
      unsupported: {
        ...(scope.contractingOffice || scope.contractingOfficeCode
          ? { contracting_office: 'GSA CALC rates are NAICS-scoped, not office-scoped' }
          : {}),
      },
      resultCount: pricingEvidence.state === 'value' ? 1 : null,
      grounded: pricingEvidence.state === 'value',
      source: pricingCall?.evidence.source ?? 'get_pricing_intel (not called)',
      asOf,
      evidenceClass: 'contextual',
    }),
  ];

  return {
    codedMarket,
    codedMarketBasis,
    totalMarket,
    marketBasis,
    phraseComposition,
    supplierConcentration,
    marketDiversity,
    sbFootprint,
    socioeconomicFootprint,
    pricingEvidence,
    pricingIsIge: false,
    calls,
    limitations,
    retrievalManifests,
  };
}
