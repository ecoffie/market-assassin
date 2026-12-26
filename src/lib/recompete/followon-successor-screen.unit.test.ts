import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { matchFollowOn, type FollowOnCandidate, type FollowOnParentRecord } from './followon-match';
import { BRIDGE_MAX_LEAD_SHARE, BRIDGE_MIN_PARENT_DAYS, calendarDay, sameWorkCode, startScreened, successorStart } from './successor-screen';

beforeAll(() => { vi.useFakeTimers({ toFake: ['Date'] }); vi.setSystemTime(new Date('2026-12-14T00:00:00.000Z')); });
afterAll(() => { vi.useRealTimers(); });

// Regression cases from the #3153 re-link dry run (2026-12-14): links the finder proposed that the stored-link checks flagged.
// Contract ids, agencies, dates, codes and descriptions are the public USAspending record; vendor names and UEIs are replaced.
const UEI = 'EXAMPLEUEI01';
const parentOf = (o: Partial<FollowOnParentRecord> & Pick<FollowOnParentRecord, 'piid' | 'description' | 'period_of_performance_start' | 'period_of_performance_current_end'>): FollowOnParentRecord => ({
  incumbent_name: 'EXAMPLE INCUMBENT LLC', incumbent_uei: UEI, incumbent_parent_uei: null, naics_code: null, psc_code: null, awarding_sub_agency: null,
  awarding_office: null, place_of_performance_state: null, total_obligation: null, potential_total_value: null, ...o,
});
const awardOf = (o: Partial<FollowOnCandidate> & Pick<FollowOnCandidate, 'piid' | 'start' | 'end' | 'description'>): FollowOnCandidate => ({
  recipient_name: 'EXAMPLE INCUMBENT LLC', recipient_uei: UEI, amount: 500_000, awarding_office: null, place_state: null, naics_code: null, psc_code: null, ...o,
});
const noise = (start: string, sub: string | null) => [
  awardOf({ piid: 'NOISE000001', start, end: '2031-01-01', description: 'LABORATORY FURNITURE REPLACEMENT', recipient_name: 'OTHER ONE INC', recipient_uei: 'OTHERUEI0001', awarding_sub_agency: sub }),
  awardOf({ piid: 'NOISE000002', start, end: '2031-01-01', description: 'RANGE FIREFIGHTING SUPPORT', recipient_name: 'OTHER TWO INC', recipient_uei: 'OTHERUEI0002', awarding_sub_agency: sub }),
];

describe('a successor does not start before the parent ends (suspect links from the #3153 dry run)', () => {
  it.each([
    {
      label: 'W911XK25CA025 (14-month dredging order) is not followed by W911XK26FA047, a different harbor starting 49 days before its end',
      parent: parentOf({ piid: 'W911XK25CA025', description: 'MUSKEGON HARBOR MAINTENANCE DREDGE FY25', naics_code: '237990', psc_code: 'Y1KF', awarding_sub_agency: 'Department of the Army', place_of_performance_state: 'MI', period_of_performance_start: '2025-08-21', period_of_performance_current_end: '2026-10-20', total_obligation: 2_032_100, potential_total_value: 2_032_100 }),
      award: awardOf({ piid: 'W911XK26FA047', start: '2026-09-01', end: '2026-12-31', amount: 1_885_276, description: 'FY25/FY26 GRAND HAVEN (INNER) HARBOR MAINTENANCE DREDGING', naics_code: '237990', psc_code: 'Y1KF', awarding_sub_agency: 'Department of the Army', place_state: 'MI' }),
      sub: 'Department of the Army', after: '2026-11-01',
    },
    {
      label: 'FA570225F0098 (502-day task order) is not followed by FA570226F0034, an order of the same IDIQ that started 267 days before its end',
      parent: parentOf({ piid: 'FA570225F0098', description: 'PROJECT TITLE: SABER IDIQ AL UDEID, QATARDESCRIPTION: THE CONTRACTOR SHALL PROVIDE A BROAD RANGE OF MAINTENANCE, REPAIR, AND MINOR OR NEW CONSTRUCTION WORK ON REAL PROPERTY AT AL UDEID AIR BASE (AUAB) AND ALL OTHER ASSOCIATEDAUAB SITES.', naics_code: '236220', psc_code: 'N059', awarding_sub_agency: 'Department of the Air Force', period_of_performance_start: '2025-07-07', period_of_performance_current_end: '2026-11-21', total_obligation: 139_783.83, potential_total_value: 139_783.83 }),
      award: awardOf({ piid: 'FA570226F0034', start: '2026-02-27', end: '2026-12-05', amount: 444_003.78, description: 'PROJECT TITLE: SABER IDIQ AL UDEID, QATAR DESCRIPTION: THE CONTRACTOR SHALL PROVIDE A BROAD RANGE OF MAINTENANCE, REPAIR, AND MINOR OR NEW CONSTRUCTION WORK ON REAL PROPERTY AT AL UDEID AIR BASE (AUAB) AND ALL OTHER ASSOCIATED AUAB SITES.', naics_code: '236220', psc_code: 'Y1PZ', awarding_sub_agency: 'Department of the Air Force' }),
      sub: 'Department of the Air Force', after: '2026-12-10',
    },
    {
      label: '697DCK26F00499 (5-month order) is not followed by 697DCK26F00993, a later router order that started 53 days before its end',
      parent: parentOf({ piid: '697DCK26F00499', description: 'P1 ROUTERS, SWITCHES, AND POWER DISTRIBUTION UNITS (PDU)', naics_code: '334111', psc_code: '7B20', awarding_sub_agency: 'Federal Aviation Administration', place_of_performance_state: 'DC', period_of_performance_start: '2026-05-27', period_of_performance_current_end: '2026-10-27', total_obligation: 206_225.89, potential_total_value: 206_225.89 }),
      award: awardOf({ piid: '697DCK26F00993', start: '2026-09-04', end: '2027-01-20', amount: 186_268.98, description: 'P1 6 CISCO ROUTERS', naics_code: '334111', psc_code: '7C20', awarding_sub_agency: 'Federal Aviation Administration', place_state: 'DC' }),
      sub: 'Federal Aviation Administration', after: '2026-11-05',
    },
    {
      label: '140D0425F0894 (15-month audit order) is not followed by 140D0426F0736, another audit order starting 136 days before its end',
      parent: parentOf({ piid: '140D0425F0894', description: 'SUBAWARDEE AUDITS OF THE UNIVERSITY OF ILLINOIS AT URBANA CHAMPAIGN AND UNIVERSITY OF WISCONSIN MADISON', naics_code: '541211', psc_code: 'R704', awarding_sub_agency: 'Departmental Offices', place_of_performance_state: 'VA', period_of_performance_start: '2025-09-16', period_of_performance_current_end: '2026-12-31', total_obligation: 270_689.26, potential_total_value: 270_689.26 }),
      award: awardOf({ piid: '140D0426F0736', start: '2026-08-17', end: '2027-10-16', amount: 298_208, description: 'INCURRED COST AUDIT - WOODS HOLE OCEANOGRAPHIC INSTITUTE & REGENTS OF THE UNIVERSITY OF MICHIGAN - ANN ARBOR', naics_code: '541211', psc_code: 'R704', awarding_sub_agency: 'Departmental Offices', place_state: 'VA' }),
      sub: 'Departmental Offices', after: '2027-01-15',
    },
  ])('$label', ({ parent, award, sub, after }) => {
    const pool = [award, ...noise(after, sub)];
    const m = matchFollowOn(parent, pool);
    expect(m).toMatchObject({ outcome: 'unknown', award: null });
    expect(m.reasons.join(' ')).toContain('starting more than 30 days before the parent');
    // The same award, starting once the parent has ended, is judged on its merits again: the start was the only thing wrong.
    const later = matchFollowOn(parent, [{ ...award, start: after }, ...noise(after, sub)]);
    expect(later.award?.piid).toBe(award.piid);
  });

  it('a multi-year parent still has its bridge successor: FA823223F0306 (1,243 days) and FA823226FB248, 123 days early', () => {
    const parent = parentOf({ piid: 'FA823223F0306', description: 'F-16 TO FORMALIZATION HMIT', naics_code: '811219', psc_code: 'R425', awarding_sub_agency: 'Department of the Air Force', place_of_performance_state: 'TX', period_of_performance_start: '2023-07-05', period_of_performance_current_end: '2026-11-29', total_obligation: 513_113, potential_total_value: 513_113 });
    const award = awardOf({ piid: 'FA823226FB248', start: '2026-07-29', end: '2027-07-31', amount: 210_910.77, description: 'TECHNICAL ORDER FORMALIZATION FOR MIDS JTRS F-16 HMIT', naics_code: '811219', psc_code: 'R425', awarding_sub_agency: 'Department of the Air Force', place_state: 'TX' });
    expect(matchFollowOn(parent, [award, ...noise('2026-12-10', 'Department of the Air Force')])).toMatchObject({ outcome: 'kept', award: { piid: 'FA823226FB248' } });
  });
});

describe('a successor does the same kind of work (suspect links from the #3153 dry run)', () => {
  it.each([
    {
      label: '36C25726P0438 (MRI trailer rental) is not followed by 36C25726C0022, a mobile PET/CT lease under other PSC and NAICS codes',
      parent: parentOf({ piid: '36C25726P0438', description: 'MRI TRAILER (6-MONTHS)', naics_code: '621512', psc_code: 'Q522', awarding_sub_agency: 'Department of Veterans Affairs', place_of_performance_state: 'TX', period_of_performance_start: '2026-04-27', period_of_performance_current_end: '2026-10-26', total_obligation: 383_798, potential_total_value: 383_798 }),
      award: awardOf({ piid: '36C25726C0022', start: '2026-09-30', end: '2027-09-27', amount: 768_900, description: 'MOBILE PET/CT SCANNER AND TRAILER LEASE', naics_code: '532490', psc_code: 'W065', awarding_sub_agency: 'Department of Veterans Affairs', place_state: 'TX' }),
    },
    {
      label: '36C24221F0483 (Censitrac subscription) is not followed by 36C10B26F0299, an IDIQ under other PSC and NAICS codes',
      parent: parentOf({ piid: '36C24221F0483', description: 'SOFTWARE SUPPORT CENSITRAC SUBSCRIPTION', naics_code: '334119', psc_code: 'J065', awarding_sub_agency: 'Department of Veterans Affairs', place_of_performance_state: 'NY', period_of_performance_start: '2021-09-24', period_of_performance_current_end: '2026-09-23', total_obligation: 303_624, potential_total_value: 303_624 }),
      award: awardOf({ piid: '36C10B26F0299', start: '2026-09-24', end: '2027-09-23', amount: 82_318.8, description: 'CENSITRAC AND RELATED CENSIS SOFTWARE IDIQ EO14398', naics_code: '513210', psc_code: 'DA10', awarding_sub_agency: 'Department of Veterans Affairs', place_state: 'NY' }),
    },
  ])('$label', ({ parent, award }) => {
    const m = matchFollowOn(parent, [award, ...noise('2026-11-01', award.awarding_sub_agency ?? null)]);
    expect(m).toMatchObject({ outcome: 'unknown', award: null });
    expect(m.reasons.join(' ')).toContain("sharing neither the parent's PSC nor its NAICS subsector");
    expect(matchFollowOn(parent, [{ ...award, naics_code: parent.naics_code, psc_code: parent.psc_code }, ...noise('2026-11-01', award.awarding_sub_agency ?? null)]).award?.piid).toBe(award.piid);
  });

  it('a NAICS reclassification alone is not different work: 140P8525F0018 and 140P8526F0151 share PSC Z2JZ', () => {
    const parent = parentOf({ piid: '140P8525F0018', description: 'YOSEMITE - REPLACE ROOFS AT ADMINISTRATION BUILDING AT VALLEY BUILDING NO. 575 - MARIPOSA COUNTY, CALIFORNIA', naics_code: '238160', psc_code: 'Z2JZ', awarding_sub_agency: 'National Park Service', place_of_performance_state: 'CA', period_of_performance_start: '2025-03-18', period_of_performance_current_end: '2026-10-10', total_obligation: 249_506.14, potential_total_value: 249_506.14 });
    const award = awardOf({ piid: '140P8526F0151', start: '2026-09-24', end: '2027-01-31', amount: 127_260.27, description: 'REPLACE ROOFS AT EL PORTAL QUARTERS 731 & 732, VALLEY BUILDING 596, AND WAWONA QUARTERS 4190 - YOSEMITE NATIONAL PARK MARIPOSA COUNTY, CALIFORNIA', naics_code: '236220', psc_code: 'Z2JZ', awarding_sub_agency: 'National Park Service', place_state: 'CA' });
    expect(matchFollowOn(parent, [award, ...noise('2026-11-01', 'National Park Service')])).toMatchObject({ outcome: 'kept', award: { piid: '140P8526F0151' } });
  });
});

describe('successorStart', () => {
  const at = (parentStart: string | null, candidateStart: string, parentEnd = '2026-10-31') => successorStart({ parentStart, parentEnd, candidateStart });

  it('allows a start up to 30 days before the end, inclusive, and any start after it', () => {
    expect(at('2025-01-01', '2026-10-01')).toMatchObject({ verdict: 'ok', leadDays: 30 });
    expect(at('2025-01-01', '2026-11-20').verdict).toBe('ok');
    expect(at('2025-01-01', '2026-09-30')).toMatchObject({ verdict: 'early', leadDays: 31 });
  });

  it('allows a bridge only for a parent of at least BRIDGE_MIN_PARENT_DAYS, within BRIDGE_MAX_LEAD_SHARE of its period', () => {
    expect(BRIDGE_MIN_PARENT_DAYS).toBe(1000);
    expect(BRIDGE_MAX_LEAD_SHARE).toBe(0.2);
    // 1,000-day parent: a 200-day lead passes, 201 does not.
    expect(at('2024-02-04', '2026-04-14')).toMatchObject({ verdict: 'bridge', leadDays: 200 });
    expect(at('2024-02-04', '2026-04-13').verdict).toBe('early');
    // 999 days: no bridge at all.
    expect(at('2024-02-05', '2026-09-01').verdict).toBe('early');
  });

  it('an early start with no usable parent start date is screened, never passed', () => {
    expect(at(null, '2026-06-01').verdict).toBe('unknown_parent_start');
    expect(at('2026-12-01', '2026-06-01').verdict).toBe('unknown_parent_start');
    expect(startScreened('unknown_parent_start')).toBe(true);
    expect(at(null, '2026-11-15').verdict).toBe('ok');
  });

  it('a missing or malformed end or candidate start is unknown and not screened by this rule', () => {
    expect(successorStart({ parentStart: '2025-01-01', parentEnd: null, candidateStart: '2026-01-01' }).verdict).toBe('unknown');
    expect(successorStart({ parentStart: '2025-01-01', parentEnd: '2026-10-31', candidateStart: 'soon' }).verdict).toBe('unknown');
    expect(startScreened('unknown')).toBe(false);
  });
});

describe('calendarDay', () => {
  it('reads a real date, with or without a time part', () => {
    expect(calendarDay('2024-02-29')).toBe(Date.UTC(2024, 1, 29) / 86_400_000);
    expect(calendarDay('2026-10-31T00:00:00.000Z')).toBe(Date.UTC(2026, 9, 31) / 86_400_000);
  });

  it('rejects an impossible calendar date instead of rolling it over (2024-02-30 is not 2024-03-01)', () => {
    for (const v of ['2024-02-30', '2023-02-29', '2026-04-31', '2026-13-01', '2026-00-10', '2026-01-00', 'soon', '', null, undefined]) expect(calendarDay(v), String(v)).toBeNaN();
  });

  it('an impossible date is unknown to the start rule, not a rolled-over date', () => {
    expect(successorStart({ parentStart: '2025-01-01', parentEnd: '2026-02-30', candidateStart: '2026-01-01' }).verdict).toBe('unknown');
    expect(successorStart({ parentStart: '2025-01-01', parentEnd: '2026-10-31', candidateStart: '2026-09-31' }).verdict).toBe('unknown');
    expect(successorStart({ parentStart: '2025-02-30', parentEnd: '2026-10-31', candidateStart: '2026-01-01' }).verdict).toBe('unknown_parent_start');
  });
});

describe('sameWorkCode', () => {
  it('agrees on the PSC or on the first three NAICS digits', () => {
    expect(sameWorkCode({ naics_code: '238160', psc_code: 'Z2JZ' }, { naics_code: '236220', psc_code: 'Z2JZ' })).toBe('yes');
    expect(sameWorkCode({ naics_code: '541330', psc_code: 'R425' }, { naics_code: '541512', psc_code: 'D302' })).toBe('yes');
    expect(sameWorkCode({ naics_code: '541330', psc_code: ' r425 ' }, { naics_code: '237990', psc_code: 'R425' })).toBe('yes');
  });

  it('is no when codes can be compared and none agree, unknown when nothing can be compared', () => {
    expect(sameWorkCode({ naics_code: '621512', psc_code: 'Q522' }, { naics_code: '532490', psc_code: 'W065' })).toBe('no');
    expect(sameWorkCode({ naics_code: '621512', psc_code: null }, { naics_code: '532490', psc_code: 'W065' })).toBe('no');
    expect(sameWorkCode({ naics_code: null, psc_code: null }, { naics_code: '532490', psc_code: 'W065' })).toBe('unknown');
    expect(sameWorkCode({ naics_code: '12', psc_code: '' }, { naics_code: '532490', psc_code: 'W065' })).toBe('unknown');
  });
});
