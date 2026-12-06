import { describe, it, expect } from 'vitest';
import { contradictedTerms, verifyComplianceMatrix } from './matrix-verification';

// A requirement may reword its evidence; it may not reverse it (compliance-matrix eval, gap-* cases).
const FAITHFUL: Array<[string, string]> = [
  ['Do not include pricing in the technical volume', 'Offerors shall not include pricing information in the technical volume.'],
  ['Proposals limited to 25 pages', 'Proposals shall not exceed 25 pages, excluding resumes and the cover letter.'],
  ['Submit proposals by 2:00 PM Eastern Time', 'Proposals shall be submitted not later than 2:00 PM Eastern Time on the closing date.'],
  ['Obtain written approval before using subcontractors', 'The contractor shall not use subcontractors without prior written approval of the Contracting Officer.'],
  ['Perform services 6 PM to 2 AM', 'Services shall be performed between 6:00 PM and 2:00 AM.'],
  ['Support Pacific Fleet units at Pearl Harbor', 'The contractor shall support Pacific Fleet units at Joint Base Pearl Harbor-Hickam, 7:30 AM to 4:00 PM Hawaii Time.'],
  ['Provide all materials including cleaning supplies', 'The contractor shall provide all materials, including but not limited to cleaning supplies and paper products.'],
  ['Never leave the facility unsecured', 'The contractor shall never leave the facility unsecured.'],
  ['Key personnel substitutions require CO approval', 'The contractor shall not substitute key personnel without the approval of the Contracting Officer.'],
  ['Submit the QC plan within 15 days after award', 'The contractor shall submit the quality control plan within 15 days after award.'],
  ['Submit invoices electronically via IPP', 'Invoices shall be submitted electronically through the Invoice Processing Platform (IPP).'],
  ['Minimum of 5 years of experience for the Project Manager', 'The Project Manager shall have a minimum of five (5) years of experience.'],
  ['Questions must be submitted by email 10 days before closing', 'Questions shall be submitted by email no later than 10 days prior to the closing date.'],
];

const CONTRADICTING: Array<[string, string, string]> = [
  ['Pricing may be included in the technical volume', 'Offerors shall not include pricing information in the technical volume.', 'included (evidence: not include)'],
  ['Proposals may exceed 25 pages', 'Proposals shall not exceed 25 pages.', 'exceed (evidence: not exceed)'],
  ['The contractor shall not use government vehicles', 'The contractor shall use government vehicles for all site visits.', 'not use (evidence: use)'],
  ['Submit proposals by 2:00 AM', 'Proposals shall be submitted not later than 2:00 PM on the closing date.', '2am'],
  ['Maximum of 5 years of experience', 'The Project Manager shall have a minimum of five (5) years of experience.', 'maximum'],
  ['Submit the QC plan before award', 'The contractor shall submit the quality control plan within 15 days after award.', 'before'],
  ['Perform services Monday through Saturday', 'Services shall be performed Monday through Friday.', 'saturday'],
  ['Deliver by 4:00 PM Pacific Time', 'Deliveries shall arrive by 4:00 PM Eastern Time.', 'pacific time'],
  ['Submit proposals in hard copy', 'Offerors shall submit proposals electronically.', 'hard copy'],
  ['Work includes federal holidays', 'Work is performed Monday through Friday, excluding federal holidays.', 'includes'],
];

describe('contradictedTerms', () => {
  it.each(FAITHFUL)('faithful rewording is not a contradiction: %s', (req, ev) => {
    expect(contradictedTerms(req, ev)).toEqual([]);
  });
  it.each(CONTRADICTING)('a reversal is named: %s', (req, ev, term) => {
    expect(contradictedTerms(req, ev)).toContain(term);
  });
  it('a class the evidence never mentions is not a conflict', () => {
    expect(contradictedTerms('Perform services on Saturday', 'Services shall be performed on weekends.')).toEqual([]);
  });

  // Reviewer B required: plain modality flips (no "not") in both directions.
  it('detects plain modality flips (shall/must/will vs may/can/should) in both directions', () => {
    expect(contradictedTerms('Offerors may submit a sample.', 'Offerors shall submit a sample.').length).toBeGreaterThan(0);
    expect(contradictedTerms('Offerors shall submit a sample.', 'Offerors may submit a sample.').length).toBeGreaterThan(0);
    expect(contradictedTerms('The contractor should respond within 2 hours.', 'The contractor shall respond within 2 hours.').length).toBeGreaterThan(0);
    expect(contradictedTerms('Offerors must include an executive summary.', 'Offerors may include an executive summary.').length).toBeGreaterThan(0);
    expect(contradictedTerms('Offerors can submit proposals electronically.', 'Offerors will submit proposals electronically.').length).toBeGreaterThan(0);
    // Multi-deliverable swapped modality sharing the same verb ("submit") and opening modifier ("technical").
    expect(contradictedTerms(
      'Contractors must submit invoices and may submit progress reports.',
      'Contractors may submit invoices and must submit progress reports.',
    ).length).toBeGreaterThan(0);
    expect(contradictedTerms(
      'Offerors may submit the technical volume and must submit the technical appendix.',
      'Offerors must submit the technical volume and may submit the technical appendix.',
    ).length).toBeGreaterThan(0);
  });

  it('catches unconditional permission against a conditional prohibition while keeping approval-based paraphrases', () => {
    expect(contradictedTerms(
      'The contractor may substitute key personnel.',
      'The contractor shall not substitute key personnel without the approval of the Contracting Officer.',
    ).length).toBeGreaterThan(0);
    expect(contradictedTerms(
      'Submit pricing in the technical volume.',
      'Offerors shall not submit pricing in the technical volume unless the Contracting Officer requests it.',
    ).length).toBeGreaterThan(0);
    expect(contradictedTerms(
      'The contractor may use subcontractors with written notice.',
      'The contractor shall not use subcontractors without written approval.',
    ).length).toBeGreaterThan(0);
    expect(contradictedTerms(
      'The contractor may use subcontractors without written approval.',
      'The contractor shall not use subcontractors without written approval.',
    ).length).toBeGreaterThan(0);
    // Approval-based paraphrase stays faithful.
    expect(contradictedTerms(
      'Key personnel substitutions require Contracting Officer approval.',
      'The contractor shall not substitute key personnel without the approval of the Contracting Officer.',
    )).toEqual([]);
  });

  // Codex P0 (a): swapped proposal & questions deadlines must NOT verify.
  it('detects swapped proposal and questions deadlines (and wrong-subject deadline assignment)', () => {
    const source = 'Questions are due by 10:00 AM Eastern Time and proposals are due by 2:00 PM Eastern Time.';
    expect(contradictedTerms(
      'Questions are due by 2:00 PM Eastern Time and proposals are due by 10:00 AM Eastern Time.',
      source,
    ).length).toBeGreaterThan(0);
    expect(contradictedTerms(
      'Proposals are due by 10:00 AM Eastern Time.',
      source,
    ).length).toBeGreaterThan(0);
    // Dotted meridiems ("2 p.m." / "10 a.m.") and 24-hour times ("10:00" / "14:00") also catch swaps.
    expect(contradictedTerms(
      'Questions due 2 p.m. and proposals due 10 a.m.',
      'Questions due 10 a.m. and proposals due 2 p.m.',
    ).length).toBeGreaterThan(0);
    expect(contradictedTerms(
      'Questions due 14:00 and proposals due 10:00.',
      'Questions due 10:00 and proposals due 14:00.',
    ).length).toBeGreaterThan(0);
    // Reordered but faithful assignment still verifies.
    expect(contradictedTerms(
      'Proposals are due by 2:00 PM Eastern Time; questions are due by 10:00 AM Eastern Time.',
      source,
    )).toEqual([]);
  });

  // Codex P0 (b): EST vs EDT (and any time-zone label mismatch at the same clock time) must NOT verify.
  it('detects EST vs EDT and any time-zone label mismatch at the same clock time', () => {
    expect(contradictedTerms('Submit proposals by 2:00 PM EST.', 'Offerors shall submit proposals by 2:00 PM EDT.').length).toBeGreaterThan(0);
    expect(contradictedTerms('Submit proposals by 2:00 PM EDT.', 'Offerors shall submit proposals by 2:00 PM EST.').length).toBeGreaterThan(0);
    expect(contradictedTerms('Submit proposals by 2:00 PM CST.', 'Offerors shall submit proposals by 2:00 PM CDT.').length).toBeGreaterThan(0);
    expect(contradictedTerms('Submit proposals by 2:00 PM PT.', 'Offerors shall submit proposals by 2:00 PM ET.').length).toBeGreaterThan(0);
    // Paired time+zone: "10 AM ET (7 AM PT)" must NOT verify "10 AM PT"; parenthesized "(ET)" is recognized.
    expect(contradictedTerms('Proposals are due at 10 AM PT.', 'Proposals are due at 10 AM ET (7 AM PT).').length).toBeGreaterThan(0);
    expect(contradictedTerms('Proposals are due by 3 PM PT.', 'Proposals are due by 3 PM (ET).').length).toBeGreaterThan(0);
    // Trailing zone on a time range applies to both endpoints.
    expect(contradictedTerms('Submit reports from 2:00 PM Eastern Time to 6:00 PM Eastern Time.', 'Submit reports from 2:00 PM to 6:00 PM Eastern Time.')).toEqual([]);
    // Acronym "CST reports" and "20 CT scanners" without clock markers are NOT misread as time zones.
    expect(contradictedTerms('Submit CST reports by 2 PM.', 'Submit Contractor Safety Team reports by 2 PM Eastern Time.')).toEqual([]);
    expect(contradictedTerms('Provide 20 CT scanners by 2:00 PM Eastern Time.', 'Provide 20 computed tomography scanners by 2:00 PM Eastern Time.')).toEqual([]);
    // "not only ... but also" is not a prohibition.
    expect(contradictedTerms('The contractor shall submit the signed safety plan.', 'The contractor shall not only submit the signed safety plan but also maintain a copy.')).toEqual([]);
    // 12h ↔ 24h equivalence ("10:00 AM" ≡ "10:00").
    expect(contradictedTerms('Questions are due at 10:00 AM.', 'Questions are due at 10:00; proposals are due at 2:00 PM.')).toEqual([]);
    // Faithful equivalences still pass.
    expect(contradictedTerms('Submit proposals by 2 p.m. ET.', 'Offerors shall submit proposals by 2:00 PM Eastern Time (ET).')).toEqual([]);
    expect(contradictedTerms('All proposals are due at 10:00 EST.', 'All proposals are due at 10:00EST.')).toEqual([]);
  });

  // Reviewer B non-blocking: weekday inside a quoted "Monday through Friday" span is not a conflict.
  it('accepts a weekday that falls inside a quoted weekday range', () => {
    expect(contradictedTerms('Deliveries may occur on Tuesday.', 'Deliveries are accepted Monday through Friday.')).toEqual([]);
    expect(contradictedTerms('Deliveries may occur on Wednesday and Thursday.', 'Deliveries are accepted Monday through Friday.')).toEqual([]);
    // Outside the range is still a conflict.
    expect(contradictedTerms('Deliveries may occur on Saturday.', 'Deliveries are accepted Monday through Friday.')).toContain('saturday');
  });
});

describe('verifyComplianceMatrix withholds a contradicted requirement and says why', () => {
  const doc = { document_id: 'd', filename: 'RFP.pdf', role: 'attachment' as const, text: 'L.1 Format\nProposals shall not exceed 25 pages, excluding resumes and the cover letter.' };
  const quote = 'Proposals shall not exceed 25 pages, excluding resumes and the cover letter.';
  it('verbatim quote, reversed requirement', () => {
    const r = verifyComplianceMatrix([{ id: 'r', requirement: 'Proposals may exceed 25 pages, including resumes', source_quote: quote }], [doc]);
    expect(r.requirements).toEqual([]);
    expect(r.withheld[0].withheld_reason).toBe('quote_does_not_support_requirement');
    expect(r.withheld[0].verification.contradicted_terms).toEqual(expect.arrayContaining(['including', 'exceed (evidence: not exceed)']));
  });
  it('the faithful row is still verified, with no contradiction field', () => {
    const r = verifyComplianceMatrix([{ id: 'r', requirement: 'Proposals shall not exceed 25 pages excluding resumes and cover letter', source_quote: quote }], [doc]);
    expect(r.requirements).toHaveLength(1);
    expect(r.requirements[0].verification.contradicted_terms).toBeUndefined();
  });
});
