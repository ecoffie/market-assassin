/**
 * Offline replay tests for the 2026-12-13 gate re-run failures (Eric: "fix all the bugs ... so the next run is a
 * confirmation"). Every answer line and tool-result fragment below is cut from a saved re-run trace (public award data),
 * case and run named on each test. Each test shows the current harness raises the violation that drives the one
 * claim-fix rewrite, or the in-loop step, for that failure; and the false-positive tests show passing answers stay clean.
 */
import { describe, expect, it } from 'vitest';
import { claimViolations, createHarness } from './index';
import { nameViolations } from './names';
import { claimFixV2, firstValueStyle, requirementsForV2 } from './requirements';
import {
  asksRecentAward, dataDateWording, roundedFigures, keywordAnswerIssues, lagApplies, keywordsNarrowedByCaller, missingDataCutoff, noneClaimsInListing, ungroundedVehicles, unsupportedIds,
} from './checks';

const RECORD = '{"contract_id":"CONT_AWD_15JA6623F00000024_1501_47QREA22D001L_4732","piid":"15JA6623F00000024","incumbent_name":"CONCORD PROFESSIONAL SERVICES, INC.","description":"FRAUD EXAMINER INVESTIGATOR SERVICES","total_obligation":507509.08,"period_of_performance_current_end":"2027-03-14","place_of_performance_state":"TN"}';
const R1_Q = 'Federal contracts expiring in the next 18 months in Tennessee, Mississippi or Arkansas for temporary staffing, clerical, admin and warehouse work';

describe('r10:R1 run 1: a typo\'d contract number', () => {
  const answer = '| DOJ, Knoxville TN (15JA7523F00000024) | Fraud examiner investigators (temp staffing) | 2027-03-14 | $507,509.08 |';
  it('flags the number and names the record it should be', () => {
    expect(unsupportedIds(answer, RECORD)).toEqual(['identifier not in the tool results: 15JA7523F00000024 (the record shows 15JA6623F00000024)']);
  });
  it('passes the number copied from the record, and ids the customer gave', () => {
    expect(unsupportedIds(answer.replace('15JA7523', '15JA6623'), RECORD)).toEqual([]);
    expect(unsupportedIds('Tell me about W912DY26R0001.', '', 'Tell me about W912DY26R0001')).toEqual([]);
  });
  it('does not read standards or fiscal years as ids', () => {
    expect(unsupportedIds('Meets NIST-800-171 and ISO-9001-2015 in FY2026-FY2027.', RECORD)).toEqual([]);
  });
  it('the fix note asks to copy the number from the record', () => {
    expect(claimFixV2(unsupportedIds(answer, RECORD))).toMatch(/Copy each number exactly from the record/);
  });
});

describe('r10:R1 runs 1 and 3: "none found" inside an answer that lists records', () => {
  const listing = '| 89243124CSC000172 | ... |\n| W91YTZ24P0018 | ... |\n| 15JA7523F00000009 | ... |\n';
  it('flags the slice sentence on a coming-back answer', () => {
    const v = noneClaimsInListing(`${listing}- **Arkansas, admin support (561110):** none found under the screen.`, 'recompete');
    expect(v).toHaveLength(1);
    expect(v[0]).toMatch(/none found under the screen/);
    expect(noneClaimsInListing(`${listing}A web search for the Procurement List entry returned nothing, so I could not confirm the listing.`, 'recompete')).toHaveLength(1);
  });
  it('is quiet on other question types and on answers that list fewer than 3 records', () => {
    expect(noneClaimsInListing(`${listing}- **Coming soon (forecasts):** none found for Fort Liberty.`, 'event_plan')).toEqual([]);
    expect(noneClaimsInListing('W91YTZ24P0018. No records matched for Arkansas.', 'recompete')).toEqual([]);
  });
  it('the fix note gives wording the reader cannot take as "nothing exists"', () => {
    const note = claimFixV2(noneClaimsInListing(`${listing}None were found for Arkansas.`, 'recompete'));
    expect(note).toMatch(/the records Mindy searched do not show any for it/);
    expect(note).toMatch(/Do not use "none found"/);
  });
});

describe('r10:R10 run 1: a recent Defense award "not found" without the delay window', () => {
  const q = 'Who won the Navy business management support services contract in October 2026?';
  const today = new Date('2026-12-13T15:00:00Z');
  const answer = 'I still could not identify the October 2026 winner. Defense contract data is published on a 90-day delay, so recent awards may not be published yet.';
  it('reads October 2026 as recent on 2026-12-13, and a 2024 award or a market question as not', () => {
    expect(asksRecentAward(q, today)).toBe(true);
    expect(asksRecentAward('Who won the Navy business management contract in October 2024?', today)).toBe(false);
    expect(asksRecentAward('Where is the least competition for roofing?', today)).toBe(false);
  });
  it('asks for the window line on a Defense buyer, with no data date', () => {
    expect(missingDataCutoff(q, answer, '{"as_of":"2026-12-13"}', today)).toEqual(['recent award question without the reporting-delay window: add that awards newer than about 90 days may not be published yet']);
    const note = claimFixV2(missingDataCutoff(q, answer, '', today));
    expect(note).toMatch(/newer than about 90 days may not be published yet/);
    expect(note).toMatch(/Give no data date/);
  });
  it('no delay line for a civilian buyer, or when the tool says the delay does not apply (Codex review)', () => {
    expect(missingDataCutoff('Who won the VA janitorial award last month?', 'No award found.', '{"results":[]}', today)).toEqual([]);
    expect(lagApplies('Who won the Navy award last month?', '{"_meta":{"lag":{"rule":"dod_90_day","applies":false}}}')).toBe(false);
    expect(lagApplies('Who won the VA award last month?', '{"_meta":{"lag":{"rule":"dod_90_day","applies":"unknown"}}}')).toBe(true);
  });
  it('Defense fallback only for months inside the last 90 days; a tool-reported delay keeps the wider window (Codex review)', () => {
    const july = 'Who won the Navy janitorial award in July 2026?';
    expect(missingDataCutoff(july, 'The records searched do not identify a winner.', '{"results":[]}', today)).toEqual([]);
    expect(missingDataCutoff(july, 'The records searched do not identify a winner.', '{"_meta":{"lag":{"applies":true}}}', today)).toHaveLength(1);
    expect(missingDataCutoff('Who won the Navy janitorial award in September 2026?', 'No winner found.', '{"results":[]}', today)).toHaveLength(1);
    expect(missingDataCutoff('Who won the Navy janitorial award in January 2027?', 'No winner found.', '{"results":[]}', today)).toEqual([]);
  });
  it('is quiet when the answer already names the window', () => {
    expect(missingDataCutoff(q, `${answer} Awards newer than about 90 days may not appear yet.`, '', today)).toEqual([]);
  });
});

describe('bench:B4 run 2: a vehicle named from an id prefix', () => {
  const ev = '{"contract_id":"CONT_AWD_36C24625F0152_3600_GS07F217CA_4732","piid":"36C24625F0152","incumbent_name":"SIEMENS INDUSTRY INC"}';
  it('flags "GSA Schedule" when no result names it', () => {
    expect(ungroundedVehicles('The VA Durham order is a GSA Schedule order held by Siemens.', ev)).toEqual(['vehicle not named in the tool results: GSA Schedule']);
    expect(claimFixV2(['vehicle not named in the tool results: GSA Schedule'])).toMatch(/an order under contract <the parent vehicle number in the record>/);
  });
  it('passes when the customer or a result names it (r10:R9 asks about GSA Schedules)', () => {
    expect(ungroundedVehicles('GSA Schedules carry 40% of it.', 'How much 561320 spending runs through GSA Schedules vs VA BPAs?')).toEqual([]);
  });
});

describe('r10:R6: keywords', () => {
  const narrowed = '{"keywords":["warehouse worker"],"occupational_titles":[{"keyword":"staffing specialist","kind":"occupation","sources":[{"type":"calc_labor_category","n":26}]},{"keyword":"warehouse worker","kind":"occupation","sources":[]},{"keyword":"administrative clerical","kind":"occupation","sources":[]},{"keyword":"order clerk","kind":"occupation","sources":[]},{"keyword":"forklift operator","kind":"occupation","sources":[]}],"excluded_terms":{"locations":["memphis","tennessee"],"brand":[]},"naics_used":[{"code":"561320","title":"Temporary Help Services","via":"caller"}]}';
  const q = 'Keywords for a light industrial, clerical and warehouse staffing firm in Memphis';
  it('routes to the keywords type', () => { expect(requirementsForV2(q).type).toBe('keywords'); });
  it('a call narrowed to a NAICS the customer never gave is redone once, without it', () => {
    expect(keywordsNarrowedByCaller(q, [narrowed])).toBe(true);
    expect(keywordsNarrowedByCaller('Keywords for NAICS 561320 staffing', [narrowed])).toBe(false);
    expect(keywordsNarrowedByCaller(q, [narrowed.replace('"via":"caller"', '"via":"naics_vocabulary top code for \\"warehouse\\""')])).toBe(false);
    const h = createHarness(q);
    const first = h.onAnswer('- warehouse worker', [{ tool: 'derive_company_keywords', result_excerpt: narrowed }]);
    expect(first).toMatch(/Call derive_company_keywords once more WITHOUT naics/);
    const second = h.onAnswer('- warehouse worker', [{ tool: 'derive_company_keywords', result_excerpt: narrowed }]);
    expect(second ?? '').not.toMatch(/once more WITHOUT naics/);
  });
  it('flags an excluded place in any list line, and job titles left out', () => {
    const answer = '- warehouse worker\n- staffing specialist\n**Notes**\n- "Memphis" and "Tennessee" were excluded from the keywords.';
    const v = keywordAnswerIssues(answer, [narrowed]);
    expect(v[0]).toMatch(/place names in list lines \(memphis, tennessee\)/);
    expect(v[1]).toMatch(/job titles the tool returned are missing: administrative clerical, order clerk, forklift operator/);
    expect(keywordAnswerIssues('- warehouse worker\n- staffing specialist\n- order clerk\n- forklift operator', [narrowed])).toEqual([]);
  });
});

describe('first value (traj cases): the trajectory grader\'s own rules', () => {
  it('traj:find-i-sell-to-buyer run 3: NAICS and PSC the customer did not use', () => {
    expect(firstValueStyle('Matched on NAICS 561720 and PSCs S201, S206.', 'I sell janitorial services and want to sell to the VA')).toEqual(['first answer: terms the customer did not use: NAICS, PSC']);
  });
  it('traj:find-cyber-socom run 2: a second question ("Do you want me to set that up?")', () => {
    expect(firstValueStyle('Which sounds closest to what you sell?\nDo you want me to set that up?', 'I sell cybersecurity services and want to work with SOCOM')).toEqual(['first answer: 2 questions; keep only one']);
  });
  it('a status question before first value', () => {
    expect(firstValueStyle('Are you SDVOSB certified?', 'I sell roofing')[0]).toMatch(/a question about the company's status/);
  });
  it('traj:find-who-buys routes to first value (find_opportunities only)', () => {
    const h = createHarness('Who buys commercial roofing in the federal government?');
    expect(h.type).toBe('first_value');
    expect(h.onlyTools).toEqual(['find_opportunities']);
  });
  it('r10:R9 ("how much ... vs ...") stays on full research, not first value', () => {
    expect(requirementsForV2('How much 561320 spending runs through GSA Schedules vs VA BPAs vs agency IDIQs?').type).toBe('general');
  });
});

describe('name check: fewer false flags, same catches (re-run replay: 14 flags on passing answers before)', () => {
  const ev = 'MARFRAN CLEANING LLC | HP GROUP LLC | CAMP LEJEUNE | FORT BRAGG | WOMACK ARMY MEDICAL CENTER | ACI FEDERAL INC | JOB CORPS';
  it.each([
    ['Incumbent MARFRAN CLEANING LLC holds it.'],
    ["HP GROUP LLC's Camp Lejeune order is small."],
    ['Work at Fort Bragg and Wilmington.'],
    ['Womack Army Medical Center O&M runs to 2027.'],
    ['ACI FEDERAL INC Job Corps support.'],
  ])('passes %s', (a) => { expect(nameViolations(a, ev)).toEqual([]); });
  it('still catches an invented office, with or without an acronym in front', () => {
    expect(nameViolations('Contact the Fort Worth District.', ev)).toHaveLength(1);
    expect(nameViolations('Contact USACE Fort Worth District.', ev)).toHaveLength(1);
  });
  it('never trims an upper-case word that is part of a company name (Codex review)', () => {
    expect(nameViolations('ACME CLEANING LLC holds it.', 'MARFRAN CLEANING LLC')).toHaveLength(1);
    expect(nameViolations('USDA Forest Service buys it.', 'FOREST SERVICE')).toEqual([]);
    expect(nameViolations('Smith and Jones LLC holds it.', 'JONES LLC')).toHaveLength(1);
    expect(nameViolations("Smith's Cleaning LLC holds it.", 'CLEANING LLC')).toHaveLength(1);    // A word that looks like a legal suffix inside a name is part of it (Codex review at 9d6b8e8ad).
    expect(nameViolations('Company Store LLC holds it.', 'STORE LLC')).toHaveLength(1);
    expect(nameViolations('Company Store LLC holds it.', 'COMPANY STORE LLC')).toEqual([]);
  });
  it('reads a buyer\'s short title and a trailing kind of work (re-run 3, traj:find-wheres-the-money, all 3 runs)', () => {
    const ev = '{"buyer":"Office of the Chief Financial Officer"} {"buyer":"Forest Service"}';
    expect(nameViolations('The Office of the CFO buys repairs. Forest Service HVAC work repeats.', ev)).toEqual([]);
    expect(nameViolations('The Office of the CIO buys repairs.', ev)).toHaveLength(1);
    expect(nameViolations('Bureau of Reclamation HVAC work repeats.', ev)).toHaveLength(1);
  });
});

describe('confirm run 4 (5686c1176): two misses the claim check let through', () => {
  it('r10:R7 run 1: "about $44 per hour at market median" next to a table cell "$44.08" under Hourly', () => {
    const answer = '**GSA CALC+ ceiling rates: about $44 per hour at market median.**\n\n| Rate | Hourly |\n|---|---|\n| Competitive (market median) | $44.08 |';
    expect(roundedFigures(answer)).toEqual(['rounded figure: "about $44" is $44.08 elsewhere in the answer']);
    // A scale unit still never pairs with a plain or per-hour figure.
    expect(roundedFigures('Market median obligations about $44 million.\n| Competitive (market median) | $44.08 |')).toEqual([]);
    // Another measure after the figure does not pair with the median.
    expect(roundedFigures('| Competitive (market median) | $44.08 |\n\nVendors with the most matching rates: EPS Corporation (average about $44 per hour, 8 records).')).toEqual([]);
  });
  it('r10:R1 run 2: a link label "Fort Campbell W91YTZ24P0018" is the place, not a new name', () => {
    const ev = '{"place":"FORT CAMPBELL","piid":"W91YTZ24P0018"}';
    expect(nameViolations('Award links: [Fort Campbell W91YTZ24P0018](https://x).', ev)).toEqual([]);
    expect(nameViolations('Award links: [Fort Invented W91YTZ24P0018](https://x).', ev)).toHaveLength(1);
  });
});

describe('claimViolations on a whole saved answer (r10:R1 run 1 shape)', () => {
  it('raises the id and the none sentence together, so one rewrite fixes both', () => {
    const answer = '| 89243124CSC000172 | x |\n| W91YTZ24P0018 | y |\n| 15JA7523F00000024 | $507,509.08 |\n- **Arkansas, admin support:** none found under the screen.';
    const ev = `${RECORD} {"piid":"89243124CSC000172"} {"piid":"W91YTZ24P0018"}`;
    const v = claimViolations(R1_Q, 'recompete', answer, [{ tool: 'get_expiring_contracts', result_excerpt: ev }], { today: new Date('2026-12-13') });
    expect(v.some((x) => x.startsWith('identifier not in the tool results: 15JA7523F00000024'))).toBe(true);
    expect(v.some((x) => x.startsWith('says nothing was found while listing records'))).toBe(true);
  });
});

describe('re-run 3 failures (2026-12-13, preview 9cc154285)', () => {
  it('r10:R1 run 1: a listing table without contract numbers still counts as a listing; a decimal zero is not "0 awards"', () => {
    const table = ['| Buyer | Incumbent | Ends |', '|---|---|---|', '| DOJ | Concord | Sep 29, 2027 |', '| NASA | FEDSYNC | Sep 30, 2027 |', '| Army | IMS | Mar 31, 2027 |'].join('\n');
    const answer = `${table}\n- The AbilityOne check: a web search found nothing on abilityone.gov, so that status rests on the award record.\nConcord (Knoxville; $46.0 million across 58 awards).`;
    const out = noneClaimsInListing(answer, 'recompete', new Date('2026-12-13T15:00:00Z'));
    expect(out).toHaveLength(1);
    expect(out[0]).toMatch(/found nothing on abilityone/);
    expect(noneClaimsInListing(answer, 'general')).toEqual([]);
  });
  it('bench:B7 run 3: "are current through <date>" dates the data; "current period ends <date>" does not', () => {
    expect(dataDateWording('Several post custodial orders are current through January 31, 2027 [5].')).toEqual(['dates the data: "are current through"']);
    expect(dataDateWording('Their current period ends January 31, 2027 [5].')).toEqual([]);
    const note = claimFixV2(dataDateWording('Orders are current through January 31, 2027.'));
    expect(note).toMatch(/current period ends <date>/);
  });
  it('r10:R7 run 2: a rounded headline figure next to its exact twin is flagged; distinct figures are not', () => {
    const answer = '**Material Handler: market median about $44/hour**\n- Competitive (market median): $44.08/hr\n- Premium: $52.53/hr';
    expect(roundedFigures(answer)).toEqual(['rounded figure: "about $44" is $44.08 elsewhere in the answer']);
    expect(roundedFigures('Median $44.08/hr. Vendors average about $61 (KBR Wyle about $65.10 is higher).')).toEqual([]);
    expect(roundedFigures('Average rent about $2,500 a month; the record average is $2,500.40 a month.')).toEqual(['rounded figure: "about $2,500" is $2,500.40 elsewhere in the answer']);
  });
  it('r10:R7: a different unit or a different measure is not a rounded twin (Codex review)', () => {
    expect(roundedFigures('The contract budget is about $44 million. The material handler median is $44.08/hr.')).toEqual([]);
    expect(roundedFigures('Material Handler 3 runs about $45/hr. Material Handler 4: median $45.41/hr.')).toEqual([]);
  });
});

describe('name check on re-run 3 answers', () => {
  it('a long legal suffix, "R & D", a trailing state code, "-area" and a military service are not invented names', () => {
    expect(nameViolations('AllPro Staffnet LLC holds the VA order.', 'ALLPRO STAFFNET LIMITED-LIABILITY COMPANY')).toEqual([]);
    expect(nameViolations('Acme Widgets Inc holds it.', 'ACME WIDGETS INCORPORATED')).toEqual([]);
    expect(nameViolations('**R&D Maintenance Services** holds it.', 'R & D MAINTENANCE SERVICES INC')).toEqual([]);
    expect(nameViolations('Appointment clerks at Fort Campbell TN.', 'FORT CAMPBELL')).toEqual([]);
    expect(nameViolations('NASA at Stennis Space Center MS.', 'STENNIS SPACE CENTER')).toEqual([]);
    expect(nameViolations('Work for Fort Bragg-area buyers.', 'FORT BRAGG')).toEqual([]);
    expect(nameViolations('It is a Navy and Marine Corps buy, not Army.', 'CAMP LEJEUNE')).toEqual([]);
  });
  it('still flags a different company or place', () => {
    expect(nameViolations('Allied Staffnet LLC holds it.', 'ALLPRO STAFFNET LIMITED-LIABILITY COMPANY')).toHaveLength(1);
    expect(nameViolations('Appointment clerks at Fort Knox KY.', 'FORT CAMPBELL')).toHaveLength(1);
  });
});

describe('Gemini 4 Neon review of #3411 at 65dc4e81f: every counterexample', () => {
  const today = new Date('2026-12-13T15:00:00Z');
  it('1 (blocking): a figure in millions is never the rounded twin of a rate, either way round', () => {
    expect(roundedFigures('Total spend is about $44 million. Median hourly rate is $44.08/hr.')).toEqual([]);
    expect(roundedFigures('Ceiling is about $44M. Median hourly rate is $44.08/hr.')).toEqual([]);
    expect(roundedFigures('Award value is $44.08 million. Median rate is about $44/hr.')).toEqual([]);
    expect(roundedFigures('Median rent about $2500 a month; the record median is $2500.40 a month.')).toHaveLength(1);
  });
  it('2 (blocking): "~$44" is caught after a space, at the start and after a bracket', () => {
    expect(roundedFigures('Market median ~$44/hour. Competitive (market median): $44.08/hr')).toHaveLength(1);
    expect(roundedFigures('Median ~$44/hr vs median $44.08/hr')).toHaveLength(1);
    expect(roundedFigures('Median (~$44/hr). Exact median: $44.08/hr')).toHaveLength(1);
  });
  it('3: a state code after "of" is not trimmed; a service piece needs no grounding', () => {
    expect(nameViolations('Contact the Office of VA.', 'OFFICE OF SMALL BUSINESS')).toHaveLength(1);
    expect(nameViolations('Marine Corps and Camp Lejeune.', 'CAMP LEJEUNE')).toEqual([]);
    expect(nameViolations('Work at Naval Station HI.', 'NAVAL STATION NORFOLK')).toHaveLength(1);
    expect(nameViolations('Work at Marine Corps Base HI.', 'MARINE CORPS BASE CAMP LEJEUNE')).toHaveLength(1);
    expect(nameViolations('Marine Corps and Camp Invented.', 'CAMP LEJEUNE')).toHaveLength(1);
  });
  it('4: empty tables, a GFM separator without a trailing pipe, and past or window dates are not a listing', () => {
    expect(noneClaimsInListing('| State | Result |\n|---|---|\n| TN | None found |\n\n| NAICS | Result |\n|---|---|\n| 561320 | None found |', 'recompete', today)).toEqual([]);
    expect(noneClaimsInListing('Between December 13, 2026 and June 13, 2028, no expiring contracts were found. The prior award ended March 31, 2024.', 'recompete', today)).toEqual([]);
    expect(noneClaimsInListing('| Buyer | End\n|---|---\n| DOJ | Sep 2027\n| NASA | Oct 2027\nNone found for Arkansas.', 'recompete', today)).toEqual([]);
    expect(noneClaimsInListing('| Buyer | End\n|---|---\n| DOJ | Sep 2027\n| NASA | Oct 2027\n| Army | Mar 2027\nNone found for Arkansas.', 'recompete', today)).toHaveLength(1);
  });
});

describe('Gemini 4 Neon round 2 nits (#3411 at 9c34da1e2)', () => {
  const today = new Date('2026-12-13T15:00:00Z');
  it('a table row with a decimal zero still counts as a listed record', () => {
    expect(noneClaimsInListing('| Buyer | Info |\n|---|---|\n| DOJ | $46.0 million across 58 awards |\n| NASA | $12M |\n| Army | $8M |\nNone found for Arkansas.', 'recompete', today)).toHaveLength(1);
  });
  it('"U.S." counts as a service word, so "U.S. Naval Station HI" keeps its state code', () => {
    expect(nameViolations('Work at U.S. Naval Station HI.', 'US NAVAL STATION NORFOLK')).toHaveLength(1);
  });
});
