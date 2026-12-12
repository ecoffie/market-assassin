/**
 * The Market Research Determination memo — one model, three renderers.
 *
 * PRD: tasks/PRD-market-research-workspace.md §6 Step 6 (P5).
 *
 * WHY A MODEL: the memo previously existed only as .docx-building code, so the
 * document's CONTENT and its Word FORMATTING were the same statements. Adding
 * a PDF renderer against that would have meant writing every sentence twice —
 * and two copies of a compliance document drift, which is how a memo ends up
 * asserting one thing in Word and another in PDF. The facts live here once;
 * `route.ts` renders them to .docx and `memo-html.ts` to HTML → PDF.
 *
 * THE HONESTY CONTRACT (identical to the on-screen rule): every value is a real
 * measurement or an explicit null. A section whose source query failed is
 * OMITTED with a stated reason rather than rendered empty — a filable
 * determination must never imply "we looked and found nothing" when the truth
 * is "the lookup failed".
 */

import { RULE_OF_TWO_EXCLUSION_LABEL, type MarketResearchResult, type RuleOfTwoExclusion, type ScoredEntity } from '@/lib/gov-buyer/market-research';
import { measuredCapableDepth } from '@/lib/gov-buyer/capable-depth';
import type { AcquisitionContext } from '@/lib/gov-buyer/acquisition-context';
import type { CompetitionDepth } from '@/lib/analytics/competition-depth';

export const TIER_LABEL: Record<string, string> = {
  active_performer: 'Active Performer',
  capable: 'Capable',
  emerging: 'Emerging',
  registered_only: 'Registered Only',
};

/**
 * §3's reconciliation line (Reviewer A on #2859): the tier tallies include capable-tier firms that are NOT counted
 * (size for the NAICS, certification), so say how many count and why the rest do not, next to the tallies.
 */
export function ruleOfTwoCountLine(r: Pick<MarketResearchResult, 'capableDepth' | 'ruleOfTwoExclusions' | 'query' | 'dataDegraded'>): string {
  const depth = measuredCapableDepth(r);
  if (depth === null) return 'Counted toward the Rule of Two: not measured (award history unavailable).';
  const ex = r.ruleOfTwoExclusions;
  const parts = ex
    ? (Object.keys(RULE_OF_TWO_EXCLUSION_LABEL) as RuleOfTwoExclusion[])
        .filter((k) => (ex[k] ?? 0) > 0)
        .map((k) => `${ex[k]} ${RULE_OF_TWO_EXCLUSION_LABEL[k]}`)
    : [];
  return `Counted toward the Rule of Two: ${depth} (capable tier, small for NAICS ${r.query.naics}` +
    `${r.query.setAside && !/^(small business|sba|sb|small)$/i.test(r.query.setAside) ? `, ${r.query.setAside} certification not known to be expired` : ''}).` +
    (parts.length ? ` Not counted: ${parts.join('; ')}.` : '');
}

/** The per-firm Rule-of-Two cell: Counted, Not counted (reason), or — for firms outside the capable tiers. */
export function ruleOfTwoCell(b: Pick<ScoredEntity, 'countsTowardRuleOfTwo' | 'ruleOfTwoExclusion'>): string {
  if (b.countsTowardRuleOfTwo) return 'Counted';
  if (b.ruleOfTwoExclusion) return `Not counted: ${RULE_OF_TWO_EXCLUSION_LABEL[b.ruleOfTwoExclusion]}`;
  return '—';
}

export function usd(n: number | null): string {
  if (n === null || n === undefined) return 'Not measured';
  if (!n) return '$0';
  return '$' + Math.round(n).toLocaleString('en-US');
}

/** Requirement fields a CO types on the planning form; all optional but the memo carries them. */
export interface RequirementInput {
  title?: string;
  agency?: string;
  office?: string;
  naics: string;
  psc?: string;
  keyword?: string;
  estimatedValue?: string;
  pop?: string;
  description?: string;
  state?: string;
  setAside?: string;
}

export interface MemoSection {
  heading: string;
  /** Plain paragraphs. */
  paragraphs: string[];
  /** Optional bolded lead statement (the finding). */
  lead?: string;
  /** Optional simple table. */
  table?: { headers: string[]; rows: string[][]; caption?: string };
  /** Rendered smaller, as footnote-weight text. */
  footnotes?: string[];
}

export interface MemoModel {
  title: string;
  subtitle: string;
  preparedBy: string;
  datePrepared: string;
  scope: string;
  dataSources: string;
  sections: MemoSection[];
  closing: string;
  fileBase: string;
}

/** The requirement block — only fields the CO actually filled. */
function requirementLines(req: RequirementInput): string[] {
  const out: string[] = [];
  if (req.title) out.push(`Requirement: ${req.title}`);
  if (req.description) out.push(`Description: ${req.description}`);
  if (req.agency) out.push(`Requiring agency: ${req.agency}`);
  if (req.office) out.push(`Contracting office: ${req.office}`);
  out.push(`NAICS: ${req.naics}`);
  if (req.psc) out.push(`PSC: ${req.psc}`);
  if (req.keyword) out.push(`Keyword scope: ${req.keyword}`);
  if (req.estimatedValue) out.push(`Estimated value: ${req.estimatedValue}`);
  if (req.pop) out.push(`Period of performance: ${req.pop}`);
  out.push(`Place of performance: ${req.state ? req.state.toUpperCase() : 'nationwide'}`);
  out.push(`Set-aside scope analyzed: ${req.setAside || 'all small businesses'}`);
  return out;
}

/**
 * Assemble the memo. `ctx` is optional: when the acquisition-context read
 * failed or was not requested, the history/signals sections are omitted with a
 * stated reason instead of appearing empty.
 */
/**
 * The Procurement History lead (gov-buyer audit 2026-11-30 #6). The query reads ACTIVE contracts (still in their period
 * of performance), so they are never called "prior". When the matching total exceeds the rows read, the incumbent count
 * and combined ceiling describe the rows read, and say so, instead of sitting beside the total as if they covered it.
 */
export function historyLead(h: Pick<AcquisitionContext['history'], 'totalMatching' | 'distinctIncumbents' | 'totalValue' | 'aggregateBasis'>): string {
  const n = h.totalMatching;
  const head = `${n.toLocaleString()} active contract${n === 1 ? '' : 's'} (still in their period of performance) matching this scope ${n === 1 ? 'was' : 'were'} identified in the federal award record.`;
  const inc = `${h.distinctIncumbents.toLocaleString()} distinct incumbent${h.distinctIncumbents === 1 ? '' : 's'}`;
  if (h.aggregateBasis && !h.aggregateBasis.complete) {
    const r = h.aggregateBasis.rowsRead;
    return `${head} The ${r.toLocaleString()} ending soonest were read for this memo: they are held by ${inc}` +
      (h.totalValue !== null ? `, with a combined ceiling of ${usd(h.totalValue)}` : '') +
      `. These figures cover those ${r.toLocaleString()} contracts, not all ${n.toLocaleString()}.`;
  }
  return `${head} They are held by ${inc}.` + (h.totalValue !== null ? ` Combined ceiling value: ${usd(h.totalValue)}.` : '');
}

/**
 * The Finding's lead, driven by the engine's three-valued ruleOfTwoDetermination, never the deprecated boolean
 * (gov-buyer audit 2026-11-30 #1): `ruleOfTwoMet` is null when the award-history lookup degraded and false when the
 * evaluation was partial, and both used to print "Rule of Two is NOT MET" in a memo a contracting officer files.
 * The count is capableDepth (active + capable), the basis of the determination; emerging firms are named separately.
 */
export function findingLead(r: Pick<MarketResearchResult, 'capableDepth' | 'marketDepth' | 'ruleOfTwoDetermination' | 'dataDegraded' | 'sampleCoverage' | 'sizeStatusCoverage' | 'smallStatusException' | 'eligiblePopulation'>): string {
  // A DEGRADED lookup assessed nobody's capability: every firm fell to "registered only" for lack of evidence, so a
  // capable count of 0 and an "emerging, without proven performance" split are UNKNOWN, not findings (rule 5). Lead
  // with the registered population (SAM registration, independent of award history) and no capability numbers.
  if (r.dataDegraded && r.ruleOfTwoDetermination !== 'met') {
    const pop = r.eligiblePopulation;
    const registered = typeof pop === 'number'
      ? `SAM lists ${pop} active registered small business${pop === 1 ? '' : 'es'} eligible for this requirement; their award history (capability) could not be assessed because the award-history lookup was unavailable.`
      : 'The award history (capability) of the registered small businesses for this requirement could not be assessed because the award-history lookup was unavailable.';
    return `${registered} The Rule of Two is UNDETERMINED. This is not a finding that fewer than two capable small businesses exist. Re-run the analysis or extend market research (sources sought / RFI) before making a set-aside decision.`;
  }
  const n = r.capableDepth;
  const emerging = Math.max(0, r.marketDepth - r.capableDepth);
  const found = `Market research identified ${n} small business${n === 1 ? '' : 'es'} with demonstrated capability (recent relevant award history) for this requirement`
    + (emerging > 0 ? `, plus ${emerging} emerging firm${emerging === 1 ? '' : 's'} with limited or no award history in this NAICS that ${emerging === 1 ? 'does' : 'do'} not count toward the Rule of Two` : '')
    + '.';
  if (r.ruleOfTwoDetermination === 'met') {
    return `${found} Based on this analysis, the Rule of Two is MET — there is a reasonable expectation of receiving offers from two or more responsible small business concerns at fair market prices.`;
  }
  if (r.ruleOfTwoDetermination === 'not_met') {
    return `${found} Every eligible firm was evaluated. Based on this analysis, the Rule of Two is NOT MET — there is not a reasonable expectation of receiving offers from two or more responsible small business concerns at fair market prices.`;
  }
  const reasons: string[] = [];
  if (r.sampleCoverage === null || r.sampleCoverage === undefined || r.sampleCoverage < 1) reasons.push('not every eligible firm could be evaluated');
  if ((r.smallStatusException ?? 0) > 0 || (r.sizeStatusCoverage ?? 1) < 1) reasons.push("some firms' size status for this NAICS is an SBA exception or not stated");
  if (!reasons.length) reasons.push('the evidence is incomplete');
  return `${found} The Rule of Two is UNDETERMINED: ${reasons.join('; ')}. This is not a finding that fewer than two capable small businesses exist. Re-run the analysis or extend market research (sources sought / RFI) before making a set-aside decision.`;
}

export function buildMemoModel(input: {
  research: MarketResearchResult;
  ctx: AcquisitionContext | null;
  req: RequirementInput;
  preparedBy: string;
  includeEmerging: boolean;
  /** OBS-009 competition depth, scoped to this requirement. Null when not measured. */
  competition?: CompetitionDepth | null;
  /** Clock for "Date prepared" (tests). */
  now?: Date;
}): MemoModel {
  const { research: r, ctx, req, preparedBy, includeEmerging } = input;
  const competition = input.competition ?? null;
  // The date the memo is prepared, never the data's sync date (no data-freshness dates in customer output).
  const today = input.now ?? new Date();

  const scope = [
    `NAICS ${req.naics}`,
    req.agency ? `agency: ${req.agency}` : null,
    req.state ? `place of performance: ${req.state.toUpperCase()}` : 'nationwide',
    req.setAside ? `set-aside: ${req.setAside}` : 'all small businesses',
  ].filter(Boolean).join(' · ');

  const sections: MemoSection[] = [];

  // 1 — Requirement
  sections.push({
    heading: '1. Requirement',
    paragraphs: requirementLines(req),
  });

  // 2 — Finding (the determination)
  sections.push({
    heading: '2. Finding',
    lead: findingLead(r),
    paragraphs: [],
  });

  // 3 — Supplier market by tier
  sections.push({
    heading: '3. Market Depth by Capability Tier',
    paragraphs: [
      `Active Performer (won relevant work recently): ${r.counts.active_performer}`,
      `Capable (registered, qualified, some history): ${r.counts.capable}`,
      `Emerging (registered; limited or no award history in this NAICS): ${r.counts.emerging}`,
      ruleOfTwoCountLine(r),
      `Registered Only (registered, no relevant award history — shown for completeness, excluded from the depth count): ${r.registeredOnlyCount}`,
      `The market-depth count above ${includeEmerging ? 'includes' : 'excludes'} Emerging firms. ` +
      `Emerging firms are qualified, registered small businesses building past performance; they are ` +
      `surfaced deliberately so capable new entrants are not overlooked in capacity-building decisions.`,
    ],
  });

  // 4 — Identified businesses
  const listed = r.businesses.slice(0, 50);
  sections.push({
    heading: `4. Identified Businesses (top ${listed.length} by capability)`,
    paragraphs: [],
    table: {
      headers: ['Business', 'State', 'Tier', 'Rule of Two', '5yr Federal $', 'Awards', 'Certifications'],
      rows: listed.map((b: ScoredEntity) => [
        b.legalBusinessName,
        b.state || '—',
        TIER_LABEL[b.tier] || b.tier,
        ruleOfTwoCell(b),
        // A firm with no award history shows "—", never $0; unknown activity (degraded lookup) says so.
        b.awardCount == null ? 'Unknown' : b.awardCount > 0 && b.totalObligated != null ? usd(b.totalObligated) : '—',
        b.awardCount == null ? 'Unknown' : b.awardCount ? String(b.awardCount) : '—',
        b.certifications.join(', ') || '—',
      ]),
      caption: r.businesses.length > 50
        ? `(${r.businesses.length} total qualified firms identified; top 50 listed.)`
        : undefined,
    },
  });

  // 5 — Procurement history
  if (!ctx) {
    sections.push({
      heading: '5. Procurement History',
      paragraphs: ['Not included: the procurement-history lookup was not performed for this determination.'],
    });
  } else if (!ctx.history.measured) {
    sections.push({
      heading: '5. Procurement History',
      paragraphs: [
        `Not measured. ${ctx.history.note || 'The award-record query did not complete.'} ` +
        'This section is omitted rather than reported as zero, because a failed lookup and an ' +
        'empty market are different findings.',
      ],
    });
  } else if (ctx.history.contracts.length === 0) {
    sections.push({
      heading: '5. Procurement History',
      paragraphs: [
        'No contracts still in their period of performance were identified in the award record for this ' +
        'scope. This is a measured result. It may indicate a new requirement, or a scope narrower than ' +
        'the award record captures.',
      ],
    });
  } else {
    const h = ctx.history;
    sections.push({
      heading: '5. Procurement History',
      paragraphs: [historyLead(h)],
      table: {
        headers: ['Incumbent', 'Work', 'Ceiling', 'Contract Ends', 'Set-Aside'],
        rows: h.contracts.slice(0, 25).map((c) => [
          c.incumbent,
          c.pscDescription || '—',
          c.value !== null ? usd(c.value) : '—',
          c.periodEnd || '—',
          // NULL means unknown, NOT unrestricted.
          c.setAside || 'Not recorded',
        ]),
      },
      footnotes: [
        'Contract end dates are the current period-of-performance end in the award record. No recompete ' +
        'or solicitation date is estimated from them.',
        `Set-aside is recorded on ${h.setAsideCoverage.withSetAside} of ${h.setAsideCoverage.total} ` +
        `${h.aggregateBasis?.complete === false ? 'rows read' : 'matched rows'}. "Not recorded" means the award record does not carry a set-aside value for that ` +
        'contract — it does not mean the contract was unrestricted.',
        ...(h.note ? [h.note] : []),
      ],
    });
  }

  // 5b — Competition (OBS-009, Beta)
  if (competition && competition.grounded) {
    sections.push({
      heading: '6. Competition Assessment',
      paragraphs: [
        `Awards in this market attract an average of ${competition.avgBidders} offers ` +
        `(median ${competition.medianBidders}). ${competition.singleBidCount} of ` +
        `${competition.sampledWithData} sampled awards received a single offer — a ` +
        `single-bid rate of ${competition.singleBidPct}%.`,
        ...((competition.singleBidPct ?? 0) >= 40
          ? ['A single-bid rate at this level indicates work that is being awarded but not ' +
             'contested. It is a signal that additional suppliers, earlier outreach, or revised ' +
             'requirements may improve price and access. It is not, by itself, evidence of a ' +
             'deficiency in any individual acquisition.']
          : []),
      ],
      footnotes: [
        competition.note,
        'Competition depth is published as Observatory metric OBS-009 (Beta): computed from a ' +
        'recent sample of the buyer’s awards, not the complete award history. Indefinite-delivery ' +
        'vehicles and simplified acquisitions carry no offer count and are excluded from the ' +
        'calculation rather than counted as zero.',
      ],
    });
  } else if (competition) {
    sections.push({
      heading: '6. Competition Assessment',
      paragraphs: [`Not measured. ${competition.note}`],
    });
  }

  // 6 — Market signals
  if (!ctx) {
    sections.push({
      heading: '7. Market Signals',
      paragraphs: ['Not included: the market-signals lookup was not performed for this determination.'],
    });
  } else {
    const s = ctx.signals;
    const paras: string[] = [];
    if (s.upcomingRecompetes !== null) {
      paras.push(
        `${s.upcomingRecompetes} contract${s.upcomingRecompetes === 1 ? '' : 's'} in this scope ` +
        `reach${s.upcomingRecompetes === 1 ? 'es' : ''} the end of ${s.upcomingRecompetes === 1 ? 'its' : 'their'} current period of ` +
        `performance within the next ${s.horizonMonths} months.`,
      );
    } else {
      paras.push('Contracts ending in the horizon: not measured.');
    }
    if (s.events.length > 0) {
      paras.push(
        `${s.samCount} engagement event${s.samCount === 1 ? '' : 's'} (industry days, sources sought, ` +
        'and requests for information) are posted for this agency within the look-ahead window.',
      );
    } else if (s.note) {
      paras.push(s.note);
    }

    sections.push({
      heading: '7. Market Signals',
      paragraphs: paras,
      table: s.events.length > 0 ? {
        headers: ['Type', 'Event', 'Date', 'Office'],
        rows: s.events.slice(0, 15).map((e) => [
          (e.event_type || 'event').replace(/_/g, ' '),
          e.title,
          e.event_date || 'Date TBD',
          e.matched_office || '—',
        ]),
      } : undefined,
      footnotes: [
        'Engagement events are grounded SAM.gov postings only. No inferred or AI-discovered events ' +
        'are included in this determination.',
      ],
    });
  }

  // 7 — Methodology & caveats
  sections.push({
    heading: '8. Methodology & Caveats',
    paragraphs: [],
    footnotes: [
      ...r.caveats,
      'Capability tiers are derived from federal award history (USASpending): recency, volume, ' +
      'frequency, agency breadth, and relevance to the target NAICS. "Active Performer" indicates ' +
      'recent relevant awards; "Registered Only" indicates a current SAM registration with no ' +
      'relevant award history.',
      'Where a value could not be measured, this determination states "Not measured" rather than ' +
      'reporting zero. An unmeasured value and a measured zero are different findings and are not ' +
      'presented interchangeably.',
    ],
  });

  const fileBase = `Market_Research_${req.naics}` +
    (req.state ? `_${req.state.toUpperCase()}` : '') +
    (req.setAside ? `_${req.setAside.replace(/[^a-z0-9]/gi, '')}` : '');

  return {
    title: 'MARKET RESEARCH DETERMINATION',
    subtitle: 'Small Business Market Depth — Set-Aside Analysis',
    preparedBy,
    datePrepared: today.toLocaleDateString('en-US', { year: 'numeric', month: 'long', day: 'numeric' }),
    scope,
    dataSources:
      'SAM.gov entity registrations, USASpending.gov award history, and the federal award record.',
    sections,
    closing:
      'This determination was generated to support acquisition planning. The contracting officer ' +
      'remains responsible for the final set-aside decision and any required verification of ' +
      'socioeconomic status.',
    fileBase,
  };
}
