import { describe, expect, it } from 'vitest';
import { checkAwardRecord, isMaskedRecipient, placeholderOfferCount, type RecordCheckInput } from './record-checks';
import { classifyCompetition } from '@/lib/opportunities/competition-facts';
import { recordChecksNote } from '@/mcp/tools/award-detail';

// Cases are public USAspending records from the record-error answer key (scripts/record-errors-eval/labels.json),
// trimmed to the fields the checks read.
const base: RecordCheckInput = {
  description: '', naicsCode: null, pscCode: null, recipientName: 'EXAMPLE VENDOR LLC',
  recipientCity: 'DENVER', recipientState: 'CO', popCity: 'DENVER', popState: 'CO', awardingOffice: 'EXAMPLE OFFICE', offersReceived: 2,
};
const rules = (i: Partial<RecordCheckInput>) => checkAwardRecord({ ...base, ...i }).issues.map((x) => x.rule);

describe('code checks', () => {
  it('flags a PSC family that cannot go with the NAICS sector', () => {
    expect(rules({ pscCode: 'Q201', naicsCode: '325412', description: 'MCKESSON MEDICATION' })).toContain('psc_naics_sector');
  });
  it('flags maintenance coded as a product, management support or a clinical service', () => {
    expect(rules({ pscCode: '6640', naicsCode: '334516', description: '1 YEAR SERVICE PLAN COVERAGE FOR ORBITRAP SYSTEM' })).toContain('maintenance_coded_as_product_or_support');
    expect(rules({ pscCode: 'R799', naicsCode: '541519', description: 'GIGAMON MAINTENANCE SUPPORT' })).toContain('maintenance_coded_as_product_or_support');
    expect(rules({ pscCode: 'Q522', naicsCode: '334517', description: 'HTME CONTRACT FOR GE PREVENTATIVE MAINTENANCE' })).toContain('maintenance_coded_as_product_or_support');
  });
  it('leaves mixed buys and software support renewals alone', () => {
    expect(rules({ pscCode: '6550', naicsCode: '325413', description: 'REAGENTS, CONSUMABLES AND MAINT' })).toEqual([]);
    expect(rules({ pscCode: '7A21', naicsCode: '541519', description: 'CISCO CONSOLIDATED MAINTENANCE RENEWAL' })).toEqual([]);
    expect(rules({ pscCode: '1710', naicsCode: '336413', description: 'REPAIR KIT,BRAKE' })).toEqual([]);
  });
  it('flags strong terms outside the PSC family, and narrow PSCs the term rules out', () => {
    expect(rules({ pscCode: 'R497', naicsCode: '621910', description: 'FY25 - MCCREARY CO AMBULANCE SERVICES' })).toContain('term_outside_psc_family');
    expect(rules({ pscCode: '8945', naicsCode: '311511', description: 'MDC BROOKLYN FY25 MILK (OCTOBER -APRIL) REQUIREMENT' })).toContain('term_outside_psc_family');
    expect(rules({ pscCode: 'F014', naicsCode: '115310', description: 'TREE PLANTING, CEDAR CREEK' })).toContain('term_excluded_by_psc');
    expect(rules({ pscCode: '7B20', naicsCode: '541519', description: 'OHCS DELL LAPTOPS AND HEADSETS' })).toContain('term_excluded_by_psc');
  });
  it('flags infrastructure coded as an office building and a utility NAICS that names the wrong utility', () => {
    expect(rules({ pscCode: 'Y1AA', naicsCode: '236220', description: 'GLCA REPLACE SEWER LATERAL LINES' })).toContain('infrastructure_coded_as_building');
    expect(rules({ pscCode: 'S111', naicsCode: '221122', description: 'NATURAL GAS SERVICES FOR TUBA CITY BOARDING SCHOOL' })).toContain('utility_naics_mismatch');
  });
  it('flags R&D codes only on staffing work with no research in it', () => {
    expect(rules({ pscCode: 'AB11', naicsCode: '541715', description: 'DASP - INTERNATIONAL RESPONSE SYSTEMS SPECIALIST SERVICES' })).toContain('rd_code_on_support_work');
    expect(rules({ pscCode: 'AN42', naicsCode: '541714', description: 'IDENTIFY METABOLITES AND METABOLOMIC PROFILES' })).toEqual([]);
  });
  it('passes records whose codes fit the work', () => {
    expect(rules({ pscCode: 'Z1LB', naicsCode: '237310', description: 'ROAD REPAIR AT THE JUNCTION WITH PIPE CREEK ROAD' })).toEqual([]);
    expect(rules({ pscCode: '8915', naicsCode: '311421', description: 'COMMODITIES FOR USG FOOD DONATIONS: GREEN BEANS' })).toEqual([]);
    expect(rules({ pscCode: 'S112', naicsCode: '221122', description: 'ELECTRICAL SERVICE DOS 7-01-2025 TO 9-30-2025' })).toEqual([]);
  });
});

describe('place of performance', () => {
  const svc = { pscCode: 'Q201', naicsCode: '621111' };
  it('flags a service recorded at the vendor town when the record names another site', () => {
    const c = checkAwardRecord({ ...base, ...svc, description: 'COMPREHENSIVE MEDICAL SERVICES FCI PEKIN, ILLINOIS', awardingOffice: 'FCI PEKIN', recipientCity: 'MANSFIELD', recipientState: 'TX', popCity: 'MANSFIELD', popState: 'TX' });
    expect(c.issues[0]).toMatchObject({ field: 'place_of_performance', recorded: 'MANSFIELD, TX', confidence: 'high' });
    expect(c.issues[0].likely).toContain('ILLINOIS');
    expect(rules({ ...svc, pscCode: 'S206', naicsCode: '561612', description: 'UNARMED GUARD SERVICES FOR FCI FT DIX INMATES', awardingOffice: 'FCI FORT DIX', recipientCity: 'RED BANK', recipientState: 'NJ', popCity: 'RED BANK', popState: 'NJ' })).toContain('pop_is_vendor_town');
  });
  it('does not infer a work site from the awarding office alone', () => {
    const locations = { awardingOffice: 'FCI PEKIN', recipientCity: 'MANSFIELD', recipientState: 'TX', popCity: 'MANSFIELD', popState: 'TX' };
    expect(rules({ ...svc, ...locations, description: 'LABORATORY ANALYSIS PERFORMED AT THE VENDOR FACILITY' })).not.toContain('pop_is_vendor_town');
    expect(checkAwardRecord({ ...base, ...svc, ...locations }).not_checked).toContain('place_of_performance');
  });
  it('accepts supplies shipped from the vendor, and places that are not the vendor town', () => {
    expect(rules({ pscCode: '6505', naicsCode: '325412', description: 'FY25 B1 MCKESSON REGULAR MEDICATIONS QTR 3', awardingOffice: 'FCI PETERSBURG', recipientCity: 'IRVING', recipientState: 'TX', popCity: 'IRVING', popState: 'TX' })).toEqual([]);
    expect(rules({ ...svc, description: 'MEDICAL SERVICES FCI PEKIN, ILLINOIS', awardingOffice: 'FCI PEKIN', recipientCity: 'MANSFIELD', recipientState: 'TX', popCity: 'PEKIN', popState: 'IL' })).toEqual([]);
  });
  it('uses the vendor state when the vendor city is not in the record', () => {
    expect(rules({ ...svc, description: 'MEDICAL SERVICES FCI PEKIN, ILLINOIS', awardingOffice: 'FCI PEKIN', recipientCity: null, recipientState: 'TX', popCity: 'MANSFIELD', popState: 'TX' })).toContain('pop_is_vendor_town');
  });
});

describe('placeholders', () => {
  it('marks reporting placeholders as masked, never as companies', () => {
    expect(isMaskedRecipient('MISCELLANEOUS FOREIGN AWARDEES')).toBe(true);
    expect(isMaskedRecipient('GPC FOREIGN CONTRACTOR CONSOLIDATED REPORTING')).toBe(true);
    expect(isMaskedRecipient('CONSOLIDATED SAFETY SERVICES INCORPORATED')).toBe(false);
    // #3518: USAspending's withheld-foreign-vendor placeholder ranked as a competitor on the Army 484230 report.
    expect(isMaskedRecipient('FOREIGN AWARDEES (UNDISCLOSED)')).toBe(true);
    expect(isMaskedRecipient('MULTIPLE RECIPIENTS (UNDISCLOSED)')).toBe(true);
    expect(isMaskedRecipient('FOREIGN TRADE SERVICES LLC')).toBe(false);
    expect(checkAwardRecord({ ...base, recipientName: 'MISCELLANEOUS FOREIGN AWARDEES' }).issues[0]).toMatchObject({ field: 'recipient', status: 'masked' });
  });
  it('treats 999-style offer counts as filler: unknown, never a count', () => {
    expect(placeholderOfferCount(999)).toBe(true);
    expect(placeholderOfferCount(9999)).toBe(true);
    expect(placeholderOfferCount(9)).toBe(false);
    expect(placeholderOfferCount(600)).toBe(false);
    expect(checkAwardRecord({ ...base, offersReceived: 999 }).issues[0]).toMatchObject({ field: 'number_of_offers', status: 'placeholder' });
    const c = classifyCompetition({ extent_competed: 'A', extent_competed_description: 'FULL AND OPEN COMPETITION', number_of_offers_received: '999' });
    expect(c.offers_received).toBe(null);
    expect(c.offers_placeholder).toBe(999);
    expect(classifyCompetition({ extent_competed: 'A', number_of_offers_received: '4' }).offers_received).toBe(4);
  });
});

describe('what was checked', () => {
  it('lists checked and passed-through fields, and says so to the host', () => {
    const c = checkAwardRecord({ ...base, pscCode: 'R799', naicsCode: '541519', description: 'GIGAMON MAINTENANCE SUPPORT' });
    expect(c.checked).toContain('psc');
    expect(c.passed_through).toContain('obligated');
    expect(c.passed_through).not.toContain('psc');
    const note = recordChecksNote(c);
    expect(note).toMatch(/1 problem found/);
    expect(note).toMatch(/NOT verified: obligated/);
    const cleanNote = recordChecksNote(checkAwardRecord(base));
    expect(cleanNote).toMatch(/compared .* against the rest of the record; no conflict was found between them/i);
    expect(cleanNote).toMatch(/does not show the codes, place, or dates are right for the work described/i);
    expect(cleanNote).not.toMatch(/no conflicts found|no problems/i);
  });
});

// Rule 5 (unknown is never zero): a field the record does not report cannot have been checked, so it is never listed as
// checked and a clean result never reads as "no conflicts" for it.
describe('fields the record does not report are not_checked, never checked-clean', () => {
  it('lists missing inputs under not_checked, not checked', () => {
    const c = checkAwardRecord({ ...base, pscCode: null, naicsCode: null, popCity: null, popState: null, offersReceived: null, recipientName: null });
    expect(c.checked).toEqual([]);
    expect(c.not_checked).toEqual(['naics', 'psc', 'place_of_performance', 'recipient', 'number_of_offers']);
    const note = recordChecksNote(c);
    expect(note).not.toMatch(/No conflicts found/);
    expect(note).toMatch(/not reported, so not checked: naics, psc, place_of_performance, recipient, number_of_offers/);
  });
  it('a complete record lists every field as checked and none as not_checked', () => {
    const c = checkAwardRecord({ ...base, pscCode: 'R408', naicsCode: '541611', description: 'PROGRAM SUPPORT' });
    expect(c.checked).toEqual(['naics', 'psc', 'place_of_performance', 'recipient', 'number_of_offers']);
    expect(c.not_checked).toEqual([]);
    const cleanNote = recordChecksNote(c);
    expect(cleanNote).toMatch(/Mindy compared naics, psc, place_of_performance, recipient, number_of_offers against the rest of the record; no conflict was found between them\./);
    expect(cleanNote).toMatch(/This does not show the codes, place, or dates are right for the work described\./);
    expect(cleanNote).not.toMatch(/no conflicts found|no problems/i);
  });
  it('keeps PSC and NAICS under not_checked when the work description is missing', () => {
    const c = checkAwardRecord({ ...base, pscCode: 'S112', naicsCode: '221122', description: '' });
    expect(c.checked).not.toContain('naics');
    expect(c.checked).not.toContain('psc');
    expect(c.not_checked).toEqual(expect.arrayContaining(['naics', 'psc']));
  });
  // Reviewer A on #3071 @7bfeb0e4: two overclaims.
  it('place_of_performance with no recipient city/state to compare against is not_checked (never "no conflicts")', () => {
    const c = checkAwardRecord({ ...base, pscCode: 'R408', naicsCode: '541611', description: 'PROGRAM SUPPORT', recipientCity: null, recipientState: null });
    expect(c.checked).not.toContain('place_of_performance');
    expect(c.not_checked).toContain('place_of_performance');
    expect(recordChecksNote(c)).toMatch(/not checked: place_of_performance/);
  });
  it('place_of_performance with only the recipient state but no PoP state is not_checked', () => {
    const c = checkAwardRecord({ ...base, recipientCity: null, recipientState: 'CO', popState: null });
    expect(c.not_checked).toContain('place_of_performance');
  });
  it('place_of_performance stays checked when the recipient state and PoP state can be compared', () => {
    const c = checkAwardRecord({ ...base, description: 'MEDICAL SERVICES AT FCI PEKIN, ILLINOIS', recipientCity: null, recipientState: 'CO', popState: 'CO' });
    expect(c.checked).toContain('place_of_performance');
  });
  it('naics with no PSC is not_checked: only the utility check could run, not the PSC/NAICS sector check', () => {
    const c = checkAwardRecord({ ...base, pscCode: null, naicsCode: '541611', description: 'PROGRAM SUPPORT' });
    expect(c.checked).not.toContain('naics');
    expect(c.not_checked).toContain('naics');
  });
});

// Codex review on #3071 (7bfeb0e): three more gaps.
describe('Codex review: end-user PSC, place inputs, NAICS without PSC', () => {
  it('suggests the end-user PSC (7E20), and treats laptops coded as mainframe or servers as a conflict', () => {
    const hpc = checkAwardRecord({ ...base, pscCode: '7B20', naicsCode: '541519', description: 'OHCS DELL LAPTOPS AND HEADSETS' });
    expect(hpc.issues[0]).toMatchObject({ rule: 'term_excluded_by_psc', likely: '7E20 (end-user hardware)' });
    expect(rules({ pscCode: '7B21', naicsCode: '541519', description: 'DELL LAPTOPS FOR FIELD STAFF' })).toContain('term_outside_psc_family');
    expect(rules({ pscCode: '7B22', naicsCode: '541519', description: 'DELL LAPTOPS FOR FIELD STAFF' })).toContain('term_outside_psc_family');
    expect(rules({ pscCode: '7E20', naicsCode: '541519', description: 'DELL LAPTOPS FOR FIELD STAFF' })).toEqual([]);
    expect(rules({ pscCode: '7B22', naicsCode: '541519', description: 'DELL SERVERS AND LAPTOPS' })).toEqual([]);
  });
  it('does not mark place of performance checked when there is nothing to compare it with', () => {
    const c = checkAwardRecord({ description: null, naicsCode: null, pscCode: null, recipientName: null, popCity: 'DENVER' });
    expect(c.checked).not.toContain('place_of_performance');
    expect(c.not_checked).toContain('place_of_performance');
    const noVendor = checkAwardRecord({ ...base, recipientCity: null, recipientState: null, description: 'GUARD SERVICES' });
    expect(noVendor.not_checked).toContain('place_of_performance');
  });
  it('runs the utility NAICS checks when the PSC is missing', () => {
    expect(rules({ pscCode: null, naicsCode: '221122', description: 'NATURAL GAS SERVICES' })).toContain('utility_naics_mismatch');
    expect(checkAwardRecord({ ...base, pscCode: null, naicsCode: '221122', description: 'NATURAL GAS SERVICES' }).not_checked).toContain('naics'); // the sector and R&D checks could not run
  });
});

// Codex pre-check on #3071 (Builder 1): false conflicts the host is told never to repeat as fact.
describe('no false conflicts on subject-matter words or remote work', () => {
  it('a software record ABOUT dairy inspections is not flagged as a dairy PSC', () => {
    expect(rules({ pscCode: '7A21', naicsCode: '541511', description: 'SOFTWARE FOR ELECTRONIC DAIRY INSPECTION RECORDS' })).toEqual([]);
  });
  it('remote help desk support for a named prison is not a place-of-performance conflict', () => {
    expect(rules({ pscCode: 'DA01', naicsCode: '541513', description: 'REMOTE HELP DESK SUPPORT FOR FCI PEKIN, ILLINOIS' })).not.toContain('pop_is_vendor_town');
  });
  it('the same work on site is still flagged', () => {
    expect(rules({ pscCode: 'DA01', naicsCode: '541513', description: 'HELP DESK SUPPORT FOR FCI PEKIN, ILLINOIS' })).toContain('pop_is_vendor_town');
  });
  it('99 is a plausible real count; 999 and longer runs of 9s are filler', () => {
    expect(placeholderOfferCount(99)).toBe(false);
    expect(placeholderOfferCount(999)).toBe(true);
    expect(placeholderOfferCount(9999)).toBe(true);
  });
});

// Held-out FY2026 sample (scripts/record-errors-eval/heldout-labels.json): the checks caught 16/34 with 18 false alarms.
// Each case below is a clean record the old checks flagged, or an error they missed, trimmed to the fields read.
describe('held-out false alarms (records labelled clean)', () => {
  const vendor = (city: string, state: string) => ({ recipientCity: city, recipientState: state, popCity: city, popState: state });
  it('reads the site before VAMC / AFB, so a word after it is not a place', () => {
    expect(rules({ ...vendor('CLEVELAND', 'OH'), pscCode: 'Q523', naicsCode: '541990', description: 'LASER RENTAL & TECHNICIAN SERVICES - CLEVELAND VAMC ORDERING PERIOD 2' })).toEqual([]);
  });
  it('does not read a state inside a place name (Kansas City, Ohio River, Gulf of Maine)', () => {
    expect(rules({ ...vendor('NEW YORK', 'NY'), pscCode: 'R499', naicsCode: '541611', description: 'I-69 OHIO RIVER CROSSING PROJECT - SECTION 2, FINANCIAL ADVISORY SERVICES' })).toEqual([]);
    expect(rules({ ...vendor('GLOUCESTER', 'MA'), pscCode: 'F020', naicsCode: '541715', description: 'NORTHEAST FISHERIES SCIENCE CENTER (NEFSC) GULF OF MAINE BOTTOM LONGLINE SURVEY' })).toEqual([]);
  });
  it('treats consultant case reviews and in-home studies as remote work', () => {
    expect(rules({ ...vendor('NORTH ANDOVER', 'MA'), pscCode: 'Q999', naicsCode: '621111', description: 'BLANKET PURCHASE AGREEMENT FOR CONTRACTOR TO PROVIDE MEDICAL CONSULTANT SERVICES FOR THE SOCIAL SECURITY ADMINISTRATION, DISABILITY ADJUDICATION (KANSAS CITY)' })).toEqual([]);
    expect(rules({ ...vendor('COLUMBUS', 'OH'), pscCode: 'Q403', naicsCode: '621610', description: 'SHORT TERM IN HOME SLEEP STUDY WITH A BOARD CERTIFIED SLEEP MEDICINE PHYSICIAN FOR ANN ARBOR VAMC WHO WILL REVIEW' })).toEqual([]);
  });
  it('a named fort in the same state as the place of performance is not a conflict (a base town)', () => {
    expect(rules({ ...vendor('KILLEEN', 'TX'), pscCode: 'M1FF', naicsCode: '561210', description: 'HOUSING OF MILITARY PRISONERS (PRE-TRIAL AND POST-TRIAL) FROM FORT HOOD, TX IN ACCORDANCE WITH THE PWS' })).toEqual([]);
  });
  it('a medical audiometer headset is not end-user computing; a mixed food buy with dairy is not a dairy-only order', () => {
    expect(rules({ pscCode: '6515', naicsCode: '334510', description: 'THE CONTRACTOR SHALL PROVIDE FORTY (40) NEW, COMPLETE WIRELESS AUDIOMETER HEADSETS' })).toEqual([]);
    expect(rules({ pscCode: '8905', naicsCode: '311999', description: 'FOOD & DAIRY PRODUCTS (SYSCO) FOR KAYENTA COMMUNITY SCHOOL' })).toEqual([]);
  });
  it('IT product codes (7xxx) carry perpetual-license software: a maintenance renewal there is not flagged', () => {
    expect(rules({ pscCode: '7C20', naicsCode: '518210', description: 'FY26 IBM COGNOS MAINTENANCE RENEWAL - CSAG-S' })).toEqual([]);
  });
  it('a product sold by the industry that supplies it is not a sector conflict', () => {
    expect(rules({ pscCode: '6350', naicsCode: '561621', description: 'ACCESS CONTROL SYSTEM PHASE 4 - BLDG 3001' })).toEqual([]);
    expect(rules({ pscCode: '6506', naicsCode: '621991', description: 'BLOOD BANK YEAR 1 TASK ORDER' })).toEqual([]);
    expect(rules({ pscCode: '6910', naicsCode: '611430', description: 'TACTICAL SITUATION AWARENESS SYSTEM (TSAS) SBIR III' })).toEqual([]);
  });
  it('still catches what it caught: a federal site in another place, and real sector conflicts', () => {
    expect(rules({ recipientCity: 'MANSFIELD', recipientState: 'TX', popCity: 'MANSFIELD', popState: 'TX', pscCode: 'Q201', naicsCode: '621111', description: 'COMPREHENSIVE MEDICAL SERVICES FCI PEKIN, ILLINOIS.' })).toContain('pop_is_vendor_town');
    expect(rules({ pscCode: 'F003', naicsCode: '722310', description: 'R & G FOOD SERVICES INC' })).toContain('psc_naics_sector');
    expect(rules({ pscCode: '5450', naicsCode: '624221', description: 'MAFFS SHELTER' })).toContain('psc_naics_sector');
  });
});

describe('wrong NAICS / PSC for the item named (held-out misses)', () => {
  it('meat and poultry outside the meat NAICS family', () => {
    expect(rules({ pscCode: '8905', naicsCode: '311812', description: '4569946457!BEEF RIBEYE ROLL, BNLS, FZN,' })).toContain('term_outside_naics_family');
    expect(rules({ pscCode: '8905', naicsCode: '311991', description: '4571534872!CKN BRST FLT, IF,' })).toContain('term_outside_naics_family');
    expect(rules({ pscCode: '8905', naicsCode: '311615', description: '4571534872!CKN BRST FLT, IF,' })).toEqual([]);
  });
  it('medical coding under a programming NAICS; furniture under a transport NAICS', () => {
    expect(rules({ pscCode: 'Q601', naicsCode: '541511', description: 'MEDICAL CODING SERVICES' })).toContain('term_outside_naics_family');
    expect(rules({ pscCode: '3990', naicsCode: '488190', description: '8512190514!CONSOLE 25-030 - IT FURNITURE' })).toContain('term_outside_naics_family');
  });
  it('uniforms, lockers, live animals and a communication suite under unrelated PSCs', () => {
    expect(rules({ pscCode: 'H384', naicsCode: '332999', description: 'THIS CALL ORDER FOR FY26 UNIFORM AND EQUIPMENT PURCHASES' })).toContain('term_outside_psc_family');
    expect(rules({ pscCode: '4220', naicsCode: '423850', description: '4571946617!BEAVERFIT EXPEDITIONARY LOCKER 10MRBB VA' })).toContain('term_outside_psc_family');
    expect(rules({ pscCode: '6515', naicsCode: '339113', description: 'FERRETS PRE IMPLANTED WITH TELEMETRY DEVICES' })).toContain('term_outside_psc_family');
    expect(rules({ pscCode: '4220', naicsCode: '339999', description: '4572128646!C2 COMMUNICATION SUITE' })).toContain('term_outside_psc_family');
  });
});

describe('furniture installation by movers', () => {
  it('an office mover installing systems furniture (installation PSC) is not a NAICS conflict', () => {
    expect(rules({ pscCode: 'N071', naicsCode: '484210', description: 'TASK ORDER FOR SYSTEMS FURNITURE IN GENERAL SUPPORT OF NUWCDIVNPT.' })).toEqual([]);
  });
});

// v3 (2026-12-11): the three false alarms left on the fresh FY2026 sample (scripts/record-errors-eval/fresh-labels.json),
// and wrong product codes with no telltale word, checked against the PSC catalog (src/data/psc-codes.json).
describe('record checks v3', () => {
  const vendor = (city: string, state: string) => ({ recipientCity: city, recipientState: state, popCity: city, popState: state });
  it('"MCC" is a prison only in a prisons office (Millennium Challenge Corporation is not)', () => {
    expect(rules({ ...vendor('ANN ARBOR', 'MI'), awardingOffice: 'MILLENNIUM CHALLENGE CORPORATION', pscCode: 'R499', naicsCode: '518210', description: 'MCC EVIDENCE PLATFORM HOSTING, MAINTENANCE AND SUPPORT SERVICES' })).toEqual([]);
    expect(rules({ ...vendor('DENVER', 'CO'), awardingOffice: 'MCC CHICAGO', pscCode: 'S206', naicsCode: '561612', description: 'UNARMED GUARD SERVICES FOR MCC CHICAGO INMATES' })).toContain('pop_is_vendor_town');
  });
  it('a maintenance TRUCK (vehicle PSC with body / GVWR) is a product, not maintenance work', () => {
    expect(rules({ pscCode: '2320', naicsCode: '336120', description: '4X2 MAINTENANCE WITH CRANE, 11 FT BODY, 25000-26000 LBS GVWR' })).toEqual([]);
  });
  it('a state named as where samples came from is not a work site', () => {
    expect(rules({ ...vendor('TAMPA', 'FL'), pscCode: 'B529', naicsCode: '541715', description: 'CRITICAL MINERAL INVESTIGATION OF TEXAS CORES COLLECTED IN OFFSHORE WATERS' })).toEqual([]);
  });
});

// Fresh v4 head-to-head (docs/benchmarks/runs/2026-12-14/fresh-v4, PR #3463): the rule checks caught 3 of 23 labelled
// errors while plain Haiku caught 20, so the check layer that ships with every award detail lost to the baseline it
// replaces. v4 widens the term vocabulary with the three classes that carried the mark. Measured 2026-12-15 with
// scripts/record-errors-eval/score-checks-by-rule.mts --sets heldout,t3,fresh,fresh-v3: no new rule fires on a clean
// record in any labelled set.
describe('fresh v4 head-to-head misses (2026-12-14): cyber, publications, cabling', () => {
  it('flags cyber work outside the IT, training and printed-matter PSC families', () => {
    // CONT_AWD_SPE8EL26F17DJ: a C-RAM trainer software update coded PSC 4220 marine lifesaving/diving equipment.
    expect(rules({ pscCode: '4220', naicsCode: '339999', description: '4571727972!CRAM OMT 2026 CYBER UPDATE Q1' })).toContain('term_outside_psc_family');
    expect(rules({ pscCode: 'DJ01', naicsCode: '541512', description: 'CYBER SECURITY SUPPORT SERVICES' })).toEqual([]);
    expect(rules({ pscCode: 'U012', naicsCode: '611430', description: 'CYBER SECURITY TRAINING COURSE' })).toEqual([]);
    expect(rules({ pscCode: '7610', naicsCode: '513130', description: 'CYBER SECURITY HANDBOOK' })).toEqual([]);
  });
  it('flags a technical-publication subscription under a maintenance PSC or a manufacturing NAICS', () => {
    // CONT_AWD_6973GH26F00411: Bombardier manual revisions sold as an annual subscription, coded J015 airframe
    // maintenance and NAICS 336413 aircraft parts manufacturing.
    const d = 'FUNDING BOMBARDIER TECHNICAL PUBLICATION REVISION SERVICES ANNUAL SUBSCRIPTION FOR THE CHALLENGER 605 AIRCRAFT';
    expect(rules({ pscCode: 'J015', naicsCode: '336413', description: d })).toContain('term_outside_psc_family');
    expect(rules({ pscCode: 'J015', naicsCode: '336413', description: d })).toContain('term_outside_naics_family');
    expect(rules({ pscCode: '7610', naicsCode: '513130', description: d })).toEqual([]);
  });
  it('flags structured cabling installation under a wired-carrier NAICS', () => {
    // CONT_AWD_FA441926F0074: Cat 6e cabling design and installation coded NAICS 517111 wired telecom carriers.
    const d = 'THE PURPOSE OF INSIDE PLANT INCLUDES THE DESIGN AND INSTALLATION OF CAT 6E CABLING TO SUPPORT VOICE VIDEO AND DATA';
    expect(rules({ pscCode: 'R426', naicsCode: '517111', description: d })).toContain('term_outside_naics_family');
    expect(rules({ pscCode: 'R426', naicsCode: '238210', description: d })).toEqual([]);
  });
});
