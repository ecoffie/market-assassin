import { describe, expect, it } from 'vitest';
import { nameViolations } from './names';

/** The name check's findings without the message prefix. */
const ungroundedNames = (answer: string, evidence: string) => nameViolations(answer, evidence).map((v) => v.replace('name not in the tool results: ', ''));

describe('acronym, office and people checks (calibrated on saved B/R transcripts, never V1-V8)', () => {
  const ev = '{"office":"MICC Fort Liberty","name":"Daphne Jean-Minter","email":"daphne.j@army.mil","note":"DOE-OREM","sol":"RCO-HI-SS-1","agency":"Department of Veterans Affairs"}';
  it('an organisation acronym in no result is named; one in the evidence, or inside a hyphenated code, is not', async () => {
    const { ungroundedAcronyms } = await import('./grounding');
    expect(ungroundedAcronyms('Work with IMCOM and the DPW through MICC.', ev)).toEqual(['IMCOM', 'DPW']);
    expect(ungroundedAcronyms('DOE Oak Ridge (OREM) posted RCO-HI.', ev)).toEqual([]);
    // Evidence that writes an acronym only as a plural grounds the singular, but an ordinary word does not.
    expect(ungroundedAcronyms('Call the OSBP and the DPW.', 'The OSBPs can assist. Ask the DPWs.')).toEqual([]);
    expect(ungroundedAcronyms('Ask the QRT.', 'the qrts list')).toEqual(['QRT']);
  });
  it('vocabulary, state codes, big agencies, codes and shouted words are not claims', async () => {
    const { ungroundedAcronyms } = await import('./grounding');
    expect(ungroundedAcronyms('Register in SAM with your UEI and NAICS for the NC RFP at the VA and EPA. START HERE. W912EQ FY2026 XXX', ev)).toEqual([]);
  });
  it('a generic office tied to a place no result names is flagged; advice about a kind of office is not', async () => {
    const { ungroundedOffices } = await import('./grounding');
    expect(ungroundedOffices('Call the Fort Bragg Small Business Office first.', ev)).toEqual(['Fort Bragg Small Business Office']);
    // SAM's reordered spelling grounds the office in the same record; a full installation that starts with a service word is a place.
    expect(ungroundedOffices('Contact Fort Worth District small business office.', 'US ARMY ENGINEER DISTRICT FORT WORTH Small Business Office')).toEqual([]);
    expect(ungroundedOffices('Contact the small business office at Marine Corps Base Camp Lejeune.', 'Marine Corps Base Camp Lejeune')).toEqual(['small business office at Marine Corps Base Camp Lejeune']);
    expect(ungroundedOffices('Contact the small business office at Marine Corps Base Camp Lejeune.', 'Marine Corps Base Camp Lejeune Small Business Office')).toEqual([]);
    expect(ungroundedOffices('Contact the Air Force small business office.', '')).toEqual([]);
    expect(ungroundedOffices('Contact the small business office at Air Force Plant 42.', 'Air Force Plant 4 small business office')).toEqual(['small business office at Air Force Plant 42']);
    expect(ungroundedOffices('Contact the small business office at Air Force Plant 42.', 'Air Force Plant 42 small business office')).toEqual([]);
    expect(ungroundedOffices('Call the Air Force Plant 42 small business office.', 'Air Force Plant 4 small business office')).toEqual(['Air Force Plant 42 small business office']);
    expect(ungroundedOffices('Then visit the Directorate of Public Works at Fort Bragg.', ev)).toEqual(['Directorate of Public Works at Fort Bragg']);
    expect(ungroundedOffices("Ask the agency's small business office for a meeting.", ev)).toEqual([]);
    expect(ungroundedOffices('Dear Small Business Office,\nWe provide grounds work.', ev)).toEqual([]);
    expect(ungroundedOffices('The Army small business office runs the event.', ev)).toEqual([]);
  });
  it('a placeholder or invented person on a contact line is flagged; a returned one is not', async () => {
    const { ungroundedPeople } = await import('./grounding');
    expect(ungroundedPeople('Contact: John Doe, Small Business Specialist', ev)).toEqual(['John Doe']);
    // An undotted middle initial is still a name.
    expect(ungroundedPeople('Contact John Q Doe.', '')).toEqual(['John Q Doe']);
    expect(ungroundedPeople('Contact John Q Doe.', 'POC: John Q. Doe, contracting officer')).toEqual([]);
    expect(ungroundedPeople('Contact Daphne Jean-Minter at daphne.j@army.mil', ev)).toEqual([]);
    expect(ungroundedPeople('Contact the Bottom Line team, Small Business Specialist', ev)).toEqual([]);
  });
  it('a contact verb before the name does not hide it, and two records never combine into one person (Codex #3370)', async () => {
    const { ungroundedPeople } = await import('./grounding');
    expect(ungroundedPeople('Contact John Doe, Small Business Specialist.', '')).toEqual(['John Doe']);
    expect(ungroundedPeople('Email John Doe for details.', '')).toEqual(['John Doe']);
    expect(ungroundedPeople('Contact: John Doe, Small Business Specialist', 'John Smith (Contracting Officer); Jane Doe (Specialist)')).toEqual(['John Doe']);
    expect(ungroundedPeople('Contact: John Doe, Small Business Specialist', 'POC: John Q. Doe')).toEqual([]);
    expect(ungroundedPeople('Contact: John Doe, Small Business Specialist', 'POC: DOE, JOHN')).toEqual([]);
  });

  it('plural acronyms and sentence words before a place do not slip past (Codex #3370)', async () => {
    const { ungroundedAcronyms, ungroundedOffices } = await import('./grounding');
    expect(ungroundedAcronyms('Contact the OSBPs at Fort Bragg.', 'Fort Bragg')).toEqual(['OSBPs']);
    expect(ungroundedAcronyms('Contact the OSBPs at Fort Bragg.', 'OSBP at Fort Bragg')).toEqual([]);
    expect(ungroundedOffices('Contact Fort Bragg small business office.', 'Fort Bragg')).toEqual(['Fort Bragg small business office']);
    expect(ungroundedOffices('The Fort Bragg small business office can help.', 'Fort Bragg')).toEqual(['Fort Bragg small business office']);
    expect(ungroundedOffices('The small business office can help.', 'Fort Bragg')).toEqual([]);
  });

  it('a possessive place is the same place, and another installation\'s record never grounds an office (Codex #3370)', async () => {
    const { ungroundedOffices } = await import('./grounding');
    expect(ungroundedOffices("Contact Fort Bragg's small business office.", 'Fort Bragg small business office')).toEqual([]);
    expect(ungroundedOffices('Contact Fort Bragg small business office.', '{"installation":"Fort Bragg"}\n{"office":"Fort Liberty small business office"}')).toEqual(['Fort Bragg small business office']);
    expect(ungroundedOffices('Contact Fort Bragg small business office.', '[{"installation":"Fort Bragg"},{"office":"Fort Liberty small business office"}]')).toEqual(['Fort Bragg small business office']);
    expect(ungroundedOffices('Contact Fort Bragg small business office.', '{"office":"Small Business Office","installation":"Fort Bragg"}')).toEqual([]);
  });

  it('office names ground order-free inside one short evidence field, with SAM abbreviations spelled out', async () => {
    
    // SAM's reversed order and abbreviations (no held-out wording: Savannah, Bliss, Lejeune).
    expect(ungroundedNames('Call the Savannah District.', '{"office":"US ARMY ENGINEER DISTRICT SAVANNAH"}')).toEqual([]);
    expect(ungroundedNames('Call the Savannah District.', '{"office":"W072 ENDIST SAVANNAH"}')).toEqual([]);
    expect(ungroundedNames('Ask the Fort Bliss Garrison.', 'awarding office: FT BLISS GARRISON CONTRACTING')).toEqual([]);
    // Only the office code, or the words spread over different records or a long description: still flagged.
    expect(ungroundedNames('Call the Savannah District.', '{"office_code":"W912HN"}')).toEqual(['Savannah District']);
    expect(ungroundedNames('Call the Savannah Valley District.', '{"city":"Savannah"}\n{"name":"Valley Supply"}')).toEqual(['Savannah Valley District']);
    expect(ungroundedNames('Call the Savannah Valley District.', `{"description":"Work in Savannah ${'x '.repeat(80)} near the Valley"}`)).toEqual(['Savannah Valley District']);
    // "12 ft wide" stays feet; lower-case place-office names are seen too.
    expect(ungroundedNames('Contact the camp lejeune garrison.', 'NAICS 561720')).toEqual(['camp lejeune garrison']);
    expect(ungroundedNames('Contact the camp lejeune garrison.', 'CAMP LEJEUNE GARRISON')).toEqual([]);
    expect(ungroundedNames('Ask the Fort Wide District.', 'a 12 ft wide gate at the district')).toEqual(['Fort Wide District']);
  });

  it('"Call <name>" is a contact context (Codex #3370)', async () => {
    const { ungroundedPeople } = await import('./grounding');
    expect(ungroundedPeople('Call John Doe.', '')).toEqual(['John Doe']);
    expect(ungroundedPeople('Call John Doe.', 'John Doe')).toEqual([]);
  });

  it('upper-case section labels are not acronyms (Codex #3370)', async () => {
    const { ungroundedAcronyms } = await import('./grounding');
    expect(ungroundedAcronyms('## CONTACT\nContact the agency.\n## SOURCES\nSee the linked records.\n**SUMMARY:** done', '')).toEqual([]);
    expect(ungroundedAcronyms('## CONTACT\nCall the DPW.', '')).toEqual(['DPW']);
  });

  it('an unsupported three-part name is checked whole; markdown does not split a name (Codex #3370)', async () => {
    const { ungroundedPeople } = await import('./grounding');
    expect(ungroundedPeople('Contact John Quincy Smith, Small Business Specialist.', 'John Quincy Jones')).toEqual(['John Quincy Smith']);
    expect(ungroundedPeople('Contact John Quincy Smith, Small Business Specialist.', 'John Smith')).toEqual([]);
    expect(ungroundedPeople('Contact John **Doe**, Small Business Specialist.', '')).toEqual(['John Doe']);
    expect(ungroundedPeople('Contact [John Doe](mailto:jd@x.mil), Small Business Specialist.', 'John Doe')).toEqual([]);
  });

  it('a long installation name is read whole; a label colon still ties the place (Codex #3370)', async () => {
    const { ungroundedOffices } = await import('./grounding');
    const ev = 'Naval Air Station Jacksonville small business office';
    expect(ungroundedOffices('Contact the small business office at Naval Air Station Pensacola.', ev)).toEqual(['small business office at Naval Air Station Pensacola']);
    expect(ungroundedOffices('Contact the small business office at Naval Air Station Jacksonville.', ev)).toEqual([]);
    expect(ungroundedOffices('**Fort Bragg:** Small Business Office', 'Fort Bragg')).toEqual(['Fort Bragg Small Business Office']);
    expect(ungroundedOffices('**Fort Bragg:** Small Business Office', 'Fort Bragg Small Business Office')).toEqual([]);
    expect(ungroundedOffices('Contact: Small Business Office', 'nothing')).toEqual([]);
  });

  it('FT in the evidence is Fort; a lone instruction word is not the place (Codex #3370)', async () => {
    const { ungroundedOffices } = await import('./grounding');
    expect(ungroundedOffices('Contact Fort Bragg small business office.', 'FT BRAGG small business office')).toEqual([]);
    expect(ungroundedOffices('Contact Small Business Office at Fort Bragg.', 'Fort Bragg')).toEqual(['Small Business Office at Fort Bragg']);
    expect(ungroundedOffices('Contact Small Business Office at Fort Bragg.', 'Fort Bragg Small Business Office')).toEqual([]);
  });

  it('a following sentence does not join the place; a compound surname is checked whole (Codex #3370)', async () => {
    const { ungroundedOffices, ungroundedPeople } = await import('./grounding');
    expect(ungroundedOffices('Contact the small business office at Fort Bragg. Email them for details.', 'Fort Bragg small business office')).toEqual([]);
    expect(ungroundedOffices('Contact the small business office at Ft. Bragg today.', 'FT BRAGG small business office')).toEqual([]);
    expect(ungroundedOffices('Contact the small business office at Fort Bragg. Email them.', 'Fort Liberty small business office')).toEqual(['small business office at Fort Bragg']);
    expect(ungroundedPeople('Contact John Doe-Smith, Small Business Specialist.', 'John Smith')).toEqual(['John Doe-Smith']);
    expect(ungroundedPeople('Contact John Doe-Smith, Small Business Specialist.', 'John Doe-Smith')).toEqual([]);
    expect(ungroundedPeople('Contact John Doe-Smith, Small Business Specialist.', 'Doe-Smith, John')).toEqual([]);
  });

  it('order-free grounding is for office names only; pretty-printed JSON stays one record (Codex #3370)', async () => {
    const { ungroundedOffices } = await import('./grounding');
    expect(ungroundedNames('River Stone LLC is the incumbent.', '{"company":"Stone River LLC"}')).toEqual(['River Stone LLC']);
    expect(ungroundedNames('River Stone Services is the incumbent.', '{"company":"Stone River Services"}')).toEqual(['River Stone Services']);
    expect(ungroundedNames('Call the Savannah District.', JSON.stringify({ office: 'US ARMY ENGINEER DISTRICT SAVANNAH' }, null, 2))).toEqual([]);
    const pretty = JSON.stringify({ office: 'Small Business Office', installation: 'Fort Bragg' }, null, 2);
    expect(ungroundedOffices('Contact Fort Bragg small business office.', pretty)).toEqual([]);
    expect(ungroundedOffices('Contact Fort Bragg small business office.', JSON.stringify([{ office: 'Small Business Office' }, { installation: 'Fort Bragg' }], null, 2)))
      .toEqual(['Fort Bragg small business office']);
    // An unclosed brace in prose leaves the lines as they were.
    expect(ungroundedOffices('Contact Fort Bragg small business office.', 'note {\nSmall Business Office\nFort Bragg')).toEqual(['Fort Bragg small business office']);
  });

  it('markdown around the place and full middle names do not change the result (Codex #3370)', async () => {
    const { ungroundedOffices, ungroundedPeople } = await import('./grounding');
    expect(ungroundedOffices('Contact **Fort Bragg** small business office.', 'Fort Bragg')).toEqual(['Fort Bragg small business office']);
    expect(ungroundedOffices('Contact [Fort Bragg](https://x.mil) small business office.', 'Fort Bragg')).toEqual(['Fort Bragg small business office']);
    expect(ungroundedPeople('Contact John Michael Smith, Small Business Specialist.', 'Smith, John Michael')).toEqual([]);
    expect(ungroundedPeople('Contact John Michael Smith, Small Business Specialist.', 'John Michael Smith')).toEqual([]);
    expect(ungroundedPeople('Contact John Michael Smith, Small Business Specialist.', 'NAICS 561720')).toEqual(['John Michael Smith']);
  });

  it('a name suffix is not the surname; a place in the previous sentence is not tied to the office (Codex #3370)', async () => {
    const { ungroundedPeople, ungroundedOffices } = await import('./grounding');
    expect(ungroundedPeople('Contact John Doe Jr., Small Business Specialist.', 'John Smith Jr.')).toEqual(['John Doe']);
    expect(ungroundedPeople('Contact John Doe Jr., Small Business Specialist.', 'POC: John Doe Jr.')).toEqual([]);
    expect(ungroundedPeople('Contact John Doe, Small Business Specialist.', 'Doe, John Jr')).toEqual([]);
    expect(ungroundedOffices('The buyer is Fort Bragg. Small Business Office contacts were not returned.', 'Fort Bragg')).toEqual([]);
    expect(ungroundedOffices('Call the Ft. Bragg Small Business Office.', 'Fort Bragg')).toEqual(['Ft. Bragg Small Business Office']);
  });

  it('a sentence that reports the office as missing from the results is a gap, not a claim (Codex #3370)', async () => {
    const { ungroundedOffices } = await import('./grounding');
    expect(ungroundedOffices('The small business office at Fort Bragg was not returned by the tools.', 'Fort Bragg')).toEqual([]);
    expect(ungroundedOffices('The tools did not return the Fort Bragg Small Business Office.', 'Fort Bragg')).toEqual([]);
    expect(ungroundedOffices('No small business office at Fort Bragg was found in the results.', 'Fort Bragg')).toEqual([]);
    // The gap must be about the office itself: another missing detail in the same sentence does not excuse a claim.
    expect(ungroundedOffices('The phone number was not returned, but the Fort Bragg small business office can help.', 'Fort Bragg')).toEqual(['Fort Bragg small business office']);
    expect(ungroundedOffices('No phone came back; the Fort Bragg Small Business Office is your contact.', 'Fort Bragg')).toEqual(['Fort Bragg Small Business Office']);
    // The gap is per sentence: the next sentence's claim is still checked.
    expect(ungroundedOffices('No contacts came back. Call the Fort Bragg Small Business Office.', 'Fort Bragg')).toEqual(['Fort Bragg Small Business Office']);
  });

  it('stated gaps: domains, U.S., dotted places and the rewrite\'s own wording are not split or missed (Neon #3370)', async () => {
    const { ungroundedOffices } = await import('./grounding');
    for (const a of [
      'The Fort Bragg Small Business Office on SAM.gov was not returned by the tools.',
      'The tools did not return SAM.gov records for the Fort Bragg Small Business Office.',
      'The Fort Bragg Small Business Office at U.S. Army Garrison was not returned.',
      'The records Mindy searched do not show a Fort Bragg Small Business Office.',
      'The records Mindy searched do not show a Small Business Office at Fort Bragg.',
      'The Fort Bragg Small Business Office does not appear in the tool results.',
      'No Ft. Bragg small business office was found in the results.',
    ]) expect(ungroundedOffices(a, 'Fort Bragg')).toEqual([]);
    expect(ungroundedOffices('No St. Louis small business office was found in the results.', 'St. Louis')).toEqual([]);
    // ", so" and ", and" start a new clause: the gap is about the contacts, the claim about the office.
    expect(ungroundedOffices('No contacts came back, so call the Fort Bragg Small Business Office.', 'Fort Bragg')).toEqual(['Fort Bragg Small Business Office']);
    expect(ungroundedOffices('No phone number was returned, and the Fort Bragg Small Business Office can help.', 'Fort Bragg')).toEqual(['Fort Bragg Small Business Office']);
  });

  it('an agency in front of the office does not hide the place after it; "at the <Place>" is checked (Neon #3370)', async () => {
    const { ungroundedOffices } = await import('./grounding');
    expect(ungroundedOffices('Call the USACE Small Business Office at Fort Bragg.', 'Fort Bragg')).toEqual(['Small Business Office at Fort Bragg']);
    expect(ungroundedOffices('Call the DoD Small Business Office at Fort Bragg.', 'Fort Bragg')).toEqual(['Small Business Office at Fort Bragg']);
    expect(ungroundedOffices('Contact the VA Small Business Office at Tampa.', 'Tampa')).toEqual(['Small Business Office at Tampa']);
    expect(ungroundedOffices('Contact the Air Force Small Business Office at Wright-Patterson.', 'Wright-Patterson')).toEqual(['Small Business Office at Wright-Patterson']);
    expect(ungroundedOffices('Contact the Marine Corps Small Business Office at Camp Lejeune.', 'Camp Lejeune')).toEqual(['Small Business Office at Camp Lejeune']);
    expect(ungroundedOffices('Contact the Small Business Office at the Fort Worth District.', 'Fort Worth District')).toEqual(['Small Business Office at Fort Worth District']);
    expect(ungroundedOffices('Reach out to the Small Business Office for the Savannah District.', 'Savannah District')).toEqual(['Small Business Office at Savannah District']);
    // Grounded: office and place in one record.
    expect(ungroundedOffices('Call the USACE Small Business Office at Fort Bragg.', 'Fort Bragg Small Business Office, sb@example.mil')).toEqual([]);
  });

  it('GovCon terms, labels and whole agencies are not places (Neon #3370)', async () => {
    const { ungroundedOffices } = await import('./grounding');
    for (const a of [
      'Contact the Small Business Office for NAICS 561720.',
      'Contact the Small Business Office for SDVOSB set-asides.',
      'Contact the Small Business Office in Q4 FY2026.',
      'Ask the Small Business Office - Request a capability briefing.',
      '**Primary Target:** Small Business Office',
      '**Recommended:** Small Business Office',
      'Contact the U.S. Army Small Business Office.',
      'Contact the U.S. Navy Small Business Office.',
      'Contact the Coast Guard Small Business Office.',
      'Contact the Space Force Small Business Office.',
      'Contact the Department of Veterans Affairs Small Business Office.',
      'Contact the Department of Homeland Security Small Business Office.',
    ]) expect(ungroundedOffices(a, '')).toEqual([]);
    // A Title-Case place prefix that is also vocabulary is still a place (Codex #3370).
    expect(ungroundedOffices('Contact the small business office at Ft. Bragg.', 'Ft. Bragg')).toEqual(['small business office at Ft. Bragg']);
    expect(ungroundedOffices('Contact the small business office in New York.', 'New York')).toEqual(['small business office at New York']);
    // A place label still ties the office.
    expect(ungroundedOffices('**Fort Bragg:** Small Business Office', '')).toEqual(['Fort Bragg Small Business Office']);
  });

  it('an outer JSON wrapper is not part of the first record (Neon #3370)', async () => {
    const { ungroundedOffices } = await import('./grounding');
    expect(ungroundedOffices('Contact Fort Bragg small business office.', '{"query":"Fort Bragg","results":[{"office":"Fort Liberty small business office"}]}')).toEqual(['Fort Bragg small business office']);
  });

  it('people: suffixes keep the sentence end, roles after a name, Mc/O\' surnames, one record (Neon #3370)', async () => {
    const { ungroundedPeople } = await import('./grounding');
    expect(ungroundedPeople('Call John Doe Jr. They handle HVAC.', 'POC: John Doe Jr.')).toEqual([]);
    expect(ungroundedPeople('Call John Doe Jr. He leads the office.', 'POC: John Doe Jr.')).toEqual([]);
    expect(ungroundedPeople('Contact John Doe, Sr. Advisor for small business.', 'John Doe')).toEqual([]);
    expect(ungroundedPeople('Contact **John Smith** Senior Buyer at john.smith@va.gov.', 'John Smith')).toEqual([]);
    expect(ungroundedPeople('Contact **John Smith** Branch Chief at john.smith@va.gov.', 'John Smith')).toEqual([]);
    expect(ungroundedPeople('Contact **John Smith** Executive Officer at john.smith@va.gov.', 'John Smith')).toEqual([]);
    expect(ungroundedPeople('Contact John Michael McDonald, Small Business Specialist.', 'McDonald, John Michael')).toEqual([]);
    expect(ungroundedPeople("Contact John Michael O'Brien, Small Business Specialist.", "O'Brien, John Michael")).toEqual([]);
    expect(ungroundedPeople('Contact John Quincy McDonald, Small Business Specialist.', 'John Quincy Jones')).toEqual(['John Quincy McDonald']);
    expect(ungroundedPeople('Contact John O’Brien, Small Business Specialist.', '')).toEqual(['John O’Brien']);
    // First and last name from two different records never make one person.
    expect(ungroundedPeople('Contact John Doe, Small Business Specialist.', 'Agency: Camp Doe\nJohn Smith')).toEqual(['John Doe']);
    // Title-Case terms that start with a first name are not people.
    expect(ungroundedPeople('Contact Patrick Space Force Base at sb@spaceforce.mil.', 'PATRICK SFB sb@spaceforce.mil')).toEqual([]);
    expect(ungroundedPeople('Contact the contracting officer for Bill Rate details.', '')).toEqual([]);
    expect(ungroundedPeople('Contact the contracting officer about Grace Period extensions.', '')).toEqual([]);
    expect(ungroundedPeople('Contact the contracting officer about Mark Up rules.', '')).toEqual([]);
  });

  it('acronyms: hyphenated to a lower-case word, common GovCon forms, Roman numerals, shouted headings (Neon #3370)', async () => {
    const { ungroundedAcronyms } = await import('./grounding');
    expect(ungroundedAcronyms('Contact the IMCOM-level office for DPW-managed work.', '')).toEqual(['IMCOM', 'DPW']);
    expect(ungroundedAcronyms('Check the CLIN, PIID, ATO, IFB, OMB, USSF, SF 330 and DD 254 by 5 PM EDT, CDT, PDT or PT.', '')).toEqual([]);
    expect(ungroundedAcronyms('SBIR Phase II and Phase III awards under Tier IV.', '')).toEqual([]);
    expect(ungroundedAcronyms('## HIGH PRIORITY\n## ACTION ITEMS\n**NO RECORDS FOUND**', '')).toEqual([]);
    expect(ungroundedAcronyms('The domain ACME.com is not an acronym claim.', '')).toEqual([]);
  });

  it('groundingViolations carries all three', async () => {
    const { groundingViolations } = await import('./grounding');
    const v = groundingViolations('Contact: John Doe at the Fort Bragg Small Business Office via IMCOM.', ev);
    expect(v).toEqual(expect.arrayContaining(['acronym not in the tool results: IMCOM', 'office not named in the tool results: Fort Bragg Small Business Office', 'person not in the tool results: John Doe']));
  });

  it('Step 44 (AP-H1 / AP-H9): cabinet acronyms (HHS) and person names after a comma are never misread as ungrounded places', async () => {
    const { ungroundedOffices } = await import('./grounding');
    expect(ungroundedOffices('| HHS small business office, osdbu@hhs.gov, (202) 690-7300 |', '')).toEqual([]);
    expect(ungroundedOffices('| DHS small business office, Dina Thompson, Director [4] |', '')).toEqual([]);
    expect(ungroundedOffices('| DHS small business office, John Smith |', '')).toEqual([]);
    // Genuine place after comma still flags when ungrounded (including places starting with a first name or followed by a labeled role).
    expect(ungroundedOffices('Small Business Office, Fort Bragg', '')).toEqual(['Small Business Office at Fort Bragg']);
    expect(ungroundedOffices('Small Business Office, Fort Bragg, Director: Jane Doe', '')).toEqual(['Small Business Office at Fort Bragg']);
    expect(ungroundedOffices('Small Business Office, Fort Bragg (POC: Jane Doe)', '')).toEqual(['Small Business Office at Fort Bragg']);
    expect(ungroundedOffices('Small Business Office, Virginia Beach', '')).toEqual(['Small Business Office at Virginia Beach']);
    expect(ungroundedOffices('Small Business Office, Walter Reed', '')).toEqual(['Small Business Office at Walter Reed']);
    expect(ungroundedOffices('Small Business Office, Austin TX', '')).toEqual(['Small Business Office at Austin TX']);
    expect(ungroundedOffices('Small Business Office, Patrick SFB', '')).toEqual(['Small Business Office at Patrick SFB']);
    expect(ungroundedOffices('Small Business Office, NAS Pensacola, Director', '')).toEqual(['Small Business Office at NAS Pensacola']);
    expect(ungroundedOffices('Small Business Office, MCB Camp Lejeune, Director', '')).toEqual(['Small Business Office at MCB Camp Lejeune']);
  });
});
