/**
 * Completion dates and the other fields the archive accuracy check found missing, on real announcement paragraphs
 * (war.gov "Contracts for <date>" releases, public). Before this fix 39.3% of 41,168 recognised archive paragraphs had a
 * completion date; after it 88.2%.
 */
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import { completionDate, contractNumbers, isSolicitationNumber, parseDate, parseParagraph } from './parse';

// Fixed clock: parsing never reads today's date; the dates below are fixed against this one.
beforeAll(() => { vi.useFakeTimers({ toFake: ['Date'] }); vi.setSystemTime(new Date('2026-12-10T15:00:00Z')); });
afterAll(() => vi.useRealTimers());

const DLA_TRAILING = 'CPS Energy, San Antonio, Texas, has been awarded a $248,444,440 fixed-price with economic-price-adjustment contract for the ownership, operation and maintenance of the natural gas and electric distribution systems at Joint Base San Antonio, Texas. This was a competitive acquisition with seven responses received. This is a 50-year contract with no option periods. Location of performance is Texas, with a Dec. 31, 2068, performance completion date. Using military service is Air Force. Type of appropriation is fiscal 2017 through 2069 Air Force operations and maintenance funds. The contracting activity is the Defense Logistics Agency Energy, Fort Belvoir, Virginia (SP0600-17-C-8324).';
const DLA_IS = 'ASRC Federal Facilities Logistics LLC, Fairfield, New Jersey, has been awarded a maximum $1,177,199,575 firm-fixed-price long-term contract for third generation chemicals, petroleum, oils and lubricants (ChemPOL). This was a sole-source acquisition using U.S. Code 3204 (a)(1), as stated in Federal Acquisition Regulation 6.302-1 (a)(ii)(A). This is a five-year base contract with one three-year option period and one two-year option period. Using customers are Army, Navy, Air Force, Marine Corps, Space Force and other federal civilian agencies. The performance completion date is Oct. 14, 2030. Type of appropriation is Fiscal 2026 through 2031 defense capital working funds. The contracting activity is the Defense Logistics Agency Aviation, Richmond, Virginia, (SPE4AX-26-D-9000). (Awarded Oct. 15, 2025)';
const NAVY_MONTH = 'Sedna Digital Solutions LLC*, Manassas, Virginia, is awarded a $13,952,674 cost-plus-fixed-fee and cost contract modification to previously awarded contract N00024-23-C-6109 to exercise options for Navy engineering design, development, and supporting material and travel for sound navigation and ranging systems. Work will be performed in Manassas, Virginia, and is expected to be completed by March 2026. Fiscal 2025 research, development, test and evaluation (Navy) funds in the amount of $1,700,000 will be obligated at time of award and will not expire at the end of the current fiscal year. Naval Sea Systems Command, Washington, D.C., is the contracting activity.';
const AF_NO_BY = 'Kryptowire LLC,* Tysons Corner, Virginia, has been awarded a $7,764,985, cost-plus-fixed-fee modification to contract FA8750-18-C-0054 for software, hardware and reports. Work will be performed in Tysons Corner, Virginia, and is expected to be completed Feb. 22, 2022. The total cumulative face value of the contract is $13,166,095. Air Force Research Laboratory, Rome, New York, is the contracting activity.';

describe('completion date phrasings', () => {
  it('"with a Dec. 31, 2068, performance completion date" (DLA) and the DLA location', () => {
    const p = parseParagraph(DLA_TRAILING, 'DEFENSE LOGISTICS AGENCY', 0);
    expect(p.completion_date).toBe('2068-12-31');
    expect(p.work_locations).toBe('Texas');
  });
  it('"The performance completion date is Oct. 14, 2030."', () => {
    expect(parseParagraph(DLA_IS, 'DEFENSE LOGISTICS AGENCY', 0).completion_date).toBe('2030-10-14');
  });
  it('"is expected to be completed by March 2026": month and year only -> last day of that month', () => {
    expect(parseParagraph(NAVY_MONTH, 'NAVY', 0).completion_date).toBe('2026-03-31');
    expect(completionDate('and is expected to be completed in February 2028. Fiscal')).toBe('2028-02-29');
  });
  it('"is expected to be completed Feb. 22, 2022" (no preposition)', () => {
    expect(parseParagraph(AF_NO_BY, 'AIR FORCE', 0).completion_date).toBe('2022-02-22');
  });
  it('other archive phrasings', () => {
    expect(completionDate('Work will be performed in Fort Hood, Texas, with an estimated completion date of June 29, 2027.')).toBe('2027-06-29');
    expect(completionDate('and is expected to be completed, if all options are exercised, by Sept. 30, 2031.')).toBe('2031-09-30');
    expect(completionDate('and is expected to be completed if all options are exercised by Sept. 30, 2029.')).toBe('2029-09-30');
    expect(completionDate('with an expected completion date of September 2016. Fiscal 2015')).toBe('2016-09-30');
    expect(completionDate('Location of performance is New Jersey and France with an Oct. 2018 performance completion date.')).toBe('2018-10-31');
    expect(completionDate('The period of performance is expected to begin August 2026 and be completed by August 2027.')).toBe('2027-08-31');
    expect(completionDate('with an estimated completion of Sept. 16, 2027 (with options).')).toBe('2027-09-16');
    expect(completionDate('and is expected to complete by September 2016.')).toBe('2016-09-30');
  });
  it('nothing stated stays null; "will not expire at the end of the fiscal year" is not a completion date', () => {
    expect(completionDate('Fiscal 2025 funds in the amount of $1,000 will not expire at the end of the current fiscal year.')).toBeNull();
    expect(completionDate('No completion date or additional information is provided on orders.')).toBeNull();
  });
});

describe('other fields the accuracy check fixed', () => {
  it('a solicitation number in the closing parenthesis is never the primary contract number', () => {
    const p = parseParagraph('Daniels & Daniels Construction Co., Inc., Goldsboro, North Carolina, is awarded a $13,437,820 firm-fixed-price contract for the construction of the Marine Raider Regiment Headquarters. The Naval Facilities Engineering Systems Command, Mid-Atlantic, Norfolk, Virginia, is the contracting activity (N40085-19-R-9148).', 'NAVY', 0);
    expect(p.contract_numbers).toEqual(['N40085-19-R-9148']);
    expect(p.primary_contract_number).toBeNull();
    expect(isSolicitationNumber('N40085-19-R-9148')).toBe(true);
    expect(isSolicitationNumber('N40085-19-D-9148')).toBe(false);
  });
  it('"are each awarded": every firm with its own location; the program ceiling is the shared amount', () => {
    const p = parseParagraph('East Coast Repair & Fabrication LLC,* Newport News, Virginia (N4215823D0001); and Lyon Shipyard Inc.,* Norfolk, Virginia (N4215822D0002), are each awarded a firm-fixed-price, indefinite-delivery/indefinite-quantity contract for repairs aboard Navy vessels. The maximum programmatic ceiling for the HM&E program, if all options are exercised, is $70,000,000. The Norfolk Naval Shipyard, Portsmouth, Virginia, is the contracting activity.', 'NAVY', 0);
    expect(p.contractors).toEqual([
      { name: 'East Coast Repair & Fabrication LLC', small_business: true, location: 'Newport News, Virginia' },
      { name: 'Lyon Shipyard Inc.', small_business: true, location: 'Norfolk, Virginia' },
    ]);
    expect(p.multiple_award).toBe(true);
    expect(p.amount_usd).toBe(70000000);
  });
  it('"TPMC-WRT, LLC JV" keeps its suffix in the name', () => {
    const p = parseParagraph('TPMC-WRT, LLC JV,* Exton, Pennsylvania (W912DY-22-D-0007); CH2M Hill Inc., Englewood, Colorado (W912DY-22-D-0002), will compete for each order of the $49,000,000 firm-fixed-price contract. U.S. Army Engineering and Support Center, Huntsville, Alabama, is the contracting activity.', 'ARMY', 0);
    expect(p.contractors.map((c) => [c.name, c.location])).toEqual([['TPMC-WRT, LLC JV', 'Exton, Pennsylvania'], ['CH2M Hill Inc.', 'Englewood, Colorado']]);
  });
  it('"SPE300-20-D V350": a space for the last hyphen is still a contract number', () => {
    expect(contractNumbers('Philadelphia, Pennsylvania (SPE300-20-D V350).')).toEqual(['SPE300-20-D-V350']);
    expect(contractNumbers('contract N00024-17-C 2480. This')).toEqual(['N00024-17-C-2480']);
  });
});

describe('calendar-valid dates only (an impossible date is unknown, never clamped)', () => {
  it('parseDate rejects days the month does not have, incl. leap-year rules', () => {
    expect(parseDate('Feb. 29, 2018')).toBeNull();
    expect(parseDate('April 31, 2017')).toBeNull();
    expect(parseDate('April 31, 2019')).toBeNull();
    expect(parseDate('Sept. 31, 2018')).toBeNull();
    expect(parseDate('Feb. 29, 2100')).toBeNull();
    expect(parseDate('Feb. 30, 2020')).toBeNull();
    expect(parseDate('Feb. 29, 2020')).toBe('2020-02-29');
    expect(parseDate('Feb. 29, 2000')).toBe('2000-02-29');
    expect(parseDate('Feb. 28, 2100')).toBe('2100-02-28');
    expect(parseDate('Sept. 30, 2031')).toBe('2031-09-30');
    expect(parseDate('Dec. 31, 2026')).toBe('2026-12-31');
    expect(parseDate('Dec. 0, 2026')).toBeNull();
  });
  it('completionDate is null for an impossible stated date and does not fall through to a guess', () => {
    expect(completionDate('The work is expected to be completed by Feb. 29, 2018.')).toBeNull();
    expect(completionDate('with a April 31, 2017, performance completion date.')).toBeNull();
    expect(completionDate('The performance completion date is April 31, 2019.')).toBeNull();
    expect(completionDate('The performance completion date is Feb. 29, 2020.')).toBe('2020-02-29');
    expect(completionDate('The performance completion date is Feb. 29, 2100.')).toBeNull();
  });
  it('parseParagraph carries the null through', () => {
    const p = parseParagraph('Acme Corp., Norfolk, Virginia, has been awarded a $5,000,000 contract for parts. The performance completion date is Feb. 29, 2018. The contracting activity is the Navy (N00024-16-C-0001).', 'NAVY', 0);
    expect(p.completion_date).toBeNull();
    expect(p.primary_contract_number).toBe('N00024-16-C-0001');
  });
});

describe('isSolicitationNumber', () => {
  it('recognises solicitations in every shape the archive carries', () => {
    for (const id of [
      'N40085-19-R-9148', 'N4008519R9148', 'n40085-19-r-9148', 'N40085 19 R 9148',
      'SPMELX16R0009', 'SPMELX-16-R-0009', '47QTCK-24-R-0001', '47QTCK24R0001',
      'W912DY26R00012', 'W912DY-26-R-00012', 'W31P4Q-20-B-0001', 'FA8615-26-Q-B001', 'SPE4A6-26-T-0123',
    ]) expect(isSolicitationNumber(id), id).toBe(true);
  });
  it('never flags an award PIID (C, D, F, P, A, G, H, 9, ...)', () => {
    for (const id of [
      'N40085-19-D-9148', 'W31P4Q-20-C-0002', 'N0001925C0001', 'FA8615-26-F-B001', 'SPE4A6-26-D-0123', 'HQ0034-25-9-0001',
      'SPMELX16D0009', '47QTCK-24-F-0001', 'W912DY26P00012', 'SP4701-26-D-0035', 'SPE300-20-D V350', 'N0002418G0001', 'W15QKN-19-A-0002',
    ]) expect(isSolicitationNumber(id), id).toBe(false);
  });
  it('is not fooled by non-ids', () => {
    for (const id of ['', 'R', 'Boeing', 'REQUEST', '12345']) expect(isSolicitationNumber(id), id).toBe(false);
  });
});
