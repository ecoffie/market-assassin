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
    expect(recordChecksNote(checkAwardRecord(base))).toMatch(/No conflicts found/);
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
    expect(recordChecksNote(c)).toMatch(/No conflicts found in the checked fields/);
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
