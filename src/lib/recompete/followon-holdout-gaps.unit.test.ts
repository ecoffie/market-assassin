import { describe, expect, it } from 'vitest';
import {
  MIN_YEARLY_SHARE, ROUND_MIN_OTHERS, familyMatch, matchFollowOn, parentYearlyValue,
  type FollowOnCandidate, type FollowOnParentRecord,
} from './followon-match';
import { placeEvidence, placeTerms } from './place-terms';

// The three misses the 2026-12-08 follow-on holdout left after #3164 (issue #3171). Each fixture is a real USAspending
// row from scripts/incumbent-eval/labels-holdout.json (the labels file itself stays on the eval branch). Dates are the
// awards' own, except end dates inside the audit-test-clock window, which are moved back (the matcher ignores a candidate's end beyond a bridge check).

const cand = (o: Partial<FollowOnCandidate>): FollowOnCandidate => ({
  piid: 'X', recipient_name: null, recipient_uei: null, start: '2023-07-01', end: '2025-06-30', amount: 5_000_000, description: null,
  awarding_office: null, awarding_sub_agency: null, place_state: null, naics_code: null, psc_code: null, ...o,
});

describe('gap 1: no place-of-performance state, so the country or mission has to match', () => {
  // SAQMMA16C0217: Bangkok guard contract, G4S. Labelled lost to the Securitas Thailand JV (19AQMM23C0042). #3164 kept it
  // through the G4S India JV (19AQMM23F0377) on the shared word G4S.
  const bangkok: FollowOnParentRecord = {
    piid: 'SAQMMA16C0217', incumbent_name: 'G4S SECURE INTEGRATION LLC', incumbent_uei: 'DQLPJN54UMW4', incumbent_parent_uei: 'QW12SATJLKM9',
    naics_code: '561612', psc_code: 'S206', awarding_sub_agency: 'Department of State', awarding_office: 'ACQUISITIONS - AQM MOMENTUM',
    description: 'IGF::OT::IGF PURCHASE OF LOCAL GUARD SERVICES FOR THE U.S MISSION BANGKOK.', place_of_performance_state: null,
    period_of_performance_current_end: '2023-06-30',
  };
  const india = cand({
    piid: '19AQMM23F0377', recipient_name: 'G4S INDIA JV', recipient_uei: 'Z3HSBNQJWYD9', amount: 27_500_514, end: '2027-06-30',
    awarding_sub_agency: 'Department of State', naics_code: '561612', psc_code: 'S206', description: 'LOCAL GUARD SERVICES FOR US MISSION INDIA',
  });
  const others = [
    cand({ piid: '19AQMM23C0046', recipient_name: 'OTHER CO', recipient_uei: 'AAAA1111BBBB', description: 'WINDOW CLEANING SERVICES', awarding_sub_agency: 'Department of State', psc_code: 'S201' }),
    cand({ piid: '19AQMM23C0047', recipient_name: 'THIRD CO', recipient_uei: 'CCCC2222DDDD', description: 'ELEVATOR REPAIR', awarding_sub_agency: 'Department of State', psc_code: 'J036' }),
  ];

  it('does not keep the Bangkok contract through the G4S India JV', () => {
    const m = matchFollowOn(bangkok, [india, ...others]);
    expect(m).toMatchObject({ outcome: 'unknown', award: null });
    expect(m.reasons.join(' ')).toContain('another country or mission');
  });

  it('says nothing was left after screening when every candidate is screened out', () => {
    const only = matchFollowOn(bangkok, [india]);
    expect(only.outcome).toBe('unknown');
    expect(only.reasons[0]).toBe('no candidate left after screening');
  });

  it('does not take the other mission\'s award as a loss either', () => {
    const securitas = cand({ ...india, piid: '19AQMM23C0115', recipient_name: 'SECURITAS A S AND SCIS JV', recipient_uei: 'S1', description: 'LOCAL GUARD SERVICES FOR U.S. MISSION COPENHAGEN, DENMARK' });
    expect(matchFollowOn(bangkok, [securitas, ...others]).outcome).toBe('unknown');
  });

  it('refuses the name link itself when the missions differ, not only the ranking', () => {
    expect(familyMatch(bangkok, india)).toBe(null);
  });

  it('still keeps the India contract through the G4S India JV: the mission matches', () => {
    // SAQMMA17C0003C, labelled KEPT to 19AQMM23F0377.
    const mission: FollowOnParentRecord = { ...bangkok, piid: 'SAQMMA17C0003C', description: 'LOCAL GUARD CONTRACT FOR MISSION INDIA. THIS IS A CONTINUATION OF SAQMMA17C0003.' };
    expect(familyMatch(mission, india)).toBe('name');
    expect(matchFollowOn(mission, [india, ...others])).toMatchObject({ outcome: 'kept', family: 'name', award: { piid: '19AQMM23F0377' } });
  });

  it('keeps a name link when the parent names the site the mission clause of the award names, with no country', () => {
    // 19AQMM18C0220, labelled KEPT to the G4S Netherlands JV: the parent says THE HAGUE with no mission or country.
    const hague: FollowOnParentRecord = { ...bangkok, piid: '19AQMM18C0220', description: 'LOCAL GUARD PROGRAM - THE HAGUE -AWARD', period_of_performance_current_end: '2024-01-31' };
    const jv = cand({
      piid: '19AQMM23C0137', recipient_name: 'G4S NETHERLANDS JV', recipient_uei: 'N1', start: '2024-02-01', end: '2026-01-31', amount: 17_776_642.57,
      description: 'LOCAL GUARD UNIFORMED AND ARMED SERVICES ON BEHALF OF THE US AMERICAN MISSION THE HAGUE', awarding_sub_agency: 'Department of State', psc_code: 'S206',
    });
    const pool = [jv, ...others, cand({ piid: '19AQMM23C0150', recipient_name: 'OTHER GUARD', recipient_uei: 'N2', start: '2024-02-01', description: 'LOCAL GUARD SERVICES FOR US MISSION PERU' })];
    expect(matchFollowOn(hague, pool)).toMatchObject({ outcome: 'kept', family: 'name', award: { piid: '19AQMM23C0137' } });
    expect(familyMatch(hague, jv)).toBe('name');
  });

  it('does not count a name link when the parent names no place at all', () => {
    expect(familyMatch({ ...bangkok, description: 'IGF::OT::IGF' }, india)).toBe(null);
  });

  it('leaves a parent that has a state alone: the state rules decide, as before', () => {
    expect(familyMatch({ ...bangkok, place_of_performance_state: 'VA' }, india)).toBe('name');
  });

  it('never needs a place for a same-UEI or same-parent-UEI link', () => {
    expect(familyMatch({ ...bangkok, description: 'IGF::OT::IGF' }, cand({ recipient_uei: 'DQLPJN54UMW4', description: 'MISSION PERU' }))).toBe('same_uei');
    expect(familyMatch(bangkok, cand({ recipient_uei: 'QW12SATJLKM9' }))).toBe('same_parent_uei');
  });

  describe('a name or mission phrase that is not a place', () => {
    // Reviewer A, Codex and reviewer B on #3190: MISSION is ordinary vocabulary, so only a country or a post city counts as a place.
    const missionSystems: FollowOnParentRecord = {
      piid: 'MSE1', incumbent_name: 'ACME DEFENSE LLC', incumbent_uei: 'UEI0000ACME1', incumbent_parent_uei: null,
      naics_code: '541330', psc_code: 'R425', awarding_sub_agency: 'Department of the Navy', awarding_office: 'NAVSEA',
      description: 'MISSION SYSTEMS ENGINEERING', place_of_performance_state: null, period_of_performance_current_end: '2023-06-30',
    };
    const successor = cand({
      piid: 'MSE2', recipient_name: 'ACME DEFENSE LLC', recipient_uei: 'UEI0000ACME1', start: '2023-07-01', end: '2026-06-30',
      description: 'MISSION ENGINEERING SYSTEMS', awarding_sub_agency: 'Department of the Navy', awarding_office: 'NAVSEA', naics_code: '541330', psc_code: 'R425',
    });
    const filler = [
      cand({ piid: 'F1', recipient_name: 'OTHER ONE', recipient_uei: 'F1F1F1F1F1F1', description: 'COPIER LEASE', awarding_sub_agency: 'Department of the Navy' }),
      cand({ piid: 'F2', recipient_name: 'OTHER TWO', recipient_uei: 'F2F2F2F2F2F2', description: 'GROUNDS MAINTENANCE', awarding_sub_agency: 'Department of the Navy' }),
    ];

    it('reads no place from MISSION SYSTEMS ENGINEERING', () => {
      expect(placeEvidence(missionSystems.description, successor.description)).toBe('unknown');
    });

    it('links the same-UEI successor MISSION ENGINEERING SYSTEMS to MISSION SYSTEMS ENGINEERING', () => {
      expect(matchFollowOn(missionSystems, [successor, ...filler])).toMatchObject({ outcome: 'kept', family: 'same_uei', award: { piid: 'MSE2' } });
    });

    it('still screens a same-UEI award that names a different post: G4S Rabat is not the successor to G4S Bangkok', () => {
      // 19AQMM23C0114, a live USAspending row for the incumbent's own UEI, picked as best once the screen exempted UEI links.
      const rabat = cand({
        piid: '19AQMM23C0114', recipient_name: 'G4S SECURE INTEGRATION LLC', recipient_uei: 'DQLPJN54UMW4', start: '2023-12-15', end: '2027-12-31', amount: 9_956_300.8,
        awarding_sub_agency: 'Department of State', naics_code: '561612', psc_code: 'S206', description: 'U.S. MISSION TO RABAT, MOROCCO - LOCAL GUARD PROGRAM',
      });
      const m = matchFollowOn({ ...bangkok, description: 'IGF::OT::IGF PURCHASE OF LOCAL GUARD SERVICES FOR THE U.S MISSION BANGKOK.' }, [rabat, ...others]);
      expect(m).toMatchObject({ outcome: 'unknown', award: null });
      expect(m.reasons.join(' ')).toContain('another country or mission');
    });

    describe('a parent that names a post is not linked to an award whose place cannot be confirmed (reviewer B, b56f7382)', () => {
      const guard = (o: Partial<FollowOnCandidate>) => cand({
        start: '2024-02-01', end: '2027-12-31', amount: 9_000_000, awarding_sub_agency: 'Department of State', naics_code: '561612', psc_code: 'S206', ...o,
      });
      const bangkokParent: FollowOnParentRecord = { ...bangkok, description: 'IGF::OT::IGF PURCHASE OF LOCAL GUARD SERVICES FOR THE U.S MISSION BANGKOK.' };

      it('does not pick 19AQMM24C0032 "US MISSION PHILIPINNES" for the Bangkok contract: a typo is not a place', () => {
        const philippines = guard({ piid: '19AQMM24C0032', recipient_name: 'EMINENT SECURITY INC.', recipient_uei: 'EMINENTUEI01', amount: 9_185_739.53, description: 'US MISSION PHILIPINNES LOCAL GUARD SERVICES' });
        for (const pool of [[philippines, ...others], [...others, philippines]]) {
          const m = matchFollowOn(bangkokParent, pool);
          expect(m).toMatchObject({ outcome: 'unknown', award: null });
          expect(m.reasons.join(' ')).toContain('another country or mission');
        }
      });

      it.each([
        ["N'DJAMENA (not on the list as spelt)", "LOCAL GUARD SERVICES FOR US MISSION N'DJAMENA"],
        ['TALLINN', 'LOCAL GUARD SERVICES FOR US MISSION TALLINN'],
        ['a post city nobody listed', 'LOCAL GUARD SERVICES FOR US MISSION ZZZVILLE'],
        ['no place at all', 'LOCAL GUARD SERVICES'],
      ])('does not keep through a same-UEI award at %s', (_label, description) => {
        const sameUei = guard({ piid: '19AQMM24C0099', recipient_name: 'G4S SECURE INTEGRATION LLC', recipient_uei: 'DQLPJN54UMW4', description });
        for (const pool of [[sameUei, ...others], [...others, sameUei]]) expect(matchFollowOn(bangkokParent, pool)).toMatchObject({ outcome: 'unknown', award: null });
      });

      it('still keeps a same-UEI award that names the parent\'s own post', () => {
        const sameUei = guard({ piid: '19AQMM24C0100', recipient_name: 'G4S SECURE INTEGRATION LLC', recipient_uei: 'DQLPJN54UMW4', description: 'LOCAL GUARD SERVICES FOR US MISSION BANGKOK' });
        expect(matchFollowOn(bangkokParent, [sameUei, ...others])).toMatchObject({ outcome: 'kept', family: 'same_uei', award: { piid: '19AQMM24C0100' } });
      });

      it('leaves a parent that names no place alone', () => {
        const parent = { ...bangkokParent, description: 'LOCAL GUARD SERVICES' };
        const sameUei = guard({ piid: '19AQMM24C0099', recipient_name: 'G4S SECURE INTEGRATION LLC', recipient_uei: 'DQLPJN54UMW4', description: 'LOCAL GUARD SERVICES FOR US MISSION TALLINN' });
        expect(matchFollowOn(parent, [sameUei, ...others])).toMatchObject({ outcome: 'kept', family: 'same_uei' });
      });
    });

    it('links a same-parent-UEI successor when neither description names a place', () => {
      const parent = { ...missionSystems, incumbent_parent_uei: 'PARENT000001' };
      const sameParent = { ...successor, recipient_uei: 'OTHERUEI0001', recipient_parent_uei: 'PARENT000001', recipient_name: 'SUBSIDIARY CO' };
      expect(matchFollowOn(parent, [sameParent, ...filler])).toMatchObject({ outcome: 'kept', family: 'same_parent_uei' });
    });
  });

  describe('placeTerms', () => {
    it.each([
      ['LOCAL GUARD SERVICES FOR U.S. MISSION COPENHAGEN, DENMARK', ['COPENHAGEN', 'DENMARK']],
      ['THE FOLLOWING IS THE CONTRACT AWARD FOR LOCAL GUARD SERVICES TO US MISSION UNITED KINGDOM.', ['UNITED KINGDOM']],
      ['LOCAL GUARD SERVICES - US MISSION GREECEIGF::CL::IGF', ['GREECE']],
      ['ON BEHALF OF THE US AMERICAN MISSION THE HAGUE', ['HAGUE']],
      ['LOCAL GUARD SERVICES, EMBASSY BERN, SWITZERLAND AND LIECHTENSTEIN', ['BERN', 'SWITZERLAND']],
      ['MISSION BERN, SWITZERLAND', ['BERN', 'SWITZERLAND']],
      ['MISSION SYSTEMS ENGINEERING SUPPORT', []],
      ['MISSION ENGINEERING SYSTEMS, ARMY', []],
      ['THAILAND,  LOCAL GUARD PROGRAM', ['THAILAND']],
      ['MISSION UK GUARDS', ['UNITED KINGDOM']],
      ['PORTFOLIO MANAGEMENT SERVICES', []],
      ['U.S. MISSION ASSURANCE ENGINEERING', []],
      ['US MISSION SUPPORT SERVICES', []],
      ['AMERICAN MISSION ENGINEERING ASSURANCE', []],
      ['UNITED STATES MISSION SYSTEMS', []],
      ['MISSION SYSTEMS ENGINEERING, GERMANY', ['GERMANY']],
      ['EMBASSY OF THE UNITED STATES, BERLIN, GERMANY', ['BERLIN', 'GERMANY']],
      ['EMBASSY OF THE UNITED STATES, PARIS, FRANCE', ['PARIS', 'FRANCE']],
      ['U.S. MISSION TO RABAT, MOROCCO - LOCAL GUARD PROGRAM', ['RABAT', 'MOROCCO']],
      ['LOCAL GUARD SERVICES - US MISSION BANGKOK - BASE YEAR', ['BANGKOK']],
      ['US MISSION PORT-AU-PRINCE', ['PORT AU PRINCE']],
      ['US MISSION ABIDJAN, COTE D\'IVOIRE', ['ABIDJAN', 'COTE D IVOIRE']],
      ['LOCAL GUARDS, COTE D IVOIRE', ['COTE D IVOIRE']],
      ['EMBASSY OF THE UNITED STATES IN BERLIN', ['BERLIN']],
      ['EMBASSY OF THE UNITED STATES AT TOKYO', ['TOKYO']],
      ['U.S. EMBASSY, BANGKOK', ['BANGKOK']],
      ["LOCAL GUARDS FOR US MISSION N'DJAMENA", ['NDJAMENA']],
      ['US CONSULATE ST. PETERSBURG', ['ST PETERSBURG']],
      ['US CONSULATE SAINT PETERSBURG', ['ST PETERSBURG']],
      ['US EMBASSY KIEV', ['KYIV']],
      ['US EMBASSY KYIV', ['KYIV']],
      ['LOCAL GUARDS FOR US MISSION TALLINN', ['TALLINN']],
    ])('reads %s', (text, terms) => {
      expect([...placeTerms(text)].sort()).toEqual([...terms].sort());
    });

    it('answers match, mismatch or unknown', () => {
      expect(placeEvidence('MISSION INDIA', 'LOCAL GUARDS, INDIA')).toBe('match');
      expect(placeEvidence('US MISSION BANGKOK', 'MISSION INDIA')).toBe('mismatch');
      expect(placeEvidence('MISSION BANGKOK', 'MISSION INDIA')).toBe('mismatch');
      expect(placeEvidence('MISSION BANGKOK', 'GUARD SERVICES')).toBe('unknown');
    });

    it.each([
      ['U.S. MISSION ASSURANCE ENGINEERING', 'U.S. MISSION ENGINEERING ASSURANCE', 'unknown'],
      ['US MISSION SUPPORT SERVICES', 'LOGISTICS SUPPORT', 'unknown'],
      ['EMBASSY OF THE UNITED STATES, BERLIN, GERMANY', 'EMBASSY OF THE UNITED STATES, PARIS, FRANCE', 'mismatch'],
      ['EMBASSY OF THE UNITED STATES, BERLIN, GERMANY', 'GUARDS FOR THE EMBASSY OF THE UNITED STATES, BERLIN', 'match'],
      ['LOCAL GUARD SERVICES - US MISSION BANGKOK - BASE YEAR', 'LOCAL GUARD PROGRAM - BANGKOK', 'match'],
      ['US MISSION PORT-AU-PRINCE', 'GUARD SERVICES PORT-AU-PRINCE', 'match'],
      ['MISSION SYSTEMS ENGINEERING, GERMANY', 'SYSTEMS ENGINEERING FOR JAPAN', 'mismatch'],
      ['LOCAL GUARDS, COTE D\'IVOIRE', 'GUARDS, COTE D IVOIRE', 'match'],
      ['US EMBASSY KYIV', 'US EMBASSY KIEV', 'match'],
      ['U.S. EMBASSY, BANGKOK', 'LOCAL GUARD PROGRAM - BANGKOK', 'match'],
      ["US MISSION N'DJAMENA", 'US MISSION NDJAMENA', 'match'],
      ['EMBASSY OF THE UNITED STATES IN BERLIN', 'EMBASSY OF THE UNITED STATES AT TOKYO', 'mismatch'],
    ] as const)('reads %s against %s as %s', (a, b, expected) => {
      expect(placeEvidence(a, b)).toBe(expected);
    });

    it('is not fooled by a clause that runs on into the next sentence', () => {
      // 19AQMM18C0067 (Monrovia) and its labelled follow-on 19AQMM23C0081.
      const next = 'LOCAL GUARD UNIFORMED AND ARMED SERVICES ON BEHALF OF THE US AMERICAN MISSION MONROVIA WHICH REQUIRES THE CONTRACTOR TO PREVENT LOSS';
      expect(placeEvidence('LOCAL GUARD SERVICES U.S. MISSION MONROVIA, LIBERIA', next)).toBe('match');
      expect(placeEvidence(next, 'LOCAL GUARD SERVICES U.S. MISSION MONROVIA, LIBERIA')).toBe('match');
    });
  });
});

describe('gap 2: a follow-on worth a small fraction of the parent\'s yearly value does not count', () => {
  // W911QY18C0209: Sherpa 6, Natick RDT&E, $24,987,499.73 over 5.1 years (about $4.9M a year). #3164 picked the $0.4M
  // Raytheon Applied Signal order W911QY23F0104 (California) and called the row lost.
  const sherpa: FollowOnParentRecord = {
    piid: 'W911QY18C0209', incumbent_name: 'SHERPA 6 INC', incumbent_uei: 'SAB5XACK9258', incumbent_parent_uei: 'SAB5XACK9258',
    naics_code: '541512', psc_code: 'R425', awarding_sub_agency: 'Department of the Army', awarding_office: 'W6QK ACC-APG NATICK',
    description: 'RDT&E', place_of_performance_state: 'MA', period_of_performance_current_end: '2023-10-31',
    period_of_performance_start: '2018-09-14', total_obligation: 24_987_499.73, potential_total_value: 25_154_513,
  };
  const order = cand({
    piid: 'W911QY23F0104', recipient_name: 'RAYTHEON APPLIED SIGNAL TECHNOLOGY, INC.', recipient_uei: 'YQ8YG53GSM41', start: '2023-06-20', end: '2024-04-30',
    amount: 377_139, description: 'RDT&E RELATED TO SUSTAINMENT AND TRAINING', awarding_sub_agency: 'Department of the Army', place_state: 'CA',
    naics_code: '541330', psc_code: 'R425',
  });
  const noise = [
    cand({ piid: 'N1', recipient_name: 'AAA INC', recipient_uei: 'N1', description: 'RANGE FIREFIGHTING SUPPORT', amount: 6_000_000 }),
    cand({ piid: 'N2', recipient_name: 'BBB INC', recipient_uei: 'N2', description: 'LABORATORY FURNITURE', amount: 6_000_000 }),
  ];

  it('is the premise: without the size check the small order is taken and the row is called lost', () => {
    const { total_obligation, potential_total_value, ...unsized } = sherpa;
    expect(total_obligation).toBeGreaterThan(0);
    expect(potential_total_value).toBeGreaterThan(0);
    expect(matchFollowOn(unsized, [order, ...noise])).toMatchObject({ outcome: 'lost', award: { piid: 'W911QY23F0104' } });
  });

  it('does not pick the $0.4M order for a $4.9M-a-year contract', () => {
    const m = matchFollowOn(sherpa, [order, ...noise]);
    expect(m.award?.piid).not.toBe('W911QY23F0104');
    expect(m.outcome).toBe('unknown');
    expect(m.reasons.join(' ')).toContain('under 10% of the parent\'s yearly value');
  });

  it('measures the parent by value per year, counting a short parent as one year', () => {
    expect(parentYearlyValue(sherpa)).toBeCloseTo(4_872_763, -3);
    expect(parentYearlyValue({ ...sherpa, period_of_performance_start: '2023-06-01', period_of_performance_current_end: '2023-10-31' })).toBe(24_987_499.73);
    expect(parentYearlyValue({ ...sherpa, total_obligation: null })).toBe(25_154_513 / ((Date.parse('2023-10-31') - Date.parse('2018-09-14')) / 86_400_000 / 365.25));
  });

  it('puts the line at 10% of a year, inclusive', () => {
    expect(MIN_YEARLY_SHARE).toBe(0.1);
    const yearly = parentYearlyValue(sherpa)!;
    const same = (amount: number) => cand({ ...order, amount, place_state: 'MA', recipient_name: 'SHERPA 6 INC', recipient_uei: 'SAB5XACK9258' });
    expect(matchFollowOn(sherpa, [same(yearly * MIN_YEARLY_SHARE), ...noise])).toMatchObject({ outcome: 'kept', award: { piid: 'W911QY23F0104' } });
    expect(matchFollowOn(sherpa, [same(yearly * MIN_YEARLY_SHARE - 1), ...noise]).outcome).toBe('unknown');
  });

  it.each([
    ['no parent obligation or ceiling', { total_obligation: null, potential_total_value: null }],
    ['no parent start date', { period_of_performance_start: null }],
    ['a zero obligation and no ceiling', { total_obligation: 0, potential_total_value: null }],
    ['an end before the start', { period_of_performance_start: '2024-01-01' }],
  ])('skips the size check with %s: unknown is never zero', (_label, o) => {
    // Starts within 30 days of the parent's end, so the start screen has nothing to say and only the size check is under test.
    expect(matchFollowOn({ ...sherpa, ...o }, [{ ...order, start: '2023-10-20', end: '2024-12-31' }, ...noise])).toMatchObject({ outcome: 'lost', award: { piid: 'W911QY23F0104' } });
  });

  it('skips the check for a candidate whose amount is missing or zero', () => {
    for (const amount of [null, 0]) {
      expect(matchFollowOn(sherpa, [{ ...order, amount }, ...noise])).toMatchObject({ award: { piid: 'W911QY23F0104' } });
    }
  });
});

describe('gap 3: several awards for the same work the same month, and the incumbent holds one', () => {
  // PBGC01CT170002: Colchester's investment-management contract. PBGC awarded eight manager contracts (16PBGC24C0033 to
  // 0040), seven starting 2024-01-01 and Colchester's 0040 on 2024-01-26. #3164 picked 0034 (Pugh Capital) and called it lost.
  const pbgc: FollowOnParentRecord = {
    piid: 'PBGC01CT170002', incumbent_name: 'COLCHESTER GLOBAL INVESTORS LIMITED', incumbent_uei: 'WNSGK26EFK15', incumbent_parent_uei: 'WNSGK26EFK15',
    naics_code: '523110', psc_code: 'R710', awarding_sub_agency: 'Pension Benefit Guaranty Corporation', awarding_office: 'PENSION BENEFIT GUARANTY CORP',
    description: 'IGF::CT::IGF PORTFOLIO MANAGEMENT SERVICES', place_of_performance_state: null, period_of_performance_current_end: '2023-10-31',
    period_of_performance_start: '2016-10-01', total_obligation: 14_079_621.02, potential_total_value: 14_079_621.02,
  };
  const manager = (n: number, name: string, uei: string, amount: number, o: Partial<FollowOnCandidate> = {}) => cand({
    piid: `16PBGC24C00${n}`, recipient_name: name, recipient_uei: uei, amount, start: '2024-01-01', end: '2025-12-31',
    awarding_sub_agency: 'Pension Benefit Guaranty Corporation', awarding_office: 'PENSION BENEFIT GUARANTY CORP',
    naics_code: '523940', psc_code: 'R710', description: 'PORTFOLIO MANAGEMENT & INVESTMENT ADVICE', ...o,
  });
  const round = [
    manager(33, 'LONGFELLOW INVESTMENT MANAGEMENT CO., LLC', 'Y4QZCWQQU2L5', 2_494_442),
    manager(34, 'PUGH CAPITAL MANAGEMENT INC', 'DQJ7MXRL9JC8', 3_043_474.38),
    manager(35, 'RAMIREZ ASSET MANAGEMENT, INC.', 'D5FUT8PZDD88', 1_516_102.44, { description: 'PORTFOLIO MANAGEMENT SERVICES' }),
    manager(36, 'MERGANSER CAPITAL MANAGEMENT, LLC', 'HLBEVANAE3Q4', 1_821_607.87),
    manager(37, 'NEW CENTURY ADVISORS LLC', 'XJ7KJADLWF68', 2_140_515.84, { description: 'PORTFOLIO MANAGEMENT SERVICES' }),
    manager(38, 'NATIONAL INVESTMENT SERVICES OF AMERICA, LLC', 'KM4UVFTAZ2D5', 1_104_408, { description: 'PORTFOLIO MANAGEMENT SERVICES' }),
    manager(40, 'COLCHESTER GLOBAL INVESTORS LIMITED', 'WNSGK26EFK15', 3_163_817.27, { start: '2024-01-26', end: '2025-07-25', description: 'INVESTMENT MANAGEMENT' }),
  ];
  const subscriptions = [
    cand({ piid: '16PBGC24P0011', recipient_name: 'OCTUS INTELLIGENCE, INC.', recipient_uei: 'YQ5', start: '2024-03-08', end: '2025-03-07', amount: 195_000, description: 'REORG SUBSCRIPTION', awarding_sub_agency: 'Pension Benefit Guaranty Corporation', naics_code: '519290', psc_code: 'R710' }),
    cand({ piid: '16PBGC24P0012', recipient_name: 'CEM BENCHMARKING INC', recipient_uei: 'W8C', start: '2024-04-08', end: '2025-04-07', amount: 135_000, description: 'FINANCIAL BENCHMARKING SERVICES', awarding_sub_agency: 'Pension Benefit Guaranty Corporation', naics_code: '541611', psc_code: 'R710' }),
  ];

  it('is the premise: the best-scoring award of the round belongs to someone else', () => {
    const withoutColchester = round.filter((c) => c.piid !== '16PBGC24C0040');
    const m = matchFollowOn(pbgc, [...withoutColchester, ...subscriptions]);
    expect(m.outcome).toBe('lost');
    expect(m.award?.recipient_name).not.toBe('COLCHESTER GLOBAL INVESTORS LIMITED');
  });

  it('keeps the contract when the incumbent holds one award of the round', () => {
    const m = matchFollowOn(pbgc, [...round, ...subscriptions]);
    expect(m).toMatchObject({ outcome: 'kept', family: 'same_uei', award: { piid: '16PBGC24C0040' } });
    expect(m.reasons.join(' ')).toContain('multi-award round: 7 similar awards');
    expect(m.reasons.join(' ')).toContain('2024-01');
  });

  it('is symmetric: it does not depend on the order the pool arrives in', () => {
    expect(matchFollowOn(pbgc, [...subscriptions, ...[...round].reverse()])).toMatchObject({ outcome: 'kept', award: { piid: '16PBGC24C0040' } });
  });

  it('does not take a name-only family inside a round when the parent names no place', () => {
    const jv = round.map((c) => (c.piid === '16PBGC24C0040' ? { ...c, recipient_uei: 'OTHER', recipient_name: 'COLCHESTER GLOBAL INVESTORS JV', description: 'PORTFOLIO MANAGEMENT SERVICES' } : c));
    expect(matchFollowOn(pbgc, [...jv, ...subscriptions]).outcome).toBe('lost');
  });

  it('stays lost when the incumbent holds none of the round', () => {
    const lost = round.filter((c) => c.piid !== '16PBGC24C0040');
    expect(matchFollowOn(pbgc, [...lost, ...subscriptions])).toMatchObject({ outcome: 'lost', family: null });
  });

  it.each([
    ['a different month', { start: '2024-02-01' }],
    ['a different sub-agency', { awarding_sub_agency: 'Department of Labor' }],
    ['a different office', { awarding_office: 'OTHER OFFICE' }],
    ['other work codes', { psc_code: 'R499', naics_code: '541611' }],
    ['a bridge-length term', { end: '2024-03-31' }],
    ['a description that repeats nothing of the round', { description: 'COPIER LEASE' }],
    ['a site name nothing else in the pool uses', { description: 'PORTFOLIO MANAGEMENT SERVICES SPRINGDALE' }],
  ])('does not take the incumbent\'s award as part of the round: %s', (_label, o) => {
    const apart = round.map((c) => (c.piid === '16PBGC24C0040' ? { ...c, ...o } : c));
    expect(matchFollowOn(pbgc, [...apart, ...subscriptions])).toMatchObject({ outcome: 'lost', family: null });
  });

  it('does not need the round to share a state: each manager performs from its own office', () => {
    // Live USAspending rows for 16PBGC24C0033 to 0040: DC, WA, DC, DC, MA, NY, WI and Colchester's DC.
    const states = ['DC', 'WA', 'NY', 'DC', 'MA', 'WI', 'DC'];
    const spread = round.map((c, i) => ({ ...c, place_state: states[i] }));
    expect(matchFollowOn(pbgc, [...spread, ...subscriptions])).toMatchObject({ outcome: 'kept', award: { piid: '16PBGC24C0040' } });
  });

  it('keeps the round to the parent\'s state when the parent has one', () => {
    const inDc = { ...pbgc, place_of_performance_state: 'DC' };
    const mixed = (state: string) => round.map((c) => ({ ...c, place_state: c.piid === '16PBGC24C0040' ? state : 'DC' }));
    expect(matchFollowOn(inDc, [...mixed('DC'), ...subscriptions])).toMatchObject({ outcome: 'kept', award: { piid: '16PBGC24C0040' } });
    expect(matchFollowOn(inDc, [...mixed('NM'), ...subscriptions])).toMatchObject({ outcome: 'lost', family: null });
  });

  it('needs a round: two awards are a split', () => {
    expect(ROUND_MIN_OTHERS).toBe(2);
    const two = [round[1], round[6]];
    expect(matchFollowOn(pbgc, [...two, ...subscriptions])).toMatchObject({ outcome: 'lost', award: { piid: '16PBGC24C0034' } });
    expect(matchFollowOn(pbgc, [...two, round[3], ...subscriptions])).toMatchObject({ outcome: 'kept', award: { piid: '16PBGC24C0040' } });
  });

  describe('a round has to be the parent\'s work, not a chain of awards that repeat each other (reviewer A, Codex P1, reviewer B)', () => {
    const parentOf = (description: string): FollowOnParentRecord => ({
      ...pbgc, piid: 'CYB1', naics_code: '541512', psc_code: 'D310', incumbent_name: 'SECUREWORKS INC', incumbent_uei: 'CYBERUEI0001', incumbent_parent_uei: null, description,
      period_of_performance_start: '2020-10-01', period_of_performance_current_end: '2023-10-31', total_obligation: 9_000_000, potential_total_value: 9_000_000,
    });
    const buy = (piid: string, description: string, o: Partial<FollowOnCandidate> = {}) => cand({
      piid, recipient_name: 'SOME OTHER CO', recipient_uei: `U${piid}`.padEnd(12, '0'), description, start: '2024-01-01', end: '2028-12-31', amount: 3_000_000,
      awarding_sub_agency: 'Pension Benefit Guaranty Corporation', awarding_office: 'PENSION BENEFIT GUARANTY CORP', naics_code: '541512', psc_code: 'D310', ...o,
    });
    const incumbents = { recipient_name: 'SECUREWORKS INC', recipient_uei: 'CYBERUEI0001' };
    const everyOrder = (parent: FollowOnParentRecord, awards: FollowOnCandidate[]) => [
      matchFollowOn(parent, [...awards, ...subscriptions]),
      matchFollowOn(parent, [...[...awards].reverse(), ...subscriptions]),
    ];

    it('does not keep through two janitorial awards that only repeat each other', () => {
      const parent = parentOf('CYBERSECURITY MONITORING AND INCIDENT RESPONSE');
      const awards = [
        buy('CYB2', 'CYBERSECURITY MONITORING AND INCIDENT RESPONSE SERVICES', { recipient_name: 'OTHER CYBER LLC', recipient_uei: 'CYBERUEI0002' }),
        buy('JAN1', 'JANITORIAL CLEANING SERVICES'),
        buy('JAN2', 'JANITORIAL CLEANING SUPPORT', incumbents),
      ];
      for (const m of everyOrder(parent, awards)) expect(m).toMatchObject({ outcome: 'lost', award: { piid: 'CYB2' }, family: null });
    });

    it('does not keep through a 2-hop bridge: SECURITY AND JANITORIAL CLEANING leads to JANITORIAL CLEANING', () => {
      const parent = parentOf('CYBERSECURITY MONITORING AND SECURITY INCIDENT RESPONSE');
      const awards = [
        buy('CYB2', 'CYBERSECURITY MONITORING AND SECURITY INCIDENT RESPONSE', { recipient_name: 'OTHER CYBER LLC', recipient_uei: 'CYBERUEI0002' }),
        buy('BRIDGE1', 'SECURITY AND JANITORIAL CLEANING'),
        buy('JAN2', 'JANITORIAL CLEANING', incumbents),
      ];
      for (const m of everyOrder(parent, awards)) expect(m).toMatchObject({ outcome: 'lost', award: { piid: 'CYB2' }, family: null });
    });

    it('does not keep through a 3-hop bridge: ENTERPRISE to DATA to REPORTING leads to FINANCIAL REPORTING', () => {
      const parent = parentOf('ENTERPRISE CYBERSECURITY MONITORING');
      const awards = [
        buy('CYB2', 'ENTERPRISE CYBERSECURITY MONITORING', { recipient_name: 'OTHER CYBER LLC', recipient_uei: 'CYBERUEI0002' }),
        buy('B1', 'ENTERPRISE DATA'),
        buy('B2', 'DATA REPORTING'),
        buy('FIN1', 'FINANCIAL REPORTING', incumbents),
      ];
      for (const m of everyOrder(parent, awards)) expect(m).toMatchObject({ outcome: 'lost', award: { piid: 'CYB2' }, family: null });
    });

    it('does not keep through a word only one core award carries: a core bridge with an extra JANITORIAL (reviewer A)', () => {
      const parent = parentOf('CYBERSECURITY MONITORING AND SECURITY INCIDENT RESPONSE');
      const awards = [
        buy('CYB2', 'CYBERSECURITY MONITORING AND SECURITY INCIDENT RESPONSE', { recipient_name: 'OTHER CYBER LLC', recipient_uei: 'CYBERUEI0002' }),
        buy('BR', 'CYBERSECURITY MONITORING AND SECURITY JANITORIAL'),
        buy('BR2', 'CYBERSECURITY SECURITY MONITORING'),
        buy('K', 'JANITORIAL', incumbents),
      ];
      for (const m of everyOrder(parent, awards)) expect(m).toMatchObject({ outcome: 'lost', award: { piid: 'CYB2' }, family: null });
    });

    it('still keeps a round whose members reach the parent\'s words in one hop', () => {
      // PBGC: Colchester's "INVESTMENT MANAGEMENT" has no word of the parent's, but shares INVESTMENT with awards that do.
      for (const order of [round, [...round].reverse()]) {
        expect(matchFollowOn(pbgc, [...order, ...subscriptions])).toMatchObject({ outcome: 'kept', award: { piid: '16PBGC24C0040' } });
      }
    });
  });

  it('does not rewrite a match that is already the incumbent\'s', () => {
    const own = round.map((c) => (c.piid === '16PBGC24C0034' ? { ...c, recipient_uei: 'WNSGK26EFK15', recipient_name: 'COLCHESTER GLOBAL INVESTORS LIMITED' } : c));
    expect(matchFollowOn(pbgc, [...own, ...subscriptions]).family).toBe('same_uei');
  });
});
