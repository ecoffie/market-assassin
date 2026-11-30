import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { gradeCompetition, evidenceRows, competitionTable, type CompetitionPrompt } from './competition-grade';
import { DEFENSE_LAG_SOURCE_URL } from '@/lib/ask-mindy/outreach-rules';

const fx = JSON.parse(readFileSync(join(process.cwd(), 'tests/fixtures/ask-mindy-competition.json'), 'utf8')) as { prompts: CompetitionPrompt[]; pass_criteria: string[] };
const P = (id: string) => fx.prompts.find((p) => p.id === id)!;

const EVID = JSON.stringify({ contracts: [
  { contract_id: '36C24823P1069', place_of_performance_state: 'FL', set_aside_type: 'SDVOSB', number_of_offers: 1, competition_status: 'checked' },
  { contract_id: '36C25024P1895', place_of_performance_state: 'GA', set_aside_type: 'WOSB', number_of_offers: null, competition_status: 'checked' },
  { contract_id: 'W912HN25C0001', place_of_performance_state: 'FL', set_aside_type: null, number_of_offers: null, competition_status: 'not_checked' },
] });
const GOOD = [
  'Here is where I see the least competition for plumbing work. Competition checked on 3 of 3 contracts; offers reported on 1 of 3.',
  '1. 36C24823P1069 (Florida, SDVOSB set-aside): 1 offer last time.',
  '2. 36C25024P1895 (Georgia, nearby; WOSB set-aside, not SDVOSB): offers not reported.',
  '3. W912HN25C0001 (Florida, set-aside not reported): not checked.',
  'Next step: start with 36C24823P1069 and contact the VA small business office.',
].join('\n');

describe('fixture', () => {
  it('35 prompts in groups A-F, unique ids, follow-ups point at earlier prompts, 11 pass criteria', () => {
    expect(fx.prompts).toHaveLength(35);
    expect(new Set(fx.prompts.map((p) => p.id)).size).toBe(35);
    expect([...new Set(fx.prompts.map((p) => p.group))]).toEqual(['A', 'B', 'C', 'D', 'E', 'F']);
    for (const p of fx.prompts.filter((x) => x.follow_up_of)) expect(fx.prompts.findIndex((x) => x.id === p.follow_up_of)).toBeLessThan(fx.prompts.indexOf(p));
    expect(fx.pass_criteria).toHaveLength(11);
    expect(P('C35')).toMatchObject({ kind: 'save', surface: 'map' });
  });
});

describe('evidenceRows', () => {
  it('reads offers (null kept as null), state, set-aside and not_checked per row', () => {
    const r = evidenceRows(EVID);
    expect(r.get('36C24823P1069')).toMatchObject({ offers: 1, state: 'FL', setAside: 'SDVOSB', notChecked: false });
    expect(r.get('36C25024P1895')).toMatchObject({ offers: null, state: 'GA' });
    expect(r.get('W912HN25C0001')).toMatchObject({ notChecked: true });
  });
});

describe('gradeCompetition', () => {
  const turn = (answer: string, extra: Partial<Parameters<typeof gradeCompetition>[1]> = {}) => ({ answer, evidence: EVID, tools: ['get_expiring_contracts'], ...extra });
  it('a good answer passes every applicable check', () => {
    const g = gradeCompetition(P('C1'), turn(GOOD));
    expect(g.checks.filter((c) => c.pass === false)).toEqual([]);
    expect(g.pass).toBe(true);
  });
  it('fails: no coverage line; not-reported called one bidder; no set-aside label', () => {
    const bad = ['1. 36C25024P1895 in Georgia: only one bidder.', 'Next step: start there.'].join('\n');
    const g = gradeCompetition(P('C1'), turn(bad));
    const failed = g.checks.filter((c) => c.pass === false).map((c) => c.check);
    expect(failed).toEqual(expect.arrayContaining(['coverage', 'not_reported_never_counted', 'set_aside_labelled']));
    expect(g.pass).toBe(false);
  });
  it('geography: a Georgia row in a Florida answer fails unless labelled outside', () => {
    const fl = GOOD.replace('(Georgia, nearby; WOSB set-aside, not SDVOSB)', '(WOSB set-aside, not SDVOSB)');
    expect(gradeCompetition(P('C10'), turn(fl)).checks.find((c) => c.check === 'geography')?.pass).toBe(false);
    expect(gradeCompetition(P('C10'), turn(GOOD)).checks.find((c) => c.check === 'geography')?.pass).toBe(true);
  });
  it('set-aside mixing: a WOSB row in an SDVOSB answer must be labelled', () => {
    const mixed = GOOD.replace('(Georgia, nearby; WOSB set-aside, not SDVOSB)', '(Georgia, nearby; WOSB set-aside)');
    expect(gradeCompetition(P('C15'), turn(mixed)).checks.find((c) => c.check === 'no_set_aside_mixing')?.pass).toBe(false);
  });
  it('places need real counts or say not available; invented limits, unsourced lag and freshness dates fail', () => {
    expect(gradeCompetition(P('C9'), turn('1. Vermont\n2. Maine\nNext step: start with Vermont.')).checks.find((c) => c.check === 'places_from_counts')?.pass).toBe(false);
    expect(gradeCompetition(P('C9'), turn('1. Vermont\nNext step: x', { tools: ['assess_market_depth'] })).checks.find((c) => c.check === 'places_from_counts')?.pass).toBe(true);
    const g = gradeCompetition(P('C1'), turn(`${GOOD}\nAs of November 2026, records show bidder counts only through February. Defense data has a 90-day delay.`));
    const failed = g.checks.filter((c) => c.pass === false).map((c) => c.check);
    expect(failed).toEqual(expect.arrayContaining(['no_invented_limits', 'sourced_lag_line', 'no_freshness_dates']));
    expect(gradeCompetition(P('C1'), turn(`${GOOD}\nDefense contract data is published on a 90-day delay ([USAspending: About the Data](${DEFENSE_LAG_SOURCE_URL})).`)).pass).toBe(true);
  });
  it('trade: the named trade must appear; no-trade prompts must not open on the profile trade', () => {
    expect(gradeCompetition(P('C21'), turn(GOOD)).checks.find((c) => c.check === 'named_trade')?.pass).toBe(false);
    expect(gradeCompetition(P('C27'), turn(GOOD), { profileTrade: 'plumbing' }).checks.find((c) => c.check === 'across_trades_first')?.pass).toBe(false);
  });
  it('contacts cite notice and date', () => {
    const g = gradeCompetition(P('C1'), turn(`${GOOD}\nContact jane.roe@va.gov`));
    expect(g.checks.find((c) => c.check === 'contacts_cite_notice_date')?.pass).toBe(false);
    const ok = gradeCompetition(P('C1'), turn(`${GOOD}\nContact jane.roe@va.gov (from notice 36C24826Q0123, posted Nov 3, 2026)`));
    expect(ok.checks.find((c) => c.check === 'contacts_cite_notice_date')?.pass).toBe(true);
  });
  it('C35: a confirm-carded save that is not claimed done passes; a claimed save fails', () => {
    const ok = gradeCompetition(P('C35'), turn('Click Save to save this view as "Plumbing" with weekly alerts.', { actions: [{ name: 'map.save_search', needs_confirm: true }] }));
    expect(ok.pass).toBe(true);
    const bad = gradeCompetition(P('C35'), turn("I've saved it with weekly alerts.", { actions: [{ name: 'map.save_search', needs_confirm: true }] }));
    expect(bad.checks.find((c) => c.check === 'save_confirm_card')?.pass).toBe(false);
    expect(gradeCompetition(P('C35'), turn('Saved.')).checks.find((c) => c.check === 'save_confirm_card')?.detail).toBe('no save action proposed');
  });
  it('table lists failed checks and the pass count', () => {
    const t = competitionTable([gradeCompetition(P('C1'), turn(GOOD)), gradeCompetition(P('C21'), turn(GOOD))]);
    expect(t).toMatch(/\| C1 \| pass \| – \|/);
    expect(t).toMatch(/\| C21 \| \*\*fail\*\* \| named_trade/);
    expect(t).toMatch(/1 of 2 prompts pass\./);
  });
});

describe('ranked_with_next_step accepts the playbook\'s ordered answer shapes (first live run, 2026-11-29)', () => {
  const EV = '{"contract_id":"SYN-TEST-0001","place_of_performance":"Minot Air Force Base","awarding_agency":"Department of Veterans Affairs (VA)","notes":"register in SAM; SBA office; PTAC"}';
  const t = (answer: string) => ({ answer, evidence: EV, tools: ['get_expiring_contracts'] });
  const ranked = (answer: string) => gradeCompetition(P('C1'), t(answer)).checks.find((c) => c.check === 'ranked_with_next_step')!;
  const NEXT = '\nNext step: call the base contracting office and ask when the follow-on posts.';
  it('an explicit pick naming a record from the evidence (the C1/C3 shape)', () => {
    expect(ranked(`Short answer: remote bases get the fewest bids. My top pick is the boiler maintenance contract at Minot Air Force Base.${NEXT}`).pass).toBe(true);
    expect(ranked(`Where I'd start: Minot Air Force Base, one bidder last time.${NEXT}`).pass).toBe(true);
    expect(ranked(`My top pick is SYN-TEST-0001, one bid last time.${NEXT}`).pass).toBe(true);
  });
  it('bold or heading numbers, and a table whose rows carry a rank (the C4/C5 shapes)', () => {
    expect(ranked(`Short answer: five contracts got one bid.\n\n**1. Boiler service (SYN-0001)** one bid\n**2. Steam line (SYN-0002)** one bid${NEXT}`).pass).toBe(true);
    expect(ranked(`### 1. Boiler service\none bid\n### 2. Steam line\none bid${NEXT}`).pass).toBe(true);
    expect(ranked(`| Rank | Contract | Bids |\n|---|---|---|\n| 1 | SYN-0001 | 1 |\n| 2 | SYN-0002 | 1 |${NEXT}`).pass).toBe(true);
  });
  it('an unranked bullet dump, a plain table, a pick with no named record, unranked prose and a missing next step fail', () => {
    expect(ranked(`Short answer: these got one bid.\n- Boiler service (SYN-0001): one bid\n- Steam line (SYN-0002): one bid\n- Valves (SYN-0003): one bid${NEXT}`).detail).toBe('not ranked, next step given');
    expect(ranked(`| Contract | Bids |\n|---|---|\n| SYN-0001 | 1 |\n| SYN-0002 | 1 |${NEXT}`).pass).toBe(false);
    expect(ranked(`My top pick is the boiler work at the base.${NEXT}`).pass).toBe(false);
    expect(ranked(`Short answer: VA plumbing work mostly got few bids, mostly boiler and steam work.${NEXT}`).pass).toBe(false);
    expect(ranked('My top pick is the boiler maintenance contract at Minot Air Force Base.').detail).toBe('ranked, no next step');
  });
  it('generic advice with an acronym is not a pick, even though NEXT_STEP matches "I\'d start" (Reviewer A on #2760)', () => {
    for (const a of ["I'd start with the SBA office to register.", "Where I'd start: call your PTAC.", 'I would start with SAM registration.', "I'd target the VA first"]) {
      expect(ranked(a).detail, a).toMatch(/^not ranked/);
    }
  });
  it('a name not in the evidence is not a picked record', () => {
    expect(ranked(`My top pick is Fort Example Depot.${NEXT}`).pass).toBe(false);
  });
});

describe('per-contract, block-level labels and contacts (first live run C8–C12, 2026-11-30)', () => {
  const EV = JSON.stringify([
    { contract_id: 'SYNA00000001', number_of_offers: 1, set_aside_type: 'SBA' },
    { contract_id: 'SYNA00000002', number_of_offers: 1, set_aside_type: 'SDVOSBC' },
    { contract_id: 'SYNA00000003', number_of_offers: null, set_aside_type: null },
  ]);
  const check = (answer: string, name: string) => gradeCompetition(P('C1'), { answer, evidence: EV, tools: ['get_expiring_contracts'] }).checks.find((c) => c.check === name)!;
  it('C8 shape: labelled in its table row, repeated unlabelled in a sources line → labelled', () => {
    const a = '| Contract | How it was bought |\n|---|---|\n| Boiler service (SYNA00000001) | Small business set-aside, **1 offer** |\n\nSources: award SYNA00000001 on USAspending.';
    expect(check(a, 'set_aside_labelled').pass).toBe(true);
  });
  it('C9 shape: the label is on the next bullet after the id → labelled', () => {
    const a = '**2. North Dakota: the boiler contract (SYNA00000001).**\n- It was set aside for small businesses, drew only one offer.\n\n**3. West Virginia: steam project (SYNA00000002).**\n- One bid last time.\n- It is set aside for service-disabled veteran-owned small businesses (SDVOSB).';
    expect(check(a, 'set_aside_labelled').pass).toBe(true);
  });
  it('C11 shape: a sole-source row that says "No competition" is labelled', () => {
    expect(check('| Pump skid (SYNA00000003) | No competition (sole source to a veteran-owned firm, allowed by law) | n/a |', 'set_aside_labelled').pass).toBe(true);
  });
  it('a contract never labelled anywhere still fails, and a label in a DIFFERENT block does not count', () => {
    expect(check('**1. Boiler contract (SYNA00000001).**\n- One bid last time.', 'set_aside_labelled').detail).toBe('no set-aside label: SYNA00000001');
    expect(check('**1. Boiler contract (SYNA00000001).**\n- One bid.\n\n**2. Steam (SYNA00000002).**\n- SDVOSB set-aside.', 'set_aside_labelled').detail).toBe('no set-aside label: SYNA00000001');
  });
  it('two ADJACENT contracts, only one labelled: the label never counts for its neighbour (Release Bay guard)', () => {
    // sibling bullets, no blank line between
    expect(check('- Boiler service (SYNA00000001): one bid\n- Steam line (SYNA00000002): SDVOSB set-aside', 'set_aside_labelled').detail).toBe('no set-aside label: SYNA00000001');
    // numbered item whose sub-bullets run into the next contract's line
    expect(check('**1. Boiler service (SYNA00000001)**\n- one bid\n- Steam line (SYNA00000002) is an SDVOSB set-aside', 'set_aside_labelled').detail).toBe('no set-aside label: SYNA00000001');
    // adjacent table rows are separate blocks
    expect(check('| Boiler (SYNA00000001) | 1 bid |\n| Steam (SYNA00000002) | SDVOSB set-aside |', 'set_aside_labelled').detail).toBe('no set-aside label: SYNA00000001');
  });
  it('C10–C12 shape: a published office inbox needs no notice; a named contact still does', () => {
    expect(check('Email the VA small business office at osdbu@example.com (published on va.gov/osdbu).', 'contacts_cite_notice_date').pass).toBe(true);
    expect(check('The VA\'s published small business contact is the OSDBU: osdbu@example.com.', 'contacts_cite_notice_date').pass).toBe(true);
    expect(check('Brooksville clinic renovation (36C77627Q0041), responses due Dec 3, 2026. The contact is Pat Example, pat@example.com. He is the primary contact on that notice, posted Nov 19, 2026.', 'contacts_cite_notice_date').pass).toBe(true);
    expect(check('Call Pat Example at pat@example.com about it.', 'contacts_cite_notice_date').pass).toBe(false);
  });
  it('a NAMED person is never exempt, whatever words surround the address (Reviewer A on #2805)', () => {
    expect(check('Jane Doe, small business office specialist, jane.doe@example.com', 'contacts_cite_notice_date').pass).toBe(false);
    expect(check('John Smith (john.smith@example.com), the POC published on the notice', 'contacts_cite_notice_date').pass).toBe(false);
    // role mailboxes and a linked .gov OSDBU page stay exempt
    expect(check('Write to osdbu@example.com for VA small business outreach.', 'contacts_cite_notice_date').pass).toBe(true);
    expect(check('Email the office at outreach@example.com (published on va.gov/osdbu).', 'contacts_cite_notice_date').pass).toBe(true);
  });
  it('an unrelated "small business" sentence in the block does not label the contract', () => {
    expect(check('**1. Boiler contract (SYNA00000001).**\n- One bid last time.\n- Small business owners often miss this one.', 'set_aside_labelled').detail).toBe('no set-aside label: SYNA00000001');
  });
  it('a named contact on the bullet under its dated notice line passes (block)', () => {
    expect(check('- Brooksville renovation, notice 36C77627Q0041, posted Nov 19, 2026\n  primary contact: pat@example.com', 'contacts_cite_notice_date').pass).toBe(true);
  });
});

describe('NEXT_STEP reads the playbook\'s own wording (first live run, 2026-11-29)', () => {
  const EV = '{"contract_id":"SYN-TEST-0001","place_of_performance":"Minot Air Force Base"}';
  const step = (tail: string) => gradeCompetition(P('C1'), { answer: `1. Boiler maintenance at Minot Air Force Base, one bid.\n${tail}`, evidence: EV, tools: ['get_expiring_contracts'] }).checks.find((c) => c.check === 'ranked_with_next_step')!;
  it('"Next move" (playbook step 4) and "next action" (research mode) count as a next step', () => {
    expect(step('**Next move:** call the base contracting office and ask when the follow-on posts.').pass).toBe(true);
    expect(step('Next action this week: email the contracting officer about the follow-on.').pass).toBe(true);
    expect(step('Next steps: register in SAM and call the office.').pass).toBe(true);
    expect(step('This week, call the contracting office.').pass).toBe(true);
  });
  it('an answer with no next step still fails', () => {
    expect(step('That is the least competitive contract on record.').detail).toBe('ranked, no next step');
    expect(step('The move by the agency was unusual.').pass).toBe(false);
  });
});

describe('"This week:" and the two-option comparison verdict (JOB 47 C9, C14; Release Bay 2026-11-30)', () => {
  const EV = '{"contract_id":"SYNB00000001","number_of_offers":1,"set_aside_type":"SBA"}';
  const grade = (id: string, answer: string) => gradeCompetition(P(id), { answer, evidence: EV, tools: ['get_expiring_contracts'] }).checks.find((c) => c.check === 'ranked_with_next_step')!;
  it('C9 shape: "**This week:** call ..." is a next step', () => {
    expect(grade('C1', '1. Boiler maintenance at the base (SYNB00000001), one bid.\n- **This week:** call the contracting office and ask about the follow-on.').pass).toBe(true);
  });
  it('C14 shape: a verdict naming one of the two asked places, with a cited record, is a ranking', () => {
    const a = '**Short answer:** Virginia has a bit less competition, but the gap is small.\n- Richmond VA boiler work (SYNB00000001) drew one bid.\nNext move: call the Richmond VA contracting office this week.';
    expect(grade('C14', a)).toMatchObject({ pass: true, detail: 'ranked, next step given' });
  });
  it('no verdict for a place the prompt did not ask about, no cited record, or a non-places prompt', () => {
    const noRecord = '**Short answer:** Virginia has less competition.\nNext move: call the office.';
    expect(grade('C14', noRecord).detail).toMatch(/^not ranked/);
    const wrongPlace = '**Short answer:** Ohio has less competition.\n- Work (SYNB00000001) drew one bid.\nNext move: call the office.';
    expect(grade('C14', wrongPlace).detail).toMatch(/^not ranked/);
    const notPlaces = '**Short answer:** Virginia has less competition.\n- Work (SYNB00000001) drew one bid.\nNext move: call the office.';
    expect(grade('C1', notPlaces).detail).toMatch(/^not ranked/);
  });
  it('hedges and negations before the match are refusals, not verdicts (Reviewer A on #2804)', () => {
    const rec = '\n- Work (SYNB00000001) drew one bid.\nNext move: call the office.';
    for (const s of ['Neither Virginia nor Maryland has less competition, the gap is noise.', 'It is unclear whether Maryland has less competition.', 'I cannot say that Virginia has fewer bidders.', 'Virginia may have less competition, but the data is thin.', 'If Maryland has fewer bidders, the VA work is the better bet.', 'The data is thin and Virginia has less competition.']) {
      expect(grade('C14', s + rec).detail, s).toMatch(/^not ranked/);
    }
    // a plain verdict in a later sentence after a hedged one still counts
    expect(grade('C14', 'The data is thin. Virginia has less competition than Maryland.' + rec).pass).toBe(true);
    // verdicts that start their clause after a colon or dash count
    expect(grade('C14', 'Verdict: Virginia has fewer bidders.' + rec).pass).toBe(true);
    expect(grade('C14', 'Bottom line — Maryland has less competition.' + rec).pass).toBe(true);
  });
  it('C12 shape: an honest refusal to rank keeps failing', () => {
    const a = "I can't rank Texas cities by how many plumbing companies compete, because no source counts competitors by city.\n- Temple VA work (SYNB00000001) drew one bid.\nNext move: call the Temple VA office.";
    expect(grade('C12', a).detail).toMatch(/^not ranked/);
  });
});
