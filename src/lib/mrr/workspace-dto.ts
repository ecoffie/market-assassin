import type { RenderedCell } from './grounding';
import { buildDecisionBrief, type DecisionBrief } from './decision-brief';
import {
  buildEvidenceBuckets,
  type EvidenceBuckets,
  type HistoryAwardLite,
} from './evidence-buckets';
import type {
  EvidenceClass,
  MarketScope,
  RetrievalManifest,
  ScopeExpansionRecord,
} from './market-scope';
import { WORKSPACE_PROTOTYPE_BANNER } from './workspace-constants';
import { awardAmountLabel } from './award-amount';
import { countRelevance } from './award-relevance';
import { extractDodaac } from './market-scope';
import type { SupplierFunnel } from './supplier-funnel';
import type { EvidenceRef, GroundedField, Requirement, RuleOfTwoDetermination } from './types';

export type ReviewState = 'Sourced' | 'Unknown' | 'Degraded' | 'Measured zero';

export interface ReviewEvidence {
  source: string;
  retrievedAt: string;
  query: Record<string, unknown>;
  url?: string;
}

export interface ReviewFinding {
  label: string;
  state: ReviewState;
  text: string;
  reason?: string;
  evidence: ReviewEvidence[];
}

export interface SectionReviewCard {
  id: '5' | '9' | '11' | '12' | '15';
  title: string;
  state: ReviewState;
  keyFindings: ReviewFinding[];
  sources: string[];
  retrievedAt: string[];
  limitations: string[];
  provenance: ReviewFinding[];
}

export interface SupplierPopulationReview {
  eligiblePopulation: ReviewFinding;
  matchingUeis: ReviewFinding;
  boundedSampleReturned: ReviewFinding;
  capableActiveUeis: ReviewFinding;
  evaluatedUeis: ReviewFinding;
  resolvedCorporateFamilies: ReviewFinding;
  ambiguousOrUnresolvedParents: ReviewFinding;
  displayedVendorRows: ReviewFinding;
  matchingCoverageRatio: string | null;
  familyResolutionCoverageRatio: string | null;
  sampleToMatchingRatio: string | null;
  exclusionNote: string | null;
  completenessWarning: string;
  /** The single denominator-labelled statement of the supplier counts. */
  funnel: SupplierFunnel | null;
}

export interface RuleOfTwoReview {
  determination: ReviewFinding;
  recommendation: ReviewFinding;
  evidenceBoundary: string;
}

/**
 * The only input `createPhase1ReviewDto` accepts. Live Phase 1 results are a
 * structural superset; restamp/reassembly reconstructs this from evidence.
 */
export interface Phase1ReviewSource {
  runId: string;
  intakeHash: string;
  generatedAt: string;
  requirement: { normalized: Requirement; notes: string[] };
  cells: RenderedCell[];
  section11: {
    suppliers: ReadonlyArray<unknown>;
    rawUeiCount: GroundedField<number>;
    evaluatedUeiCount: GroundedField<number>;
    boundedSampleReturned: GroundedField<number>;
    capableActiveCount: GroundedField<number>;
    excludedBeforeFamilyResolution: GroundedField<number>;
    deduplicatedFamilyCount: GroundedField<number>;
    ambiguousParentCount: GroundedField<number>;
    eligiblePopulation: GroundedField<number>;
    limitations: string[];
    funnel?: SupplierFunnel;
    notRun?: 'missing_naics' | 'failed' | 'degraded' | null;
  };
  section12: {
    determination: GroundedField<RuleOfTwoDetermination>;
    recommendation: GroundedField<string>;
    limitations: string[];
  };
  section15: {
    pricingEvidence: GroundedField<string>;
    limitations: string[];
  };
  history?: {
    awards: HistoryAwardLite[];
    awardsFinding?: GroundedField<string>;
    predecessorEvidenceClass?: EvidenceClass | null;
    predecessorId?: string | null;
    predecessorText?: string | null;
    /** The award lookup returned a full page of this many rows: the rows are not a total (MRR audit M5). */
    awardsRetrievalCap?: number | null;
    awardsMatchingTotal?: number | null;
    awardsMatchingTotalEstimated?: boolean;
  };
  supplierScope?: {
    scopeLabel: string;
    evidenceClass: EvidenceClass;
  };
  methodology?: {
    marketScope?: MarketScope | null;
    retrievalManifests: RetrievalManifest[];
    scopeExpansions: ScopeExpansionRecord[];
  };
}

export interface Phase1ReviewDto {
  runId: string;
  intakeHash: string;
  generatedAt: string;
  prototypeBanner: string;
  requirement: Requirement;
  normalizationNotes: string[];
  sections: SectionReviewCard[];
  suppliers: SupplierPopulationReview;
  ruleOfTwo: RuleOfTwoReview;
  pricing: {
    label: 'Supporting pricing evidence — not a government estimate';
    isGovernmentEstimate: false;
    finding: ReviewFinding;
  };
  summary: {
    mindyCompleted: string[];
    koMustComplete: string[];
  };
  decision: DecisionBrief;
  evidenceBuckets: EvidenceBuckets;
  methodology: {
    marketScope: MarketScope | null;
    retrievalManifests: RetrievalManifest[];
    scopeExpansions: ScopeExpansionRecord[];
  };
  downloads: Array<{
    kind: 'mrr' | 'appendix' | 'evidence';
    label: string;
    href: string;
  }>;
}

const REVIEW_STATE: Record<RenderedCell['state'], ReviewState> = {
  value: 'Sourced',
  true_zero: 'Measured zero',
  unknown: 'Unknown',
  degraded: 'Degraded',
};

function evidenceRefs(refs: EvidenceRef[]): ReviewEvidence[] {
  return refs.map((ref) => ({
    source: ref.source,
    retrievedAt: ref.retrievedAt,
    query: ref.query,
    ...(ref.url ? { url: ref.url } : {}),
  }));
}

function findingFromCell(cell: RenderedCell): ReviewFinding {
  return {
    label: cell.label,
    state: REVIEW_STATE[cell.state],
    text: cell.text,
    ...(cell.reason ? { reason: cell.reason } : {}),
    evidence: evidenceRefs(cell.evidence),
  };
}

function displayGroundedValue(value: unknown): string {
  if (Array.isArray(value)) return value.join(', ');
  if (typeof value === 'object' && value !== null) return JSON.stringify(value);
  return String(value);
}

export function findingFromGrounded<T>(
  label: string,
  field: GroundedField<T>,
): ReviewFinding {
  if (field.state === 'value') {
    return {
      label,
      state: 'Sourced',
      text: displayGroundedValue(field.value),
      evidence: evidenceRefs([field.evidence]),
    };
  }
  if (field.state === 'true_zero') {
    return {
      label,
      state: 'Measured zero',
      text: `Recorded: 0 — ${field.label}`,
      evidence: evidenceRefs([field.evidence]),
    };
  }
  if (field.state === 'degraded') {
    return {
      label,
      state: 'Degraded',
      text: `Degraded — ${field.reason}`,
      reason: field.reason,
      evidence: evidenceRefs(field.evidence),
    };
  }
  return {
    label,
    state: 'Unknown',
    text: `Unknown / Insufficient evidence — ${field.reason}`,
    reason: field.reason,
    evidence: evidenceRefs(field.attemptedEvidence ?? []),
  };
}

function overallState(findings: ReviewFinding[]): ReviewState {
  if (findings.some((finding) => finding.state === 'Degraded')) return 'Degraded';
  if (findings.some((finding) => finding.state === 'Unknown')) return 'Unknown';
  if (
    findings.length > 0 &&
    findings.every((finding) => finding.state === 'Measured zero')
  ) {
    return 'Measured zero';
  }
  return 'Sourced';
}

function card(
  id: SectionReviewCard['id'],
  title: string,
  cells: RenderedCell[],
  limitations: string[],
): SectionReviewCard {
  const provenance = cells.map(findingFromCell);
  const allEvidence = provenance.flatMap((finding) => finding.evidence);
  return {
    id,
    title,
    state: overallState(provenance),
    keyFindings: provenance.slice(0, 8),
    sources: [...new Set(allEvidence.map((item) => item.source))],
    retrievedAt: [...new Set(allEvidence.map((item) => item.retrievedAt))],
    limitations,
    provenance,
  };
}

function ratio(
  numerator: GroundedField<number>,
  denominator: GroundedField<number>,
): string | null {
  if (numerator.state !== 'value' || denominator.state !== 'value') return null;
  if (denominator.value <= 0) return null;
  return `${((numerator.value / denominator.value) * 100).toFixed(1)}% (${numerator.value.toLocaleString('en-US')} / ${denominator.value.toLocaleString('en-US')})`;
}

function displayedRowsFinding(result: Phase1ReviewSource): ReviewFinding {
  const displayed = Math.min(result.section11.suppliers.length, 25);
  const raw = result.section11.rawUeiCount;
  if (displayed > 0) {
    const source =
      raw.state === 'value' || raw.state === 'true_zero'
        ? [raw.evidence]
        : raw.state === 'degraded'
          ? raw.evidence
          : raw.attemptedEvidence ?? [];
    return {
      label: 'Displayed vendor rows',
      state: 'Sourced',
      text: String(displayed),
      evidence: evidenceRefs(source),
    };
  }
  if (raw.state === 'true_zero') {
    return {
      label: 'Displayed vendor rows',
      state: 'Measured zero',
      text: `Recorded: 0 — ${raw.label}`,
      evidence: evidenceRefs([raw.evidence]),
    };
  }
  return {
    label: 'Displayed vendor rows',
    state: raw.state === 'degraded' ? 'Degraded' : 'Unknown',
    text:
      raw.state === 'degraded'
        ? `Degraded — ${raw.reason}`
        : `Unknown / Insufficient evidence — ${
            raw.state === 'unknown' ? raw.reason : 'supplier population was not established'
          }`,
    evidence: evidenceRefs(
      raw.state === 'degraded'
        ? raw.evidence
        : raw.state === 'unknown'
          ? raw.attemptedEvidence ?? []
          : [],
    ),
  };
}

function groundedString(field: GroundedField<string> | undefined): string | null {
  if (!field) return null;
  return field.state === 'value' ? field.value : null;
}

function groundedAmountLabel(
  field: GroundedField<{ value: number; label: string }> | undefined,
): string | null {
  return awardAmountLabel(field);
}

function historyFromLiveResult(result: Phase1ReviewSource): Phase1ReviewSource['history'] {
  if (result.history) return result.history;
  const live = result as Phase1ReviewSource & {
    section9?: {
      awards?: Array<{
        contractNumber: GroundedField<string>;
        recipient: GroundedField<string>;
        awardingAgency: GroundedField<string>;
        awardingOffice?: string;
        awardType?: GroundedField<string>;
        amount?: GroundedField<{ value: number; label: string }>;
        periodOfPerformance?: GroundedField<string>;
        evidenceClass: EvidenceClass;
        description?: GroundedField<string>;
        relevance?: { basis: 'description' | 'code' | 'none'; label: string };
      }>;
      awardsFinding?: GroundedField<string>;
      predecessorEvidenceClass?: EvidenceClass;
      predecessor?: GroundedField<string>;
      predecessorCandidate?: { awardId?: unknown; piid?: unknown };
      retrievalManifests?: RetrievalManifest[];
      expansions?: ScopeExpansionRecord[];
      scope?: MarketScope;
      awardsRetrievalCap?: number;
      awardsMatchingTotal?: number;
      awardsMatchingTotalEstimated?: boolean;
    };
  };
  const section9 = live.section9;
  if (!section9) return undefined;
  const predecessorId =
    section9.predecessorCandidate && typeof section9.predecessorCandidate === 'object'
      ? (typeof section9.predecessorCandidate.awardId === 'string'
          ? section9.predecessorCandidate.awardId
          : typeof section9.predecessorCandidate.piid === 'string'
            ? section9.predecessorCandidate.piid
            : null)
      : null;
  return {
    awards: (section9.awards ?? []).map((row) => ({
      contractNumber: groundedString(row.contractNumber),
      recipient: groundedString(row.recipient),
      awardingAgency: groundedString(row.awardingAgency),
      awardingOffice: row.awardingOffice ?? null,
      title: groundedString(row.awardType),
      amountLabel: groundedAmountLabel(row.amount),
      period: groundedString(row.periodOfPerformance),
      awardType: groundedString(row.awardType),
      evidenceClass: row.evidenceClass,
      description: groundedString(row.description),
      relevanceBasis: row.relevance?.basis ?? null,
      relevanceLabel: row.relevance?.label ?? null,
    })),
    awardsFinding: section9.awardsFinding,
    predecessorEvidenceClass: section9.predecessorEvidenceClass ?? null,
    predecessorId,
    predecessorText: groundedString(section9.predecessor),
    awardsRetrievalCap: section9.awardsRetrievalCap ?? null,
    awardsMatchingTotal: section9.awardsMatchingTotal ?? null,
    awardsMatchingTotalEstimated: section9.awardsMatchingTotalEstimated === true,
  };
}

function supplierScopeFromLiveResult(
  result: Phase1ReviewSource,
): Phase1ReviewSource['supplierScope'] {
  if (result.supplierScope) return result.supplierScope;
  const live = result as Phase1ReviewSource & {
    section11?: { scopeLabel?: string; evidenceClass?: EvidenceClass };
  };
  if (!live.section11?.scopeLabel || !live.section11.evidenceClass) return undefined;
  return {
    scopeLabel: live.section11.scopeLabel,
    evidenceClass: live.section11.evidenceClass,
  };
}

function methodologyFromLiveResult(
  result: Phase1ReviewSource,
): Phase1ReviewSource['methodology'] {
  if (result.methodology) return result.methodology;
  const live = result as Phase1ReviewSource & {
    marketScope?: MarketScope;
    retrievalManifests?: RetrievalManifest[];
    scopeExpansions?: ScopeExpansionRecord[];
    section9?: {
      scope?: MarketScope;
      retrievalManifests?: RetrievalManifest[];
      expansions?: ScopeExpansionRecord[];
    };
  };
  return {
    marketScope: live.marketScope ?? live.section9?.scope ?? null,
    retrievalManifests: live.retrievalManifests ?? live.section9?.retrievalManifests ?? [],
    scopeExpansions: live.scopeExpansions ?? live.section9?.expansions ?? [],
  };
}

export function createPhase1ReviewDto(result: Phase1ReviewSource): Phase1ReviewDto {
  const sectionCells = (id: string) =>
    result.cells.filter((cell) => cell.label.startsWith(`§${id} `));
  const s11 = result.section11;
  const s12 = result.section12;
  const pricingFinding = findingFromGrounded(
    'Supporting pricing evidence',
    result.section15.pricingEvidence,
  );
  const history = historyFromLiveResult(result);
  const supplierScope = supplierScopeFromLiveResult(result);
  const methodology = methodologyFromLiveResult(result) ?? {
    marketScope: null,
    retrievalManifests: [],
    scopeExpansions: [],
  };
  const evidenceBuckets = buildEvidenceBuckets({
    awards: history?.awards,
    awardsFinding: history?.awardsFinding,
    predecessorEvidenceClass: history?.predecessorEvidenceClass,
    predecessorId: history?.predecessorId,
    predecessorText: history?.predecessorText,
    supplierScopeLabel: supplierScope?.scopeLabel,
    supplierEvidenceClass: supplierScope?.evidenceClass,
    officeQueried: Boolean(extractDodaac(result.requirement.normalized.office)),
  });
  const buyerAwardCount = evidenceBuckets.buyerHistory.rows.length;
  const awardsFindingState = history?.awardsFinding?.state;
  const buyerHistoryUnknown = awardsFindingState === 'unknown' || awardsFindingState === 'degraded';
  const decision = buildDecisionBrief({
    determination: s12.determination,
    recommendation: s12.recommendation,
    // No rows on an UNKNOWN finding is "not established", never "returned no in-scope awards" (MRR audit M4).
    buyerAwardCount: buyerHistoryUnknown && buyerAwardCount === 0 ? null : buyerAwardCount,
    buyerAwardRetrievalCap: history?.awardsRetrievalCap ?? null,
    buyerAwardMatchingTotal: history?.awardsMatchingTotal ?? null,
    buyerAwardMatchingTotalEstimated: history?.awardsMatchingTotalEstimated === true,
    buyerHistoryEmpty: buyerAwardCount === 0,
    buyerHistoryUnknown,
    installationContextPresent: evidenceBuckets.installationContext.rows.length > 0,
    predecessorEvidenceClass: history?.predecessorEvidenceClass,
    supplierScopeLabel: supplierScope?.scopeLabel,
    supplierEvidenceClass: supplierScope?.evidenceClass,
    naicsMissing: s11.notRun === 'missing_naics',
    buyerRelevance: countRelevance(evidenceBuckets.buyerHistory.rows.map((row) => ({
      basis: row.relevanceBasis,
      hasDescription: Boolean(row.description && row.description.trim()),
    }))),
    buyerOfficeQueried: Boolean(extractDodaac(result.requirement.normalized.office)),
    supplierSummary: s11.funnel?.ran ? s11.funnel.summary : null,
    pricingUnknown: result.section15.pricingEvidence.state === 'unknown',
    pricingDegraded: result.section15.pricingEvidence.state === 'degraded',
  });

  return {
    runId: result.runId,
    intakeHash: result.intakeHash,
    generatedAt: result.generatedAt,
    prototypeBanner: WORKSPACE_PROTOTYPE_BANNER,
    requirement: result.requirement.normalized,
    normalizationNotes: result.requirement.notes,
    sections: [
      card('5', '§5 Taxonomy', sectionCells('5'), []),
      card('9', '§9 Procurement History', sectionCells('9'), []),
      card('11', '§11 Potential Suppliers', sectionCells('11'), s11.limitations),
      card(
        '12',
        '§12 Small Business / Rule of Two',
        sectionCells('12'),
        s12.limitations,
      ),
      card(
        '15',
        '§15 Market Intelligence',
        sectionCells('15'),
        result.section15.limitations,
      ),
    ],
    suppliers: {
      eligiblePopulation: findingFromGrounded(
        'Eligible population',
        s11.eligiblePopulation,
      ),
      matchingUeis: findingFromGrounded('Matching UEIs', s11.rawUeiCount),
      boundedSampleReturned: findingFromGrounded(
        'Bounded sample returned',
        s11.boundedSampleReturned,
      ),
      capableActiveUeis: findingFromGrounded(
        'Capable/active after tier filtering',
        s11.capableActiveCount,
      ),
      evaluatedUeis: findingFromGrounded(
        'Submitted for family resolution',
        s11.evaluatedUeiCount,
      ),
      resolvedCorporateFamilies: findingFromGrounded(
        'Resolved corporate families',
        s11.deduplicatedFamilyCount,
      ),
      ambiguousOrUnresolvedParents: findingFromGrounded(
        'Ambiguous/unresolved parents',
        s11.ambiguousParentCount,
      ),
      displayedVendorRows: displayedRowsFinding(result),
      matchingCoverageRatio: ratio(s11.rawUeiCount, s11.eligiblePopulation),
      familyResolutionCoverageRatio: ratio(
        s11.evaluatedUeiCount,
        s11.rawUeiCount,
      ),
      sampleToMatchingRatio: ratio(s11.boundedSampleReturned, s11.rawUeiCount),
      exclusionNote:
        s11.boundedSampleReturned.state === 'value'
        && s11.capableActiveCount.state === 'value'
        && s11.excludedBeforeFamilyResolution.state === 'value'
          ? `${s11.boundedSampleReturned.value} suppliers sampled; ${s11.capableActiveCount.value} met the capable/active evaluation gate; ${s11.excludedBeforeFamilyResolution.value} were excluded before corporate-family resolution.`
          : null,
      completenessWarning:
        'Each count below is taken from a different population, and each percentage names its denominator. None of them is a complete census of the market.',
      funnel: s11.funnel ?? null,
    },
    ruleOfTwo: {
      determination: findingFromGrounded(
        'Rule-of-Two determination',
        s12.determination,
      ),
      recommendation: findingFromGrounded(
        'Set-aside recommendation',
        s12.recommendation,
      ),
      evidenceBoundary:
        'A Rule-of-Two conclusion is supportable only from at least two distinct parent-deduplicated capable small businesses with established size evidence and complete enough coverage. Incomplete samples or missing business-size evidence remain Unknown / Insufficient.',
    },
    pricing: {
      label: 'Supporting pricing evidence — not a government estimate',
      isGovernmentEstimate: false,
      finding: pricingFinding,
    },
    summary: {
      mindyCompleted: [
        '§5 Taxonomy',
        '§9 Procurement History',
        '§11 Potential Suppliers',
        '§12 Small Business / Rule of Two evidence',
        '§15 Market Intelligence',
        'Market research report, sourced evidence appendix and evidence file',
      ],
      koMustComplete: [
        'All Phase 2 sections and acquisition-specific context',
        'Independent Government Estimate',
        'Commerciality and mandatory-source determinations',
        'Final conclusions, recommendations, certifications, and signatures',
        'Human verification of source limitations and supplier-size evidence',
      ],
    },
    decision,
    evidenceBuckets,
    methodology: {
      marketScope: methodology.marketScope ?? null,
      retrievalManifests: methodology.retrievalManifests ?? [],
      scopeExpansions: methodology.scopeExpansions ?? [],
    },
    downloads: [
      {
        kind: 'mrr',
        label: 'Market research report (.docx)',
        href: `/api/app/market-research/download?id=${encodeURIComponent(result.runId)}&kind=mrr`,
      },
      {
        kind: 'appendix',
        label: 'Sourced evidence appendix (.docx)',
        href: `/api/app/market-research/download?id=${encodeURIComponent(result.runId)}&kind=appendix`,
      },
      {
        kind: 'evidence',
        label: 'Evidence file (.json)',
        href: `/api/app/market-research/download?id=${encodeURIComponent(result.runId)}&kind=evidence`,
      },
    ],
  };
}
