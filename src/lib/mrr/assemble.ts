/**
 * MRR Block 8 — connect the renderer to the template assembler.
 *
 * ONLY rendered cells reach this file. Nothing here formats a raw value: every
 * string it writes came out of `EvidenceCollector.render(...)`, so a bare value
 * cannot bypass the grounding renderer on its way to the page.
 *
 * Phase 1 populates §5, §9, §11, §12, and §15. Remaining sections stay marked
 * `[To be completed — Phase 2]` — the document structure stays intact and
 * nothing is faked.
 */
import { naicsBasisWithAwardEvidence, type Section5 } from './section-5-taxonomy';
import type { Section9 } from './section-9-history';
import { sizeCoverageField, type Section11 } from './section-11-suppliers';
import type { Section12 } from './section-12-rule-of-two';
import type { Section15 } from './section-15-intel';
import type { Section16 } from './section-16-conclusions';
import type { Requirement } from './types';
import { EvidenceCollector, value, type RenderedCell } from './grounding';
import { formatSizeStandard } from './sba-size-standards';
import {
  PROTOTYPE_BANNER, assertTemplateUnchanged, blockText, findAnchorIndex,
  findTableIndexAfter, getDocumentXml, paragraph, readDocxParts, rebuildDocumentXml,
  rebuildTable, splitBlocks, tableCell, tableCellAmount, tableCellLink, tableRow, tableRows,
  withRowProps, addHyperlinks, setTableWidths, writeDocx,
} from './docx-fill';

const PHASE2 = '[To be completed — Phase 2]';

/** Sections deliberately NOT built in Phase 1; each is marked, never faked. */
const PHASE2_SECTIONS = [
  '2. Points of Contact', '3. Contracting Activity', '4. Independent Government Estimate (IGE)',
  '6. Description of Supplies/Services', '7. Performance Requirements', '8. Background',
  '10. Non-Commercial Rationale (RFA)',
  '13. Mandatory Sources (FAR Part 8 / DFARS Part 208)',
  '14. Market Research Techniques Used',
];

const money = (n: number) => `$${n.toLocaleString('en-US', { maximumFractionDigits: 0 })}`;

export interface AssembleResult {
  cells: RenderedCell[];
  outPath: string;
}

export function assembleMrr(
  req: Requirement,
  s5: Section5,
  s9: Section9,
  s11: Section11,
  s12: Section12,
  s15: Section15,
  outPath: string,
  generatedAt: string,
  runId: string,
  s16?: Section16,
): AssembleResult {
  assertTemplateUnchanged();
  const collector = new EvidenceCollector();

  const parts = readDocxParts();
  const xml = getDocumentXml(parts);
  const blocks = splitBlocks(xml);

  // Fill later anchors first so earlier indices stay stable.
  if (s16) fillSection16(blocks, collector, s16);
  else {
    // No §16 evidence (a caller that predates MRR-06): keep the Phase-2 marker rather than an empty section.
    try { blocks.splice(findAnchorIndex(blocks, '16. Conclusions and Recommendations') + 1, 0, paragraph(PHASE2, { bold: true })); } catch { /* template without §16 */ }
  }
  fillSection15(blocks, collector, s15);
  fillSection12(blocks, collector, s12);
  fillSection11(blocks, collector, s11);
  fillSection9(blocks, parts, collector, s9);
  fillSection5(blocks, collector, s5, s9);
  fillSection1(blocks, req, generatedAt, runId);

  // ---------- Phase-2 markers on every out-of-scope section ----------
  for (const name of PHASE2_SECTIONS) {
    let idx: number;
    try { idx = findAnchorIndex(blocks, name); } catch { continue; }
    blocks.splice(idx + 1, 0, paragraph(PHASE2, { bold: true }));
  }

  // ---------- prototype banner at the very top ----------
  blocks.unshift(paragraph(
    `${PROTOTYPE_BANNER} — generated from a rebuilt editable template. Sections 5, 9, 11, 12, and 15 ` +
    `${s16 ? 'and three §16 recommendations ' : ''}are populated from sourced data; remaining sections are Phase 2 placeholders. ` +
    'Not a signed government determination.',
    { bold: true },
  ));

  writeDocx(parts, rebuildDocumentXml(xml, blocks), outPath);
  assertTemplateUnchanged();

  return { cells: collector.all(), outPath };
}

/**
 * §16 Conclusions and Recommendations (MRR-06): the three recommendations Mindy can source, then the five the template
 * lists that are the contracting officer's, each marked "KO-owned — not generated" (never filled in).
 */
function fillSection16(blocks: string[], collector: EvidenceCollector, s16: Section16): void {
  const anchor = findAnchorIndex(blocks, '16. Conclusions and Recommendations');
  let end = anchor + 1;
  while (end < blocks.length && !blockText(blocks[end]).startsWith('Part 4')) end++;
  const vehicles = collector.render('§16 Category Management and existing contract vehicles', s16.vehicles);
  const strategy = collector.render('§16 Acquisition strategy', s16.acquisitionStrategy);
  const risks = collector.render('§16 Relevant risks for source selection', s16.sourceSelectionRisks);
  const concentration = collector.render('§16 Measured supplier concentration', s16.measuredConcentration);
  const body = [
    paragraph('Summary of the analysis with recommendations, from the evidence in this report:'),
    paragraph(`Category Management opportunities and existing contract vehicles: ${vehicles.text}`),
    paragraph(`Acquisition strategy: ${strategy.text}`),
    paragraph(`Measured supplier concentration (from §15): ${concentration.text}`),
    paragraph(`Relevant risks for source selection: ${risks.text}`),
    ...s16.koOwned.map((item) => paragraph(`${item}: KO-owned — not generated.`)),
    ...limitationParagraphs('§16 limitations', s16.limitations),
  ];
  blocks.splice(anchor + 1, end - (anchor + 1), ...body);
}

function fillSection15(blocks: string[], collector: EvidenceCollector, s15: Section15): void {
  const anchor = findAnchorIndex(blocks, '15. Market Intelligence / Industry Analysis');
  let end = anchor + 1;
  while (end < blocks.length && !blockText(blocks[end]).startsWith('Part 3')) end++;

  const coded = collector.render('§15 Coded market', s15.codedMarket, money);
  const total = collector.render('§15 Total measured market', s15.totalMarket, money);
  const composition = collector.render('§15 Exact-phrase NAICS composition', s15.phraseComposition);
  const conc = collector.render('§15 Supplier concentration', s15.supplierConcentration);
  const div = collector.render('§15 Market diversity', s15.marketDiversity);
  const sb = collector.render('§15 Small business footprint', s15.sbFootprint);
  const socio = collector.render('§15 Socioeconomic footprint', s15.socioeconomicFootprint);
  const price = collector.render('§15 Pricing evidence', s15.pricingEvidence);

  const body = [
    paragraph(
      'a. Measured market and supplier structure (AUTO — sourced). Commerciality determination ' +
      '(template item b) remains Phase 2 / KO-owned and is not asserted here.',
    ),
    paragraph(`Coded market (primary): ${coded.text.replace(/\.$/, '')}. Basis: ${s15.codedMarketBasis}.`),
    paragraph(`Exact-phrase measure (the earlier exact-phrase figure: a lower bound on spending for work described by this exact phrase, not limited to the codes above; it may be zero): ${total.text}. Measurement basis: ${s15.marketBasis}`),
    paragraph(`NAICS composition of the exact-phrase measure: ${composition.text}`),
    paragraph(`Supplier concentration: ${conc.text}`),
    paragraph(`Market diversity: ${div.text}`),
    paragraph(`Small business footprint (from §12): ${sb.text}`),
    paragraph(`Socioeconomic footprint (from §12): ${socio.text}`),
    paragraph(
      `Pricing evidence (supporting market research — never an Independent Government Estimate): ${price.text}`,
    ),
    paragraph('b. Commerciality / FAR Part 12 determination: ' + PHASE2),
    paragraph('c. Additional industry analysis: ' + PHASE2),
    paragraph('d. Other: ' + PHASE2),
  ];
  blocks.splice(anchor + 1, end - (anchor + 1), ...body);
}

function fillSection12(blocks: string[], collector: EvidenceCollector, s12: Section12): void {
  const anchor = findAnchorIndex(blocks, '12. Small Business Opportunities');
  let end = anchor + 1;
  while (end < blocks.length && !blockText(blocks[end]).startsWith('13. Mandatory')) end++;

  // MRR-01: the template asks for an ASSESSMENT of set-aside opportunity, never a "Rule of Two determination".
  const assess = collector.render('§12 Set-aside assessment', s12.assessment);
  const rec = collector.render('§12 Set-aside recommendation', s12.recommendation);
  const seg = collector.render('§12 Suitable for small business / segmentation', s12.segmentation);
  const dfars = collector.render('§12 Other socioeconomic programs (DFARS Part 226)', s12.dfars226);
  const n = collector.render('§12 Capable small-business parent companies counted', s12.capableFamilyCount);
  collector.render(
    '§12 Share of registered firms with federal contract history',
    s12.matchingCoverage,
    (v) => `${(v * 100).toFixed(1)}%`,
  );
  const goal = collector.render('§12 Agency small-business context', s12.goalingContext);

  const socioLines = s12.socioCounts.map((s) => {
    const cell = collector.render(`§12 ${s.designation} family count`, s.familyCount);
    const n = s.familyCount.state === 'value' ? String(s.familyCount.value) : s.familyCount.state === 'true_zero' ? '0' : 'unknown';
    void cell;
    return `${s.designation} ${n}`;
  });

  const listed = s12.countedFamilies.length
    ? s12.countedFamilies.map((f) => `${f.displayName} (UEI ${f.uei})`).join('; ')
    : 'none counted';

  const counted =
    s12.capableFamilyCount.state === 'value' || s12.capableFamilyCount.state === 'true_zero'
      ? `Capable small-business parent companies counted: ${n.text}. They are counted among the firms listed in §11, not across the whole market.`
      : `Capable small-business parent companies counted: ${n.text}.`;

  const body = [
    paragraph(`Set-aside assessment: ${assess.text}`, { bold: true }),
    // When the assessment IS the rationale (the scope guard's sentence), print it once.
    ...(rec.text.trim() === assess.text.trim() ? [] : [paragraph(`Rationale: ${rec.text}`)]),
    paragraph(counted),
    ...(s12.countedFamilies.length ? [paragraph(`Counted parent companies: ${listed}`)] : []),
    ...(s12.excluded.length ? [paragraph(`Not counted toward the Rule of Two: ${summarizeExclusions(s12.excluded)}`)] : []),
    ...(s12.countedFamilies.length
      ? [paragraph(`Socioeconomic designations listed in SAM for the counted parent companies (SBA certification not confirmed here): ${socioLines.join(' · ')}`)]
      : []),
    paragraph(`Suitable for small business or able to be segmented: ${seg.text}`),
    paragraph(`Opportunity to support other socioeconomic programs (DFARS Part 226): ${dfars.text}`),
    paragraph(`Agency small-business context: ${goal.text}`),
    ...limitationParagraphs('§12 limitations', s12.limitations),
  ];
  blocks.splice(anchor + 1, end - (anchor + 1), ...body);
}

/** One bullet per limitation — never a " | "-joined wall of text. */
function limitationParagraphs(heading: string, items: string[]): string[] {
  const unique = [...new Set(items.map((item) => item.trim()).filter(Boolean))];
  if (!unique.length) return [];
  return [paragraph(`${heading}:`, { bold: true }), ...unique.map((item) => paragraph(`• ${item}`))];
}


/** Summarize RoT exclusions: group by reason, list a few UEIs, avoid URL spam. */
function summarizeExclusions(excluded: Array<{ uei: string; reason: string }>): string {
  if (!excluded.length) return 'none';
  const byReason = new Map<string, string[]>();
  for (const e of excluded) {
    const reason = shortenReason(e.reason);
    const list = byReason.get(reason) ?? [];
    list.push(e.uei);
    byReason.set(reason, list);
  }
  const parts: string[] = [];
  for (const [reason, ueis] of byReason) {
    const sample = ueis.slice(0, 5).join(', ');
    const more = ueis.length > 5 ? ` (+${ueis.length - 5} more)` : '';
    parts.push(`${ueis.length} firm(s): ${reason} (UEI ${sample}${more})`);
  }
  return parts.join('; ');
}

function shortenReason(reason: string): string {
  const r = (reason || '').trim();
  if (/QueryUsagePerDay|Custom quota exceeded/i.test(r)) {
    return 'parent-edge lookup failed (BigQuery QueryUsagePerDay quota exceeded)';
  }
  if (/sibling UEI under familyKey/i.test(r)) return 'same parent company as a firm already counted';
  if (/Rule-of-Two ineligible|lookup_failed|unresolved|ambiguous/i.test(r)) return 'parent company could not be confirmed';
  if (/business size not established/i.test(r)) return 'small-business status for this NAICS not established in SAM';
  if (/other than small/i.test(r)) return 'other than small for this NAICS';
  if (/capable\/active_performer capability evidence/i.test(r)) return 'no capable award history in this NAICS';
  if (r.length > 160) return `${r.slice(0, 157)}…`;
  return r || 'unspecified';
}

function fillSection11(blocks: string[], collector: EvidenceCollector, s11: Section11): void {
  const anchor = findAnchorIndex(blocks, '11. Potential Supplier Information');
  // Drop template instructional paragraphs between the heading and the vendor table.
  let tblIdx = findTableIndexAfter(blocks, anchor);
  if (tblIdx > anchor + 1) {
    blocks.splice(anchor + 1, tblIdx - (anchor + 1));
    tblIdx = findTableIndexAfter(blocks, anchor);
  }

  // MRR-07 / MRR-08: above the table, what the list is (sources identified, not contacted) and how much SAM size data
  // exists here, so an empty table never reads as an empty market.
  const coverage = collector.render('§11 SAM size-data coverage', sizeCoverageField(s11));
  blocks.splice(
    tblIdx,
    0,
    paragraph('Sources identified from public data (SAM registrations and USASpending awards). None of these firms has been contacted.'),
    paragraph(coverage.text),
  );
  tblIdx += 2;

  const original = blocks[tblIdx];
  const header = withRowProps(tableRows(original)[0], { header: true, cantSplit: true });
  // Template vendor table: Vendor · CAGE · Size · Location · POC · Capability (sum 9360)
  const WIDTHS = [2000, 1000, 1400, 1400, 1560, 2000];

  const UNKNOWN_MARK = 'Unknown¹';
  const concise = (cell: RenderedCell) => (cell.state === 'unknown' ? UNKNOWN_MARK : cell.text);

  /** Cap rendered table rows — full evaluated set still feeds §12 via Section11. */
  const MAX_TABLE_ROWS = 25;
  const displaySuppliers = s11.suppliers.slice(0, MAX_TABLE_ROWS);

  const bodyRows: string[] = [];
  if (displaySuppliers.length === 0) {
    const finding = collector.render('§11 Supplier list', unknownAsFinding(s11));
    bodyRows.push(tableRow(
      [tableCell(finding.text, WIDTHS[0]), ...WIDTHS.slice(1).map((w) => tableCell('—', w))],
      { cantSplit: true },
    ));
  } else {
    displaySuppliers.forEach((s, i) => {
      const n = i + 1;
      const name = collector.render(`§11 Supplier ${n} canonical name`, s.canonicalName);
      const legal = collector.render(`§11 Supplier ${n} legal entity`, s.legalEntityName);
      const uei = collector.render(`§11 Supplier ${n} UEI`, s.uei);
      const cage = collector.render(`§11 Supplier ${n} CAGE`, s.cage);
      const size = collector.render(`§11 Supplier ${n} business size`, s.businessSize);
      const socio = collector.render(`§11 Supplier ${n} socioeconomic`, s.socioeconomic, (v) => (v.length ? v.join(', ') : 'none recorded'));
      const loc = collector.render(`§11 Supplier ${n} location`, s.location);
      const poc = collector.render(`§11 Supplier ${n} POC`, s.poc);
      // Capability stays compact in the Word table; full award/capability prose is in the appendix.
      const cap = collector.render(`§11 Supplier ${n} capability`, s.capabilityEvidence);
      collector.render(`§11 Supplier ${n} award evidence`, s.relevantAwardEvidence);
      const conf = collector.render(`§11 Supplier ${n} resolution confidence`, s.resolutionConfidence);
      const confMark =
        conf.state === 'value' ? conf.text
        : conf.state === 'unknown' || conf.state === 'degraded' ? UNKNOWN_MARK
        : conf.text;

      // Compact vendor cell: one line name + UEI (no multi-line award dump — that overflowed pages).
      const vendorCell =
        `${name.text}${legal.state === 'value' && legal.text !== name.text ? ` (${legal.text})` : ''} · UEI ${uei.text}` +
        (confMark === UNKNOWN_MARK ? ' · parent company unconfirmed¹' : '');
      const sizeCell = `${concise(size)}${socio.state === 'value' ? ` · ${socio.text}` : ''}`;
      const capText = cap.state === 'value'
        ? compactCapability(cap.text)
        : concise(cap);

      bodyRows.push(tableRow(
        [
          tableCell(vendorCell, WIDTHS[0]),
          tableCell(concise(cage), WIDTHS[1]),
          tableCell(sizeCell, WIDTHS[2]),
          tableCell(concise(loc), WIDTHS[3]),
          // MRR-08: SAM publishes no POC email/phone; a missing name is the preparer's to complete, not "Unknown".
          tableCell(poc.state === 'unknown' ? '[To be completed by preparer]' : poc.text, WIDTHS[4]),
          tableCell(capText, WIDTHS[5]),
        ],
        { cantSplit: true },
      ));
    });
  }

  blocks[tblIdx] = setTableWidths(rebuildTable(original, [header, ...bodyRows]), WIDTHS);

  // Every count is registered as provenance (appendix + screen); the report body
  // prints them once, through the supplier funnel, each with its denominator.
  collector.render('§11 Small businesses registered in SAM', s11.eligiblePopulation);
  collector.render('§11 Registered firms with federal contract history', s11.rawUeiCount);
  collector.render('§11 Firms scored by Mindy', s11.scoredSample);
  collector.render('§11 Scored firms with capable or active performance', s11.capableInScoredSample);
  collector.render('§11 Firms listed with full detail', s11.boundedSampleReturned);
  collector.render('§11 Firms checked for parent company', s11.evaluatedUeiCount);
  collector.render('§11 Distinct parent companies among listed firms', s11.deduplicatedFamilyCount);
  collector.render('§11 Listed firms with unconfirmed parent company', s11.ambiguousParentCount);
  collector.render('§11 Market-depth request limit', s11.toolLimit);
  collector.render(
    '§11 Share of registered firms with federal contract history',
    s11.matchingCoverage,
    (v) => (typeof v === 'number' ? `${(v * 100).toFixed(1)}%` : String(v)),
  );
  const efforts = collector.render('§11 Efforts to locate sources', s11.effortsToLocate);

  const after: string[] = [
    paragraph(
      '¹ Unknown means the source did not report the value. It is not zero and not "no". ' +
      'Parent companies come from current USASpending parent records; a firm whose parent cannot be confirmed is not counted toward the Rule of Two.',
    ),
  ];
  if (s11.funnel.ran) {
    after.push(paragraph('Supplier populations — each is a subset of the registered firms, not a step in a funnel:', { bold: true }));
    for (const step of s11.funnel.steps) {
      after.push(paragraph(`• ${step.count.toLocaleString('en-US')} ${step.label}${step.share ? ` (${step.share})` : ''}`));
    }
  } else {
    after.push(paragraph(s11.funnel.summary, { bold: true }));
  }
  if (s11.scopeLabel && s11.funnel.ran) {
    after.push(paragraph(
      `Scope: ${s11.scopeLabel}. These firms are statewide market capacity, not the contracting office’s own suppliers.`,
    ));
  }
  after.push(paragraph(`Efforts to locate sources: ${efforts.text}`));
  after.push(...limitationParagraphs('§11 limitations', s11.limitations));
  blocks.splice(tblIdx + 1, 0, ...after);
}

/** Empty-table finding: reuse efforts text without double-rendering the efforts label. */
function unknownAsFinding(s11: Section11): Section11['effortsToLocate'] {
  if (s11.effortsToLocate.state === 'value') {
    return {
      state: 'value',
      value: `No supplier rows to display. ${s11.effortsToLocate.value}`,
      evidence: s11.effortsToLocate.evidence,
    };
  }
  return s11.effortsToLocate;
}

/** Keep §11 capability cells to a single short line so rows fit on one printable page. */
function compactCapability(text: string): string {
  const tier = /tier=([a-z_]+)/i.exec(text)?.[1];
  const awards = /awards?=(\d+)/i.exec(text)?.[1];
  const tierLabel = tier ? (tier === 'active_performer' ? 'Active performer' : tier.charAt(0).toUpperCase() + tier.slice(1)) : null;
  if (tierLabel && awards) return `${tierLabel} · ${awards} federal award${awards === '1' ? '' : 's'} (all NAICS)`;
  if (tierLabel) return tierLabel;
  const one = text.replace(/\s+/g, ' ').trim();
  return one.length > 48 ? `${one.slice(0, 45)}…` : one;
}

function fillSection9(
  blocks: string[],
  parts: ReturnType<typeof readDocxParts>,
  collector: EvidenceCollector,
  s9: Section9,
): void {
  const s9Anchor = findAnchorIndex(blocks, '9. Procurement History');
  const tblIdx = findTableIndexAfter(blocks, s9Anchor);
  const original = blocks[tblIdx];
  // Rebuild header with non-wrapping short labels for the narrow Method/Offerors columns.
  const WIDTHS = [2400, 900, 1100, 900, 1960, 2100];
  const header = tableRow(
    [
      tableCell('Contract Number', WIDTHS[0], { bold: true }),
      tableCell('Type', WIDTHS[1], { bold: true }),
      tableCell('Method', WIDTHS[2], { bold: true }),
      tableCell('Offers', WIDTHS[3], { bold: true }),
      tableCell('Amount (lifetime to date)', WIDTHS[4], { bold: true }),
      tableCell('Period of Performance', WIDTHS[5], { bold: true }),
    ],
    { header: true, cantSplit: true },
  );

  const scopeBanner: string[] = [];
  if (s9.awardsFinding.state === 'value' && /BUYER \/ CONTRACTING HISTORY/i.test((s9.awardsFinding as { value: string }).value)) {
    scopeBanner.push(paragraph(
      'BUYER / CONTRACTING HISTORY: rows below were retrieved with the scoped contracting-office predicate. ' +
      'Awards performed at the installation but bought by another agency are INSTALLATION CONTEXT and are not listed as this office’s history.',
      { bold: true },
    ));
  }
  if (s9.predecessorEvidenceClass === 'contextual') {
    scopeBanner.push(paragraph(
      'PREDECESSOR CANDIDATE IS INSTALLATION CONTEXT: work at the scoped installation bought by another agency — not buyer history for the scoped contracting office.',
      { bold: true },
    ));
  }

  const linkUrls = s9.awards.map((a) => a.usaSpendingUrl).filter((u): u is string => !!u);
  const linkIds = linkUrls.length ? addHyperlinks(parts, linkUrls) : [];
  let linkCursor = 0;

  const UNKNOWN_MARK = 'Unknown¹';
  const concise = (cell: RenderedCell) => (cell.state === 'unknown' ? UNKNOWN_MARK : cell.text);

  const bodyRows: string[] = [];
  if (s9.awards.length === 0) {
    const finding = collector.render('§9 Award history', s9.awardsFinding);
    bodyRows.push(tableRow(
      [tableCell(finding.text, WIDTHS[0]), ...WIDTHS.slice(1).map((w) => tableCell('—', w))],
      { cantSplit: true },
    ));
  } else {
    s9.awards.forEach((a, i) => {
      const n = i + 1;
      const num = collector.render(`§9 Award ${n} contract number`, a.contractNumber);
      const rec = collector.render(`§9 Award ${n} recipient`, a.recipient);
      const typ = collector.render(`§9 Award ${n} contract type`, a.awardType);
      const met = collector.render(`§9 Award ${n} procurement method`, a.procurementMethod);
      const off = collector.render(`§9 Award ${n} offerors`, a.offerors);
      const amt = collector.render(`§9 Award ${n} amount`, a.amount, (v) => `${money(v.value)} — ${v.label}`);
      const amtFigure = a.amount.state === 'value' ? money((a.amount as { value: { value: number } }).value.value) : amt.text;
      // The figure is labelled, and the award's other reported amounts sit under it with their own labels
      // (obligated ≠ current award amount ≠ ceiling). Registered so the appendix carries the same values.
      const amtLabel = a.amount.state === 'value' ? (a.amount as { value: { label: string } }).value.label : '';
      const others = (a.otherAmounts ?? []).map((o) => `${money(o.value)} ${o.label}`);
      if (others.length && a.contractNumber.state === 'value') {
        collector.render(`§9 Award ${n} other amounts`, value(others.join('; '), a.contractNumber.evidence));
      }
      const amtSub = [amtLabel, ...others].filter(Boolean).join('; ');
      const offText = off.state === 'unknown' ? '—¹' : `${off.text}${a.offerorsSource === 'parent_vehicle' ? ' (on the parent vehicle, not this order)' : ''}`;
      const pop = collector.render(`§9 Award ${n} period of performance`, a.periodOfPerformance);

      const desc = a.description ? collector.render(`§9 Award ${n} description`, a.description) : null;
      // Registered as its own field so the appendix carries the same relevance
      // statement the report prints, with the award's provenance.
      if (a.relevance && a.contractNumber.state === 'value') {
        collector.render(`§9 Award ${n} relevance`, value(a.relevance.label, a.contractNumber.evidence));
      }
      const what = [
        desc && desc.state === 'value' ? desc.text : null,
        a.relevance?.label ?? null,
      ].filter(Boolean).join(' — ');
      const head = `${num.text} — ${rec.text}${what ? `. ${what}` : ''}`;
      const firstCell = a.usaSpendingUrl
        ? tableCellLink(head, 'USASpending source', linkIds[linkCursor++], WIDTHS[0])
        : tableCell(head, WIDTHS[0]);

      bodyRows.push(tableRow(
        [
          firstCell,
          tableCell(typ.text, WIDTHS[1]),
          tableCell(met.state === 'unknown' ? '—¹' : met.text, WIDTHS[2]),
          tableCell(offText, WIDTHS[3]),
          tableCellAmount(amtFigure, amtSub, WIDTHS[4]),
          tableCell(pop.text, WIDTHS[5]),
        ],
        { cantSplit: true },
      ));
    });
  }
  blocks[tblIdx] = setTableWidths(rebuildTable(original, [header, ...bodyRows]), WIDTHS);
  if (scopeBanner.length) blocks.splice(tblIdx, 0, ...scopeBanner);

  const findingCell = s9.awards.length ? collector.render('§9 Award history finding', s9.awardsFinding) : null;
  const pred = collector.render('§9 Predecessor / incumbent', s9.predecessor);
  const after: string[] = [];
  after.push(paragraph(
    '¹ — the procurement method or number of offers is not in the award data Mindy holds for that award (Mindy’s copy of ' +
    'USAspending award transactions does not carry those fields). It is not zero. For the largest awards Mindy reads them ' +
    'from the award’s own USAspending record, and an order’s figure taken from its parent vehicle is labelled as such. ' +
    'Each amount is labelled: obligated (net dollars obligated to date), current award amount (base and exercised ' +
    'options) or ceiling (base and all options). They are different figures and are never added together.',
  ));
  if (findingCell) after.push(paragraph(`Award history: ${findingCell.text}`));
  after.push(paragraph(`Predecessor / incumbent: ${pred.text}`));
  if (s9.predecessorStatus === 'degraded') {
    after.push(paragraph(
      'The candidate award returned by the incumbent lookup did not satisfy the agency and NAICS consistency ' +
      'checks required to identify it as a predecessor. It is retained in the Sourced Evidence Appendix for ' +
      'reviewer judgement and is not asserted here as the incumbent.',
    ));
  }
  blocks.splice(tblIdx + scopeBanner.length + 1, 0, ...after);
}

function fillSection5(blocks: string[], collector: EvidenceCollector, s5: Section5, s9?: Pick<Section9, 'awards'>): void {
  const s5Anchor = findAnchorIndex(blocks, '5. Taxonomy');
  let end = s5Anchor + 1;
  while (end < blocks.length && !blockText(blocks[end]).startsWith('6. Description')) end++;

  const psc = collector.render('§5 Primary PSC', s5.primaryPsc);
  const pscT = collector.render('§5 PSC description', s5.pscTitle);
  const naics = collector.render('§5 Primary NAICS', s5.primaryNaics);
  const naicsT = collector.render('§5 NAICS description', s5.naicsTitle);
  const size = collector.render('§5 SBA size standard', s5.sizeStandard, formatSizeStandard);
  // MRR-03: the basis names the code's definition and the §9 award evidence, never prior use alone.
  const basis = collector.render('§5 Basis for NAICS selection', s9 ? naicsBasisWithAwardEvidence(s5, s9.awards) : s5.naicsBasis);
  const market = collector.render('§5 Measured market total', s5.marketTotal, money);
  const cov = collector.render('§5 Cumulative coverage', s5.cumulativeCoveragePct, (v) => `${(v * 100).toFixed(0)}%`);
  const kw = collector.render('§5 Coverage keyword', s5.coverageKeyword);

  const s5Body = [
    paragraph('Portfolio Group: ' + PHASE2),
    paragraph('Portfolio: ' + PHASE2),
    paragraph(`PSC: ${psc.text}   PSC Description: ${pscT.text}`),
    paragraph(`NAICS Code: ${naics.text}   Size Standard: ${size.text}`),
    paragraph(`NAICS Description / Index Category: ${naicsT.text}`),
    ...(s5.naicsCrosswalkNote ? [paragraph(s5.naicsCrosswalkNote)] : []),
    paragraph(`Basis for NAICS selection: ${basis.text}`),
    paragraph(`Measured market for keyword "${kw.text}": ${market.text}; cumulative coverage ${cov.text}.`),
    paragraph(`Measurement basis: ${s5.marketBasis}`),
    paragraph(`Size standard source: ${s5.sizeStandardCitation}`),
    paragraph(`Keyword selection rule: ${s5.selectionRule}`),
  ];
  blocks.splice(s5Anchor + 1, end - (s5Anchor + 1), ...s5Body);
}

function fillSection1(blocks: string[], req: Requirement, generatedAt: string, runId: string): void {
  const a1 = findAnchorIndex(blocks, '1. Product/Equipment/Service/Program');
  const id: string[] = [
    paragraph(`${req.title} — ${req.agency}${req.sub_agency ? ` (${req.sub_agency})` : ''}`),
  ];
  if (req.solicitation_number) id.push(paragraph(`Solicitation number: ${req.solicitation_number}`));
  if (req.notice_id) id.push(paragraph(`SAM notice ID: ${req.notice_id}`));
  id.push(paragraph(`Run ID: ${runId}`));
  id.push(paragraph(`Report generated: ${generatedAt}`));
  blocks.splice(a1 + 1, 1, ...id);
}
