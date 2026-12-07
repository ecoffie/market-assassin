import { describe, expect, it } from 'vitest';
import { contractNumbers, htmlToText, parseAnnouncement, parseDate, parseMoney, parseParagraph } from './parse';

// SYNTHETIC fixtures written in the published announcement style (company, place, verb, amount, scope, place of
// work, completion date, funds, competition, contracting activity, contract number). Company names and numbers are
// made up. A real announcement email replaces these as the pinned fixture before the parser is trusted
// (see docs/runbooks/dod-contract-announcements.md).
const ARMY_SOLE = 'Example Defense Systems Inc., Huntsville, Alabama, was awarded a $48,215,330 modification (P00017) to contract W31P4Q-22-C-0045 for missile launcher spares. Work will be performed in Huntsville, Alabama, with an estimated completion date of Sept. 30, 2028. Fiscal 2026 procurement (Army) funds in the amount of $48,215,330 were obligated at the time of the award. U.S. Army Contracting Command, Redstone Arsenal, Alabama, is the contracting activity.';
const NAVY_COMPETED = 'Sample Marine Services LLC,* Norfolk, Virginia, is awarded a $12,500,000 firm-fixed-price contract for ship repair. Work will be performed in Norfolk, Virginia, and is expected to be completed by June 30, 2027. Fiscal 2026 operation and maintenance (Navy) funds in the amount of $3,100,000 will be obligated at time of award. This contract was competitively procured via the Navy Electronic Commerce Online website, with three offers received. Naval Sea Systems Command, Washington, D.C., is the contracting activity (N00024-26-C-4312).';
const DLA_BIDS = 'Placeholder Foods Co., Chicago, Illinois, has been awarded a maximum $9,800,000 fixed-price with economic-price-adjustment contract for rations. This was a competitive acquisition with 2 responses received. This is a one-year contract with no option periods. Location of performance is Illinois, with a Dec. 3, 2027, ordering period end date. Using military services are Army and Marine Corps. Type of appropriation is fiscal 2026 through 2027 defense working capital funds. The contracting activity is the Defense Logistics Agency Troop Support, Philadelphia, Pennsylvania (SPE3S1-26-D-Z101).';
const MULTI = 'Alpha Analytics Inc.,* Reston, Virginia; Bravo Federal LLC, Arlington, Virginia; and Charlie Tech Corp., Dayton, Ohio, were awarded a $95,000,000 multiple-award, indefinite-delivery/indefinite-quantity contract for data analysis. Bids were solicited via the internet with 11 received. Work locations and funding will be determined with each order, with an estimated completion date of Jan. 31, 2031. Air Force Research Laboratory, Wright-Patterson Air Force Base, Ohio, is the contracting activity (FA8650-26-D-6001).';
const NOT_COMPETED = 'Imaginary Aerospace Corp., Fort Worth, Texas, was awarded a $310,400,000 undefinitized contract action for engine support. Work will be performed in Fort Worth, Texas, with an estimated completion date of Dec. 31, 2029. This contract was not competitively procured in accordance with 10 U.S. Code 3204(a)(1). Fiscal 2026 aircraft procurement (Air Force) funds in the amount of $155,200,000 are being obligated at time of award. Air Force Life Cycle Management Center, Wright-Patterson Air Force Base, Ohio, is the contracting activity (FA8615-26-C-6060).';

describe('small parsers', () => {
  it('reads dates, money and contract numbers', () => {
    expect(parseDate('Contracts for March 4, 2025')).toBe('2025-03-04');
    expect(parseDate('Sept. 30, 2028')).toBe('2028-09-30');
    expect(parseDate('no date')).toBe(null);
    expect(parseMoney('a $48,215,330 modification')).toBe(48215330);
    expect(parseMoney('$1.2 billion')).toBe(1.2e9);
    expect(contractNumbers('to contract W31P4Q-22-C-0045 and N0002426C4312')).toEqual(['W31P4Q-22-C-0045', 'N00024-26-C-4312']);
    expect(contractNumbers('CONTRACT FOR SERVICES')).toEqual([]);
  });
});

describe('parseParagraph', () => {
  it('reads a sole-source modification', () => {
    const p = parseParagraph(ARMY_SOLE, 'ARMY', 0);
    expect(p).toMatchObject({
      parse_status: 'parsed', amount_usd: 48215330, action: 'modification', modification_number: 'P00017',
      contract_numbers: ['W31P4Q-22-C-0045'], completion_date: '2028-09-30', obligated_at_award_usd: 48215330,
      contracting_activity: 'U.S. Army Contracting Command, Redstone Arsenal, Alabama', competed: null, offers_received: null,
    });
    expect(p.contractors).toEqual([{ name: 'Example Defense Systems Inc.', small_business: false, location: 'Huntsville, Alabama' }]);
    expect(p.work_locations).toBe('Huntsville, Alabama');
  });
  it('reads a competed award with offers in words and a small-business star', () => {
    const p = parseParagraph(NAVY_COMPETED, 'NAVY', 1);
    expect(p.contractors[0]).toEqual({ name: 'Sample Marine Services LLC', small_business: true, location: 'Norfolk, Virginia' });
    expect(p).toMatchObject({ parse_status: 'parsed', amount_usd: 12500000, competed: true, offers_received: 3, primary_contract_number: 'N00024-26-C-4312', completion_date: '2027-06-30', obligated_at_award_usd: 3100000 });
  });
  it('reads DLA wording: maximum value, responses, contracting activity first', () => {
    const p = parseParagraph(DLA_BIDS, 'DEFENSE LOGISTICS AGENCY', 2);
    expect(p).toMatchObject({ parse_status: 'parsed', amount_usd: 9800000, primary_contract_number: 'SPE3S1-26-D-Z101' });
    expect(p.contractors[0].name).toBe('Placeholder Foods Co.');
    expect(p.contracting_activity).toBe('Defense Logistics Agency Troop Support, Philadelphia, Pennsylvania');
  });
  it('keeps every contractor on a multiple award and never credits the ceiling to one', () => {
    const p = parseParagraph(MULTI, 'AIR FORCE', 3);
    expect(p.multiple_award).toBe(true);
    expect(p.contractors.map((c) => c.name)).toEqual(['Alpha Analytics Inc.', 'Bravo Federal LLC', 'Charlie Tech Corp.']);
    expect(p.contractors[0].small_business).toBe(true);
    expect(p).toMatchObject({ amount_usd: 95000000, offers_received: 11, competed: true, completion_date: '2031-01-31' });
  });
  it('marks a sole-source award not competed', () => {
    const p = parseParagraph(NOT_COMPETED, 'AIR FORCE', 4);
    expect(p).toMatchObject({ competed: false, offers_received: null, amount_usd: 310400000, obligated_at_award_usd: 155200000 });
  });
  it('leaves non-award text unparsed instead of guessing', () => {
    const p = parseParagraph('*Small business. Contracts valued at $7.5 million or more are announced each business day at 5 p.m.', null, 5);
    expect(p.parse_status).toBe('unparsed');
    expect(p.contractors).toEqual([]);
  });
});

describe('parseAnnouncement', () => {
  const email = ['Contracts for March 4, 2025', '', 'ARMY', '', ARMY_SOLE, '', 'NAVY', '', NAVY_COMPETED, '', 'AIR FORCE', '', MULTI, '', '*Small business'].join('\n');
  it('splits by component heading and counts every paragraph', () => {
    const a = parseAnnouncement(email);
    expect(a.announcement_date).toBe('2025-03-04');
    expect(a.paragraphs.map((p) => p.component)).toEqual(['ARMY', 'NAVY', 'AIR FORCE']);
    expect(a.counts).toEqual({ total: 3, parsed: 3, partial: 0, unparsed: 0 });
  });
  it('takes the date from the subject when given', () => {
    expect(parseAnnouncement(email, 'Contracts for March 5, 2025').announcement_date).toBe('2025-03-05');
  });
  it('turns the HTML part into paragraphs', () => {
    const html = `<h1>Contracts for March 4, 2025</h1><p><strong>ARMY</strong></p><p>${ARMY_SOLE}</p>`;
    const a = parseAnnouncement(htmlToText(html));
    expect(a.paragraphs).toHaveLength(1);
    expect(a.paragraphs[0].component).toBe('ARMY');
  });
});
