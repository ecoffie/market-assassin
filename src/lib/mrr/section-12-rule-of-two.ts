/**
 * MRR Block 6 — §12 Small Business Opportunities / Rule of Two.
 *
 * Counts DISTINCT parent-deduplicated capable small-business families from §11
 * (never raw UEIs). Reconciles with assess_market_depth: a tool "met" that
 * collapses under family dedup is inflation, not support. Failures and truncated
 * samples stay undetermined / unknown — never a fabricated "no small businesses."
 *
 * Spec: INTERFACE-CONTRACTS.md §12; mrw-phase1-dev-spec.md §12.
 */
import type {
  CorporateFamilyResolution,
  EvidenceRef,
  GroundedField,
  Requirement,
  RuleOfTwoDetermination,
  SocioCount,
  SocioDesignation,
  SupplierRow,
} from './types';
import type { Section11 } from './section-11-suppliers';
import { socioPrograms } from './section-11-suppliers';
import { callTool, metaDegraded, type ToolCall } from './mindy-client';
import { degraded, evidence, trueZero, unknown, value } from './grounding';
import { countEligibleFamilies } from './corporate-family';
import {
  marketCapacityLabel,
  marketScopeFromRequirement,
  retrievalManifest,
  type RetrievalManifest,
  type ScopeDimension,
} from './market-scope';

/**
 * Customer report text never carries tool names, raw error strings or internal status words. The technical
 * detail of a failed or degraded market-depth check is logged server-side for operators instead.
 */
function logDepthIssue(where: string, error: string | null | undefined): void {
  console.warn(`[mrr §12] assess_market_depth issue (${where}): ${error ?? 'unknown error'}`);
}

export interface Section12 {
  /**
   * Internal evidence state of the Rule of Two (kept for the evidence bundle and the workspace). The report never prints
   * it as a "determination": the template asks for an ASSESSMENT of set-aside opportunity (MRR-01), which is `assessment`.
   */
  determination: GroundedField<RuleOfTwoDetermination>;
  recommendation: GroundedField<string>;
  /**
   * The template's §12 ask: the set-aside the market research supports (small business, and which of 8(a) / HUBZone /
   * SDVOSB / WOSB), or that it supports none, with the rationale. Never "unsupported" from a state-scoped search.
   */
  assessment: GroundedField<string>;
  /** "Is the requirement suitable for small business or able to be segmented?" Unknown when the evidence cannot say. */
  segmentation: GroundedField<string>;
  /** "Opportunity to support other socioeconomic programs (DFARS Part 226)?" Unknown when the evidence cannot say. */
  dfars226: GroundedField<string>;
  capableFamilyCount: GroundedField<number>;
  countedFamilies: Array<{ familyKey: string; displayName: string; uei: string }>;
  excluded: Array<{ uei: string; reason: string }>;
  socioCounts: SocioCount[];
  goalingContext: GroundedField<string>;
  matchingCoverage: GroundedField<number>;
  calls: ToolCall[];
  limitations: string[];
  observedDimensions: ScopeDimension[];
  scopeLabel: string;
  retrievalManifests: RetrievalManifest[];
}

const SOCIO_DESIGNATIONS: SocioDesignation[] = [
  '8(a)',
  'HUBZone',
  'SDVOSB',
  'WOSB',
  'EDWOSB',
];

const CAPABLE_TIER_RE = /tier\s*=\s*(active_performer|capable)\b/i;
const SMALL_SIZE_RE = /\bsmall\b/i;
const OTHER_THAN_SMALL_RE = /other\s+than\s+small|\blarge\b/i;

export interface BuildSection12Opts {
  /** Optional synthetic assess_market_depth if s11 insufficient. */
  depthResult?: unknown;
  depthOk?: boolean;
  goalingResult?: unknown;
  goalingOk?: boolean;
}

function ueiOf(row: SupplierRow): string {
  if (row.uei.state === 'value') return row.uei.value;
  return row.family.rawUei || '';
}

function displayNameOf(row: SupplierRow): string {
  if (row.canonicalName.state === 'value' && row.canonicalName.value.trim()) {
    return row.canonicalName.value.trim();
  }
  if (row.legalEntityName.state === 'value' && row.legalEntityName.value.trim()) {
    return row.legalEntityName.value.trim();
  }
  return row.family.canonical?.displayName?.trim() || ueiOf(row) || 'unnamed family';
}

/** Capability evidence must be grounded AND show capable/active_performer tier. */
function hasCapableTierEvidence(row: SupplierRow): boolean {
  if (row.capabilityEvidence.state !== 'value') return false;
  return CAPABLE_TIER_RE.test(row.capabilityEvidence.value);
}

/**
 * SB status must be established. Missing size is NEVER treated as small.
 * Returns true / false / null(unknown).
 */
function establishedSmallStatus(row: SupplierRow): boolean | null {
  if (row.businessSize.state !== 'value') return null;
  const v = row.businessSize.value.trim();
  if (!v) return null;
  if (OTHER_THAN_SMALL_RE.test(v)) return false;
  if (SMALL_SIZE_RE.test(v)) return true;
  return null;
}

function pickDepthFromS11(s11: Section11): ToolCall | undefined {
  return s11.calls.find((c) => c.tool === 'assess_market_depth');
}

async function resolveDepthCall(
  req: Requirement,
  primaryNaics: string | undefined,
  s11: Section11,
  opts: BuildSection12Opts | undefined,
  calls: ToolCall[],
): Promise<ToolCall | null> {
  const args: Record<string, unknown> = {
    naics: primaryNaics ?? req.naics ?? '',
    set_aside: 'Small Business',
    limit: 50,
  };
  if (req.place_of_performance_state) {
    args.state = req.place_of_performance_state;
  }

  // Synthetic opts take precedence (tests / injectors).
  if (opts?.depthResult !== undefined || opts?.depthOk === false) {
    const ev = evidence('Mindy MCP assess_market_depth', args);
    const ok = opts.depthOk !== false;
    const call: ToolCall = ok
      ? {
          tool: 'assess_market_depth',
          args,
          evidence: ev,
          ok: true,
          result: opts.depthResult as Record<string, unknown>,
        }
      : {
          tool: 'assess_market_depth',
          args,
          evidence: ev,
          ok: false,
          error: 'assess_market_depth failed (injected)',
        };
    calls.push(call);
    return call;
  }

  const existing = pickDepthFromS11(s11);
  if (existing) {
    // Reuse §11 call — do not re-push (already on s11); track for §12.calls so
    // the section's evidence trail is self-contained.
    calls.push(existing);
    return existing;
  }

  if (!primaryNaics && !req.naics) {
    return null;
  }

  const call = await callTool('assess_market_depth', args);
  calls.push(call);
  return call;
}

/**
 * The most recent fiscal year whose contract data is complete in USASpending.
 * FY N ends Sep 30 of calendar year N, and DoD publishes contract actions with
 * a 90-day delay, so FY N is not complete until about Jan 1 of N+1. That makes
 * the latest complete FY always (current calendar year − 1). A partial year
 * understates set-aside shares, so the report never uses one.
 */
/**
 * Pure. The §12 set-aside assessment the template asks for (MRR-01): which set-aside the evidence supports, or that it
 * supports none, with rationale. It never upgrades an unknown into a value, never says "unsupported" from a
 * state-scoped search, and names a socioeconomic type only when at least two capable parent companies hold it.
 */
export function assessSetAside(input: {
  determination: GroundedField<RuleOfTwoDetermination>;
  recommendation: GroundedField<string>;
  n: number;
  socioCounts: SocioCount[];
  scopeLabel: string;
  stateScoped: boolean;
  naicsMissing: boolean;
  evidence: EvidenceRef;
}): GroundedField<string> {
  const { determination: det, recommendation: rec, n, socioCounts, scopeLabel, stateScoped, naicsMissing, evidence: ev } = input;
  const rationale = rec.state === 'value' ? rec.value : null;
  if (naicsMissing) {
    return unknown('No set-aside assessment: no NAICS code was provided, so suppliers were not searched.', [ev]);
  }
  if (det.state !== 'value') {
    const why = det.state === 'unknown' || det.state === 'degraded' ? det.reason : 'the evidence is incomplete';
    const evs = det.state === 'unknown' ? det.attemptedEvidence ?? [ev] : det.state === 'degraded' ? det.evidence : [ev];
    return unknown(`A set-aside opportunity is not established on this evidence: ${why}`, evs);
  }

  // Three ways (Reviewer A, #2870): a count ≥ 2 names the type; an UNKNOWN count says it could not be established
  // (never "fewer than two"); only a measured count below 2 says fewer than two hold it.
  const supported = socioCounts.filter((x) => x.familyCount.state === 'value' && x.familyCount.value >= 2);
  const unknownTypes = socioCounts.filter((x) => x.familyCount.state !== 'value' && x.familyCount.state !== 'true_zero').map((x) => x.designation);
  const belowTwo = socioCounts
    .filter((x) => (x.familyCount.state === 'value' && x.familyCount.value < 2) || x.familyCount.state === 'true_zero')
    .map((x) => x.designation);
  const types = supported.map((x) => `${x.designation} (${(x.familyCount as { value: number }).value} capable parent companies listed in SAM as ${x.designation}; SBA certification not confirmed here)`);
  const typeParts: string[] = [];
  if (types.length) typeParts.push(` The evidence also supports considering a ${types.length === 1 ? 'set-aside of this type' : 'set-aside of one of these types'}: ${types.join('; ')}.`);
  if (unknownTypes.length) typeParts.push(` Whether a ${unknownTypes.join(', ')} set-aside is supported could not be established: socioeconomic status was not established for every counted company.`);
  if (belowTwo.length && !types.length) typeParts.push(` No ${belowTwo.join(', ')} set-aside is established: fewer than two capable parent companies hold ${belowTwo.length === 1 ? 'that designation' : 'any one of those designations'}.`);
  else if (belowTwo.length) typeParts.push(` Fewer than two capable parent companies hold ${belowTwo.join(', ')}.`);
  const typeLine = typeParts.join('');
  const responsibility = ' This is subject to the contracting officer\'s determination of responsibility and fair market price.';

  if (det.value === 'met') {
    return value(
      `The market research supports a small-business set-aside: ${n} capable small-business parent companies were identified.${typeLine}${responsibility}`,
      det.evidence,
    );
  }
  if (n >= 2) {
    // Existence of two capable firms is proven by finding them, whatever the coverage.
    return value(
      `The evidence supports considering a small-business set-aside: ${n} capable small-business parent companies were found among the firms evaluated` +
        (stateScoped ? ` (scope: ${scopeLabel})` : '') +
        `, which shows at least two exist, although the full market was not measured.${typeLine}${responsibility}`,
      det.evidence,
    );
  }
  if (det.value === 'not_met' && !stateScoped) {
    return value(
      `The market research does not support a small-business set-aside: ${rationale ?? `only ${n} capable small-business parent compan${n === 1 ? 'y was' : 'ies were'} found after every eligible firm was evaluated nationally.`}`,
      det.evidence,
    );
  }
  // The scope guard's rationale already is the full "not established … (scope: …)" sentence: do not say it twice.
  if (rationale && /^A small-business set-aside is not established on this evidence/.test(rationale)) {
    return value(rationale, det.evidence);
  }
  return value(
    `A small-business set-aside is not established on this evidence (scope: ${scopeLabel})` +
      (rationale ? `. ${rationale}` : '.'),
    det.evidence,
  );
}

export function lastCompleteFiscalYear(now: Date = new Date()): number {
  return now.getUTCFullYear() - 1;
}

async function resolveGoalingCall(
  req: Requirement,
  opts: BuildSection12Opts | undefined,
  calls: ToolCall[],
): Promise<ToolCall> {
  const args: Record<string, unknown> = { agency: req.agency, fiscal_year: lastCompleteFiscalYear() };
  if (opts?.goalingResult !== undefined || opts?.goalingOk === false) {
    const ev = evidence('Mindy MCP get_sba_goaling_share', args);
    const ok = opts.goalingOk !== false;
    const call: ToolCall = ok
      ? {
          tool: 'get_sba_goaling_share',
          args,
          evidence: ev,
          ok: true,
          result: opts.goalingResult as Record<string, unknown>,
        }
      : {
          tool: 'get_sba_goaling_share',
          args,
          evidence: ev,
          ok: false,
          error: 'get_sba_goaling_share failed (injected)',
        };
    calls.push(call);
    return call;
  }
  const call = await callTool('get_sba_goaling_share', args);
  calls.push(call);
  stampSourcedGoalingYear(call);
  return call;
}

function sourcedFiscalYear(result: unknown): number | undefined {
  const fy = (result as { fiscal_year?: unknown } | undefined)?.fiscal_year;
  return typeof fy === 'number' && Number.isFinite(fy) ? fy : undefined;
}

/** Persist the tool's resolved FY onto the call record so reassembly never invents it. */
function stampSourcedGoalingYear(call: ToolCall): void {
  const fy = sourcedFiscalYear(call.result);
  if (fy == null) return;
  call.args = { ...call.args, fiscal_year: fy };
  call.evidence = {
    ...call.evidence,
    query: { ...call.evidence.query, fiscal_year: fy },
  };
}

function readMatchingCoverage(depth: ToolCall | null): {
  coverage: number | null;
  field: GroundedField<number>;
} {
  if (!depth) {
    return {
      coverage: null,
      field: unknown("Couldn't assess: the market-depth check was not available, so sample coverage is not known."),
    };
  }
  if (!depth.ok) {
    return {
      coverage: null,
      field: (logDepthIssue('sample coverage', depth.error), unknown(
        "Couldn't assess: the market-depth check did not complete, so sample coverage is not known.",
        [depth.evidence],
      )),
    };
  }
  if (metaDegraded(depth.result) === true) {
    return {
      coverage: null,
      field: unknown(
        "Couldn't assess: supplier data was incomplete when this report ran, so sample coverage is not known.",
        [depth.evidence],
      ),
    };
  }
  const raw = (depth.result as { sample_coverage?: number | null } | undefined)?.sample_coverage;
  if (typeof raw === 'number' && Number.isFinite(raw)) {
    return { coverage: raw, field: value(raw, depth.evidence) };
  }
  return {
    coverage: null,
    field: unknown(
      "Couldn't assess: the market-depth check did not report how much of the market it covered.",
      [depth.evidence],
    ),
  };
}

function formatGoaling(call: ToolCall): GroundedField<string> {
  if (!call.ok) {
    return unknown(
      `get_sba_goaling_share failed: ${call.error ?? 'unknown error'}`,
      [call.evidence],
    );
  }
  if (metaDegraded(call.result) === true) {
    return unknown(
      'get_sba_goaling_share reported degraded upstream data',
      [call.evidence],
    );
  }
  const r = (call.result ?? {}) as {
    agency?: string | null;
    fiscal_year?: number;
    goals?: Array<{
      key?: string;
      category: string;
      goal_pct: number;
      actual_setaside_pct: number | null;
      meets_goal: boolean | null;
    }> | null;
    _meta?: { grounded?: boolean; small_business_setaside_share?: number; basis?: string };
  };
  if (r._meta?.grounded === false || r.goals == null) {
    return unknown(
      'SBA goaling share could not be established for this agency (unmatched or no set-aside dollars)',
      [call.evidence],
    );
  }
  const agency = r.agency ?? 'this agency';
  const fy = r.fiscal_year ?? 'n/a';
  const sbShare = r._meta?.small_business_setaside_share;
  // Set-aside shares only. The statutory goals (23% small business, 5% SDB, …)
  // are measured by SBA against small-business-ELIGIBLE dollars and count every
  // award won by a small firm, set-aside or not. Set-aside-code obligations over
  // total obligations is a different population, so "x% vs goal 23%" would
  // compare unlike numbers. The goals are therefore not shown beside them.
  // The Small Business (prime) row is the COMBINED set-aside share (sba-goaling scores it on set_aside_share),
  // already stated in the head line, so it is not listed again as a program (it used to be printed as
  // "general small-business set-aside" when it held only the SBA/SBP codes).
  // Keyed on `key` (#goaling-indicator); /prime/i is the fallback for a payload without one.
  const shares = r.goals
    .filter((g) => (g.key ? g.key !== 'small_business' : !/prime/i.test(g.category)))
    .map((g) => `${g.category} ${g.actual_setaside_pct === null ? 'unavailable (lookup failed)' : `${g.actual_setaside_pct}%`}`);
  const head =
    typeof sbShare === 'number'
      ? `${agency}, FY${fy} (latest complete fiscal year): ${sbShare}% of contract obligations were made under small-business set-aside codes.`
      : `${agency}, FY${fy} (latest complete fiscal year): set-aside obligations by program.`;
  const programs = shares.length ? ` By program: ${shares.join('; ')}.` : '';
  return value(
    `${head}${programs} This is a floor on small-business participation, because small firms also win unrestricted awards. ` +
      'It is not comparable to the government-wide small-business goals, which SBA measures against small-business-eligible dollars. Source: USASpending.',
    call.evidence,
  );
}

function buildSocioCounts(
  counted: SupplierRow[],
  ev: EvidenceRef,
): SocioCount[] {
  const withSocio = counted.filter((r) => r.socioeconomic.state === 'value');
  const anyUnknownSocio = counted.some(
    (r) => r.socioeconomic.state === 'unknown' || r.socioeconomic.state === 'degraded',
  );

  return SOCIO_DESIGNATIONS.map((designation) => {
    if (counted.length === 0) {
      // No eligible families at all — designation empty is not a measured market claim
      // unless we have a successful depth read establishing the pool. Prefer unknown
      // over fabricated zero when the capable set itself is empty for inconclusive reasons.
      return {
        designation,
        familyCount: unknown(
          `no Rule-of-Two-eligible capable small-business families to attribute ${designation}`,
          [ev],
        ),
      };
    }

    if (withSocio.length === 0) {
      return {
        designation,
        familyCount: unknown(
          `Socioeconomic designations were not established for the counted companies, so the ${designation} count is not known.`,
          [ev],
        ),
      };
    }

    const keys = new Set<string>();
    for (const row of withSocio) {
      if (row.socioeconomic.state !== 'value') continue;
      // The cell holds qualified labels ('8(a) (SBA-certified, …)'): match the PROGRAM, not the whole label.
      if (!socioPrograms(row.socioeconomic.value).includes(designation)) continue;
      const key = row.family.canonical?.familyKey;
      if (key) keys.add(key);
    }

    if (keys.size > 0) {
      return { designation, familyCount: value(keys.size, ev) };
    }

    // Measured empty only when EVERY counted family has grounded socio arrays.
    if (!anyUnknownSocio && withSocio.length === counted.length) {
      return {
        designation,
        familyCount: trueZero(
          `no counted capable families carry ${designation}`,
          ev,
        ),
      };
    }

    return {
      designation,
      familyCount: unknown(
        `The ${designation} count cannot be established: some counted companies have no socioeconomic evidence.`,
        [ev],
      ),
    };
  });
}

/**
 * Prefer §11 suppliers (already family-resolved). Count unique familyKeys among
 * suppliers that are ruleOfTwoEligible + capable-tier + established small.
 */
function selectCapableFamilies(suppliers: SupplierRow[]): {
  counted: SupplierRow[];
  countedFamilies: Section12['countedFamilies'];
  excluded: Section12['excluded'];
  /** Rows dropped for an UNKNOWN, not a finding: parent company unresolved, or business size not established. */
  unresolvedCount: number;
} {
  const excluded: Section12['excluded'] = [];
  let unresolvedCount = 0;
  const byKey = new Map<string, SupplierRow>();

  for (const row of suppliers) {
    const uei = ueiOf(row) || row.family.rawUei || '(missing-uei)';

    if (!row.family.ruleOfTwoEligible || !row.family.canonical?.familyKey) {
      unresolvedCount++;
      excluded.push({
        uei,
        reason:
          row.family.ineligibleReason ??
          `corporate family ${row.family.method}: not eligible for the Rule of Two`,
      });
      continue;
    }

    if (!hasCapableTierEvidence(row)) {
      excluded.push({
        uei,
        reason: 'no grounded capable/active_performer capability evidence',
      });
      continue;
    }

    const size = establishedSmallStatus(row);
    if (size === null) {
      unresolvedCount++;
      excluded.push({
        uei,
        reason: 'business size not established, so it cannot be treated as small',
      });
      continue;
    }
    if (size === false) {
      excluded.push({
        uei,
        reason: 'established as other than small, so excluded from the Rule of Two',
      });
      continue;
    }

    const key = row.family.canonical.familyKey;
    // One family → at most one count (keep first / richest already in §11).
    if (!byKey.has(key)) {
      byKey.set(key, row);
    } else {
      excluded.push({
        uei,
        reason: `another registration of a company already counted once toward the Rule of Two`,
      });
    }
  }

  // Cross-check with countEligibleFamilies on the counted resolutions (sanity).
  const resolutions: CorporateFamilyResolution[] = [...byKey.values()].map((r) => r.family);
  const { eligibleKeys } = countEligibleFamilies(resolutions);
  // Drop any that somehow lost eligibility (should be none).
  const counted = [...byKey.entries()]
    .filter(([k]) => eligibleKeys.includes(k))
    .map(([, row]) => row);

  const countedFamilies = counted.map((row) => ({
    familyKey: row.family.canonical!.familyKey,
    displayName: displayNameOf(row),
    uei: ueiOf(row),
  }));

  return { counted, countedFamilies, excluded, unresolvedCount };
}

/**
 * The engine's size-status completeness for the NAICS (size_status_coverage, small_status_exception). undefined when
 * the depth call failed or did not report it (other guards handle a failed call); false when it reports exceptions or
 * coverage below 1 (or reports coverage as unknown).
 */
function depthSizeStatusComplete(depth: ToolCall | null): boolean | undefined {
  if (!depth || !depth.ok) return undefined;
  const r = depth.result as { size_status_coverage?: number | null; small_status_exception?: number } | undefined;
  if (!r || !('size_status_coverage' in r)) return undefined;
  if (r.size_status_coverage === null || r.size_status_coverage === undefined) return false;
  if ((r.small_status_exception ?? 0) > 0) return false;
  return r.size_status_coverage >= 1;
}

function toolDetermination(
  depth: ToolCall | null,
): RuleOfTwoDetermination | null {
  if (!depth || !depth.ok || metaDegraded(depth.result) === true) return null;
  const d = (depth.result as { rule_of_two_determination?: string } | undefined)
    ?.rule_of_two_determination;
  if (d === 'met' || d === 'not_met' || d === 'undetermined') return d;
  return null;
}

/** Truncated / incomplete sample: coverage < 1 OR §11 evaluated fewer UEIs than raw matches. */
function isTruncatedSample(s11: Section11, coverage: number | null): boolean {
  if (coverage !== null && coverage < 1) return true;
  if (
    s11.evaluatedUeiCount.state === 'value' &&
    s11.rawUeiCount.state === 'value' &&
    s11.evaluatedUeiCount.value < s11.rawUeiCount.value
  ) {
    return true;
  }
  return false;
}

/** Zero capable after gates where exclusions are mostly unresolved business size. */
function sizeUnresolvedDominatesZero(
  excluded: Section12['excluded'],
  n: number,
): boolean {
  if (n !== 0 || excluded.length === 0) return false;
  const sizeUnknown = excluded.filter((e) =>
    /business size not established/i.test(e.reason),
  ).length;
  return sizeUnknown > 0 && sizeUnknown * 2 >= excluded.length;
}

function buildDeterminationAndRecommendation(args: {
  n: number;
  countedFamilies: Section12['countedFamilies'];
  coverage: number | null;
  depth: ToolCall | null;
  depthFailed: boolean;
  depthDegraded: boolean;
  /** Parent-edge resolution failed fleet-wide — n===0 is unestablished, not measured zero. */
  fleetResolveFailed?: boolean;
  /** Sample truncated or §11 evaluated < raw matches — never conclusive not_met. */
  sampleTruncated?: boolean;
  /** n===0 mostly because business size was unknown — not a measured market zero. */
  sizeUnresolvedDominates?: boolean;
  /**
   * The market-depth engine's own size-status completeness for the NAICS: false when it reports SBA size-exception firms
   * or incomplete size coverage (its DEFECT-10 guard). An absence finding is not established while it is false.
   */
  sizeStatusComplete?: boolean;
  /** Rows excluded for an unknown (unresolved parent, size not established), not for a finding. */
  unresolvedExcluded?: number;
  /** No NAICS was provided, so the supplier search never ran (missing input). */
  naicsMissing?: boolean;
  /** "Mindy scored 50 of the 2,442 registered small businesses" — the sample, with its denominator. */
  sampleText?: string | null;
  /** Every registered small business in scope was scored: the supplier list is NOT a sample. */
  fullyScored?: boolean;
  /** No supplier was scored at all (with the real reason): there is no pool to judge. */
  emptyPoolReason?: string | null;
  evidence: EvidenceRef;
}): {
  determination: GroundedField<RuleOfTwoDetermination>;
  recommendation: GroundedField<string>;
  limitations: string[];
} {
  const {
    n,
    countedFamilies,
    coverage,
    depth,
    depthFailed,
    depthDegraded,
    fleetResolveFailed,
    sampleTruncated,
    sizeUnresolvedDominates,
    sizeStatusComplete,
    unresolvedExcluded,
    naicsMissing,
    sampleText,
    fullyScored,
    emptyPoolReason,
    evidence: ev,
  } = args;
  const limitations: string[] = [];

  if (naicsMissing) {
    return {
      determination: unknown(
        'not determined: no NAICS code was provided, so potential suppliers were not searched',
        [ev],
      ),
      recommendation: value(
        'No set-aside conclusion: the supplier search was not run because no NAICS code was provided. This is missing input, not a failed lookup and not a finding of zero small businesses.',
        ev,
      ),
      limitations: ['No NAICS code was provided; Rule-of-Two evidence was not gathered.'],
    };
  }
  const names = countedFamilies.map((f) => f.displayName).join('; ');
  const toolDet = toolDetermination(depth);

  // Failed read → NEVER not_met from fabricated 0.
  if (depthFailed) {
    logDepthIssue('rule of two', depth?.error);
    return {
      determination: unknown(
        'Not determined. The small-business market lookup did not complete, so the Rule of Two could not be assessed.',
        depth ? [depth.evidence] : [ev],
      ),
      recommendation: value(
        'No set-aside recommendation can be made from this report. Re-run the report, or assess the Rule of Two through other market research.',
        depth?.evidence ?? ev,
      ),
      limitations: [
        'The supplier lookup did not complete. This is not a finding that no capable small businesses exist.',
      ],
    };
  }

  if (depthDegraded) {
    return {
      determination: unknown(
        'Not determined. The small-business market data was incomplete when this report ran.',
        depth ? [depth.evidence] : [ev],
      ),
      recommendation: value(
        'No set-aside recommendation can be made from this report. Re-run it later, or confirm through other market research.',
        depth?.evidence ?? ev,
      ),
      limitations: [
        'The supplier data was incomplete. A missing supplier is not evidence that none exist.',
      ],
    };
  }

  // An EMPTY pool is not a market finding: there was nothing to judge, so the Rule of Two is not determined
  // (never "not met", never a recorded zero "under exhaustive coverage"). The reason is the real one. Checked before
  // the family-resolution branch: with no suppliers there was nothing to resolve, so "resolution failed" would be false.
  if (emptyPoolReason) {
    limitations.push(`No suppliers were scored: ${emptyPoolReason}. The Rule of Two is not determined from an empty list.`);
    return {
      determination: value('undetermined', ev),
      recommendation: value(`No set-aside conclusion: ${emptyPoolReason}. An empty supplier list is not evidence that no capable small businesses exist.`, ev),
      limitations,
    };
  }

  // Fleet-wide parent-edge failure (e.g. BQ quota) → undetermined, never "families = 0".
  if (fleetResolveFailed && n === 0) {
    return {
      determination: unknown(
        "Couldn't assess: the suppliers' parent companies could not be identified, so the Rule of Two is not determined.",
        depth ? [depth.evidence] : [ev],
      ),
      recommendation: value(
        "Insufficient evidence to support a set-aside. The suppliers' parent companies couldn't be identified, so capable small businesses could not be counted. This is not a finding that there are none.",
        depth?.evidence ?? ev,
      ),
      limitations: [
        "Suppliers' parent companies could not be identified. The Rule of Two is not determined.",
      ],
    };
  }

  // Truncated sample, unknown coverage, or size mostly unresolved → Insufficient
  // Evidence EVEN IF n>=2 in the evaluated subset. Finding two small families in
  // a 50-UEI slice of 1,366 matching UEIs is not a market-wide Rule-of-Two.
  if (
    sampleTruncated ||
    sizeUnresolvedDominates ||
    coverage === null ||
    coverage < 1
  ) {
    const whyParts: string[] = [];
    if (fullyScored && !sampleTruncated) {
      // Every registered small business in scope WAS scored, so this is not a sample. Say what is actually missing.
      whyParts.push(
        coverage !== null && coverage < 1
          ? `every registered small business in scope was scored, but the market-depth check reports it reached ${(coverage * 100).toFixed(0)}% of the firms matching this NAICS, so the full market is not established`
          : 'every registered small business in scope was scored, but how much of the wider market they represent could not be established',
      );
    } else if (sampleTruncated || (coverage !== null && coverage < 1)) {
      whyParts.push(
        sampleText
          ? `the supplier evidence is a sample, not the full market (${sampleText})`
          : 'the supplier evidence is a sample, not the full market',
      );
    } else if (coverage === null) {
      whyParts.push('how much of the market the sample covers could not be established');
    }
    if (sizeUnresolvedDominates) {
      whyParts.push(
        'small-business status was not established for most of the firms evaluated, and missing status is not treated as other-than-small',
      );
    }
    if (n >= 2) {
      whyParts.push(
        fullyScored && !sampleTruncated
          ? `${n} distinct small-business parent companies with capable performance were found among the scored firms. That shows such firms exist, but without the wider market this report does not make a market-wide Rule-of-Two determination`
          : `${n} distinct small-business parent companies with capable performance were found among the listed firms. That shows such firms exist, but this report does not turn a sample into a market-wide Rule-of-Two determination`,
      );
    }
    const why = whyParts.join('; ');
    limitations.push(
      fullyScored && !sampleTruncated
        ? 'Without the wider market, or with unresolved small-business status, the full market is not established; the set-aside assessment says what the evidence does and does not show.'
        : 'A sample, or unresolved small-business status, does not establish the full market; the set-aside assessment says what the evidence does and does not show.',
    );
    return {
      determination: value('undetermined', ev),
      recommendation: value(
        // Two or more found proves such firms exist (MRR-01): the open question is the full market, not the evidence.
        n >= 2 ? `The full market was not measured: ${why}.` : `Insufficient evidence to support a set-aside: ${why}.`,
        ev,
      ),
      limitations,
    };
  }

  // ≥2 distinct parent-deduplicated capable SB families on an exhaustive, size-established sample.
  if (n >= 2) {
    const rec =
      `Rule of Two supported: ${n} distinct parent-deduplicated capable small businesses` +
      (names ? ` (${names})` : '') +
      '.';
    return {
      determination: value('met', ev),
      recommendation: value(rec, ev),
      limitations,
    };
  }

  // Tool claimed met but family dedup yields <2 → inflation / inconclusive.
  if (toolDet === 'met' && n < 2) {
    const reason = `UEI count inflated; parent-deduplicated capable families among the evaluated sample = ${n}`;
    limitations.push(reason);
    return {
      determination: degraded(reason, [ev], 'not_met'),
      recommendation: value(
        `Insufficient evidence to support a set-aside: ${reason}.`,
        ev,
      ),
      limitations,
    };
  }

  // "Not met" is an ABSENCE finding: it needs every input to be complete (MRR audit 2026-11-30, M2). Never conclude it
  // when the market-depth engine itself says undetermined, when its size-status check is incomplete (SBA size
  // exceptions or unresolved size for the NAICS), or when any firm was dropped for an unknown rather than a finding.
  const absenceGaps: string[] = [];
  if (toolDet === 'undetermined') absenceGaps.push('the market-depth check itself could not determine the Rule of Two');
  if (sizeStatusComplete === false) absenceGaps.push("some firms' small-business status for this NAICS is an SBA size exception or was not established");
  if ((unresolvedExcluded ?? 0) > 0) {
    absenceGaps.push(`${unresolvedExcluded} firm${unresolvedExcluded === 1 ? '' : 's'} could not be assessed (parent company unresolved or business size not established)`);
  }
  if (absenceGaps.length) {
    limitations.push('An absence finding needs complete evidence; with these gaps the Rule of Two stays "not determined", never "not met".');
    return {
      determination: value('undetermined', ev),
      recommendation: value(
        `Insufficient evidence to support a set-aside or to rule one out: only ${n} distinct parent-deduplicated capable small business${n === 1 ? '' : 'es'} identified, but ${absenceGaps.join('; ')}.`,
        ev,
      ),
      limitations,
    };
  }

  // Exhaustive (sample_coverage === 1), complete evaluation, size established, AND <2
  // → conclusive not supported.
  const rec =
    `Rule of Two not supported: only ${n} distinct parent-deduplicated capable small business` +
    (n === 1 ? '' : 'es') +
    ` identified under exhaustive sample coverage` +
    (names ? ` (${names})` : '') +
    '.';
  return {
    determination: value('not_met', ev),
    recommendation: value(rec, ev),
    limitations,
  };
}

/** True when §11 scored every registered small business in scope (so the list is complete, not a sample). */
function scoredAll(s11: Section11): boolean {
  const scored = s11.scoredSample?.state === 'value' ? s11.scoredSample.value : null;
  const registered = s11.eligiblePopulation.state === 'value' ? s11.eligiblePopulation.value : null;
  return scored != null && registered != null && registered > 0 && scored >= registered;
}

/**
 * The real reason no supplier was scored, or null when suppliers were scored (or the search did not run / failed,
 * which other branches report).
 */
function emptyPoolReasonFor(s11: Section11): string | null {
  if (s11.suppliers.length > 0 || s11.notRun) return null;
  const registered = s11.eligiblePopulation;
  if (registered.state === 'value' && registered.value > 0) {
    return `${registered.value.toLocaleString('en-US')} small businesses are registered in SAM for this NAICS and area, but none came back to score`;
  }
  if (registered.state === 'true_zero') {
    return 'the SAM search returned no small businesses registered for this NAICS in this area';
  }
  return 'the supplier search returned no firms to score, and how many are registered could not be established';
}

/** "Mindy scored 50 of the 2,442 registered small businesses" — or null when not established. */
function sampleDescription(s11: Section11): string | null {
  const scored = s11.scoredSample?.state === 'value' ? s11.scoredSample.value : null;
  const registered = s11.eligiblePopulation.state === 'value' ? s11.eligiblePopulation.value : null;
  if (scored == null || registered == null || registered <= 0) return null;
  // Scoring every registered firm is not a sample ("a sample (2 of 2)" contradicted itself).
  if (scored >= registered) return null;
  return `Mindy scored ${scored.toLocaleString('en-US')} of the ${registered.toLocaleString('en-US')} registered small businesses`;
}

export async function buildSection12(
  req: Requirement,
  primaryNaics: string | undefined,
  s11: Section11,
  opts?: BuildSection12Opts,
): Promise<Section12> {
  const calls: ToolCall[] = [];
  const limitations: string[] = [];

  const depth = await resolveDepthCall(req, primaryNaics, s11, opts, calls);
  const goalingCall = await resolveGoalingCall(req, opts, calls);
  stampSourcedGoalingYear(goalingCall);

  const depthFailed = !!depth && !depth.ok;
  const depthDegraded = !!depth && depth.ok && metaDegraded(depth.result) === true;

  const { coverage, field: matchingCoverage } = readMatchingCoverage(depth);
  const naicsMissing = s11.notRun === 'missing_naics';
  const sampleText = sampleDescription(s11);

  const sectionEv =
    depth?.evidence ??
    evidence('MRR §12 Small Business Opportunities', {
      agency: req.agency,
      primaryNaics: primaryNaics ?? null,
      supplierRows: s11.suppliers.length,
    });

  // Prefer deriving from s11.suppliers (already family-resolved).
  const { counted, countedFamilies, excluded, unresolvedCount } = selectCapableFamilies(s11.suppliers);
  const n = countedFamilies.length;

  const fleetResolveFailed =
    !naicsMissing && (
    s11.deduplicatedFamilyCount.state === 'unknown'
    || (
      s11.suppliers.length > 0
      && s11.suppliers.every(
        (s) =>
          s.family.method === 'lookup_failed'
          || s.family.method === 'malformed_uei'
          || s.family.confidence === 'unresolved',
      )
    ));

  const fullyScored = scoredAll(s11);
  // A fully scored list is not truncated just because the depth tool's coverage is below 1 (that is reported, honestly,
  // as the wider market not being established); a §11 evaluation cap still is.
  const evaluatedShort =
    s11.evaluatedUeiCount.state === 'value' && s11.rawUeiCount.state === 'value' && s11.evaluatedUeiCount.value < s11.rawUeiCount.value;
  const sampleTruncated = fullyScored ? evaluatedShort : isTruncatedSample(s11, coverage);
  const sizeUnresolved = sizeUnresolvedDominatesZero(excluded, n);
  const emptyPoolReason = naicsMissing ? null : emptyPoolReasonFor(s11);

  let capableFamilyCount: GroundedField<number>;
  if (naicsMissing) {
    capableFamilyCount = unknown('Not counted: no NAICS code was provided, so suppliers were not searched.', [sectionEv]);
  } else if (depthFailed && s11.suppliers.length === 0) {
    // Failed read with no supplier evidence → unknown count, never 0.
    logDepthIssue('capable family count', depth?.error);
    capableFamilyCount = unknown(
      "Couldn't assess: the market-depth check did not complete, so capable suppliers were not counted.",
      depth ? [depth.evidence] : [sectionEv],
    );
  } else if (depthDegraded && s11.suppliers.length === 0) {
    capableFamilyCount = unknown(
      "Couldn't assess: supplier data was incomplete, so capable suppliers were not counted.",
      depth ? [depth.evidence] : [sectionEv],
    );
  } else if (emptyPoolReason) {
    capableFamilyCount = unknown(`Not counted: ${emptyPoolReason}.`, depth ? [depth.evidence] : [sectionEv]);
  } else if (fleetResolveFailed && n === 0) {
    // Parent-edge lookup failed (e.g. BQ quota) for the whole set — NOT a measured zero.
    capableFamilyCount = unknown(
      s11.deduplicatedFamilyCount.state === 'unknown'
        ? s11.deduplicatedFamilyCount.reason
        : "Couldn't assess: the suppliers' parent companies could not be identified, so capable suppliers were not counted.",
      depth ? [depth.evidence] : [sectionEv],
    );
  } else if (n === 0 && (depthFailed || depthDegraded)) {
    capableFamilyCount = unknown(
      "Couldn't assess: the small-business market lookup did not complete or its data was incomplete, so capable suppliers were not counted.",
      depth ? [depth.evidence] : [sectionEv],
    );
  } else if (n === 0 && (sampleTruncated || sizeUnresolved)) {
    // Truncated tool sample and/or unresolved SAM size → Unknown, NEVER market-wide true_zero.
    capableFamilyCount = unknown(
      sampleTruncated && sizeUnresolved
        ? "Couldn't assess: only part of the matching suppliers was scored and their business size was not established, so capable small businesses were not counted. This is not a finding that there are none."
        : sampleTruncated
          ? "Couldn't assess: only part of the matching suppliers was scored, so capable small businesses were not counted. This is not a finding that there are none."
          : "Couldn't assess: the scored suppliers' business size was not established, so capable small businesses were not counted. A missing size is not a finding that a firm is not small.",
      depth ? [depth.evidence] : [sectionEv],
    );
  } else if (n === 0) {
    // Measured empty among established candidates on an exhaustive, size-resolved sample.
    capableFamilyCount = trueZero(
      'no distinct parent-deduplicated capable small-business families after family resolution and size/capability gates',
      sectionEv,
    );
  } else {
    capableFamilyCount = value(n, sectionEv);
  }

  const { determination, recommendation, limitations: detLimits } =
    buildDeterminationAndRecommendation({
      n,
      countedFamilies,
      coverage,
      depth,
      depthFailed,
      depthDegraded,
      fleetResolveFailed,
      sampleTruncated,
      sizeUnresolvedDominates: sizeUnresolved,
      sizeStatusComplete: depthSizeStatusComplete(depth),
      unresolvedExcluded: unresolvedCount,
      naicsMissing,
      sampleText,
      fullyScored,
      emptyPoolReason,
      evidence: sectionEv,
    });
  limitations.push(...detLimits);

  const scope = marketScopeFromRequirement(primaryNaics ? { ...req, naics: primaryNaics } : req);
  const observedDimensions: ScopeDimension[] = s11.observedDimensions ?? [
    ...((primaryNaics || req.naics) ? ['naics' as const] : []),
    ...(req.place_of_performance_state ? ['geography' as const] : []),
  ];
  const scopeLabel = s11.scopeLabel ?? marketCapacityLabel(scope, primaryNaics ?? req.naics);
  const framedRecommendation =
    recommendation.state === 'value'
      ? value(
          naicsMissing
            ? recommendation.value
            : `${recommendation.value} Scope of this evidence: ${scopeLabel}` +
              `${scope.contractingOfficeCode ? `; the supplier search did not filter by contracting office ${scope.contractingOfficeCode}` : ''}.`,
          recommendation.evidence,
        )
      : recommendation;
  if (!naicsMissing) {
    limitations.push(
      `The supplier search was filtered by ${observedDimensions.map((d) => (d === 'geography' ? 'state' : d === 'naics' ? 'NAICS' : d)).join(' and ') || 'nothing'} only. It does not show which firms sell to the scoped contracting office.`,
    );
  }

  const socioCounts = buildSocioCounts(counted, sectionEv);
  const goalingContext = formatGoaling(goalingCall);

  // MRR-01 SCOPE GUARD. A state-scoped supplier search is narrower than the competitive market for the NAICS (a firm in
  // another state can compete), so it can never show that a set-aside is unsupported: "not met" from it becomes "not
  // established on this evidence", with the scope in the same sentence. A national search may still conclude.
  const stateScoped = !!req.place_of_performance_state && !naicsMissing;
  let finalDetermination = determination;
  let finalRecommendation = framedRecommendation;
  if (stateScoped && determination.state === 'value' && determination.value === 'not_met') {
    const naicsCode = primaryNaics ?? req.naics ?? '';
    const sentence =
      `A small-business set-aside is not established on this evidence: only ${n} capable small-business parent ` +
      `compan${n === 1 ? 'y was' : 'ies were'} found among the small businesses registered in ` +
      `${req.place_of_performance_state!.toUpperCase()} (scope: ${scopeLabel}), and the competitive market for NAICS ` +
      `${naicsCode} is not limited to that state, so this does not show that a set-aside is unsupported.`;
    finalDetermination = value('undetermined', determination.evidence);
    finalRecommendation = value(sentence, determination.evidence);
    limitations.push(
      'The supplier search covered one state only. A state-scoped search cannot show that a small-business set-aside is unsupported; a national search would be needed for that.',
    );
  }

  const assessment = assessSetAside({
    determination: finalDetermination,
    recommendation: finalRecommendation,
    n,
    socioCounts,
    scopeLabel,
    stateScoped,
    naicsMissing,
    evidence: sectionEv,
  });
  const segmentation = unknown<string>(
    'Not assessed from the available data: whether the requirement suits small business as a whole or can be segmented depends on how the work is structured (separable tasks, CLINs, quantities), which this research does not contain. The preparer should assess it.',
    [sectionEv],
  );
  const dfars226 = unknown<string>(
    'Not assessed from the available data: Mindy did not search for DFARS Part 226 sources (Indian organizations and Indian-owned economic enterprises, historically Black colleges and universities, minority institutions). The preparer should assess it.',
    [sectionEv],
  );


  return {
    determination: finalDetermination,
    recommendation: finalRecommendation,
    assessment,
    segmentation,
    dfars226,
    capableFamilyCount,
    countedFamilies,
    excluded,
    socioCounts,
    goalingContext,
    matchingCoverage,
    calls,
    limitations,
    observedDimensions,
    scopeLabel,
    retrievalManifests: [
      ...(s11.retrievalManifests ?? []),
      retrievalManifest({
        section: '12',
        tool: 'assess_market_depth',
        requested: scope,
        consumed: Object.fromEntries(
          observedDimensions.map((d) => [
            d,
            d === 'naics' ? (primaryNaics ?? req.naics ?? '') : (req.place_of_performance_state ?? ''),
          ]),
        ),
        unsupported: {
          ...(scope.department ? { department: 'Rule-of-Two sample did not consume department' } : {}),
          ...(scope.service ? { service: 'Rule-of-Two sample did not consume service' } : {}),
          ...(scope.contractingOffice || scope.contractingOfficeCode
            ? { contracting_office: 'Rule-of-Two sample did not consume contracting office' }
            : {}),
          ...(scope.installation ? { installation: 'Rule-of-Two sample did not consume installation' } : {}),
          ...(scope.phrase ? { phrase: 'Rule-of-Two sample did not consume requirement phrase' } : {}),
        },
        resultCount: n,
        grounded: finalDetermination.state === 'value' || finalDetermination.state === 'true_zero',
        source: sectionEv.source,
        asOf: sectionEv.retrievedAt,
        evidenceClass: 'contextual',
      }),
    ],
  };
}
