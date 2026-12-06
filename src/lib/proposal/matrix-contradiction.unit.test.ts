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
