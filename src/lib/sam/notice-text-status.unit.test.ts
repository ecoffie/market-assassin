import { describe, expect, it } from 'vitest';
import cases from '@/lib/sam/__fixtures__/notice-text/regression-cases.json';
import { deriveSolicitationStatus } from '@/lib/sam/resolve-solicitation';
import { noticeTextNote, readNoticeText, statusWithNoticeText } from '@/lib/sam/notice-text-status';

// Fixed clock: the day the regression case was confirmed. CNECTS and the dredging MATOC were open by their dates.
const NOW = new Date('2026-12-20T12:00:00Z');

describe('notice text overrides date status (regression case notice-body-overrides-status)', () => {
  for (const c of cases) {
    it(`${c.case}: the latest notice text is never shown as open and biddable`, () => {
      const t = readNoticeText(c.description, c.solicitation_number);
      expect(t.state).toBe('read');
      expect(t.withdrawn).toBe(c.expect.withdrawn);
      expect(t.restricted).toBe(c.expect.restricted);
      expect(t.findings.map((f) => f.reason).sort()).toEqual([...c.expect.reasons].sort());
      // Every quote is the notice's own words.
      for (const f of t.findings) expect(c.description).toContain(f.quote);
      if ('replaced_by' in c.expect) {
        expect(t.findings.find((f) => f.reason === 'replaced')?.replaced_by).toBe(c.expect.replaced_by);
      }
      const dateStatus = deriveSolicitationStatus(c, NOW);
      expect(dateStatus).toBe('open'); // the bug: dates alone said open
      const out = statusWithNoticeText(dateStatus, t);
      expect(out.not_biddable).toBe(true);
      if (c.expect.withdrawn) expect(out.status).toBe('closed');
      expect(noticeTextNote(t)).toMatch(/Do not present it as open/);
    });
  }
});

describe('readNoticeText never guesses', () => {
  it('missing, empty or link-only text is unavailable: no finding, and an open date status becomes unknown, never open', () => {
    for (const d of [null, undefined, '', '   ', 'https://api.sam.gov/prod/opportunities/v1/noticedesc?noticeid=abc']) {
      const t = readNoticeText(d, 'W912EP27RA009');
      expect(t).toMatchObject({ state: 'unavailable', withdrawn: false, restricted: false, findings: [] });
      expect(statusWithNoticeText('open', t)).toEqual({ status: 'unknown', not_biddable: true });
      // Dates that already close the notice stay as they are.
      expect(statusWithNoticeText('closed', t).status).toBe('closed');
      expect(statusWithNoticeText('archived', t).status).toBe('archived');
    }
  });

  it('a cancel sentence about ANOTHER solicitation number does not withdraw this one', () => {
    const t = readNoticeText(
      'This RFP replaces the prior effort. Solicitation W912EP25R0010 was canceled on 1 May 2025. Proposals are due 25 January 2027.',
      'W912EP27RA009',
    );
    expect(t.withdrawn).toBe(false);
    expect(t.findings).toEqual([]);
  });

  it('"This is not a solicitation" alone (every RFI says it) is reported but keeps the notice answerable', () => {
    const t = readNoticeText(
      'This is a Sources Sought notice. This is not a solicitation. Interested small businesses should submit a capability statement by 15 January 2027.',
      'N0017427SN0001',
    );
    expect(t.findings.map((f) => f.reason)).toEqual(['not_a_solicitation']);
    expect(statusWithNoticeText('open', t)).toEqual({ status: 'open', not_biddable: false });
    expect(noticeTextNote(t)).toBeNull();
  });

  it('"limited to small business concerns" is a set-aside, not a vehicle restriction', () => {
    const t = readNoticeText(
      'This competition is limited to small business concerns under NAICS 561720. Quotes are due 10 January 2027.',
      '36C25927Q0101',
    );
    expect(t.restricted).toBe(false);
  });

  it('"this notice is no longer valid" on a different self-word, and withdrawn notices', () => {
    expect(readNoticeText('Update: This notice is no longer valid.', 'X1').withdrawn).toBe(true);
    expect(readNoticeText('The solicitation has been withdrawn. A new notice will follow.', 'X1').withdrawn).toBe(true);
    expect(readNoticeText('This solicitation is hereby cancelled.', 'X1').findings[0].reason).toBe('canceled');
    // A quote with "no longer valid" about something else is not a withdrawal.
    expect(readNoticeText('Quotes are no longer valid after 60 days.', 'X1').withdrawn).toBe(false);
  });

  it('a sole-source intent notice is restricted', () => {
    const d = 'The Defense Contract Management Agency intends to award a sole source contract to Example Consulting Group for IT operations support. This is not a request for proposals.';
    const t = readNoticeText(d, 'S000000');
    expect(t.restricted).toBe(true);
    expect(t.findings.find((f) => f.reason === 'sole_source')?.quote).toBe(
      'The Defense Contract Management Agency intends to award a sole source contract to Example Consulting Group for IT operations support.',
    );
    expect(statusWithNoticeText('open', t)).toEqual({ status: 'open', not_biddable: true });
  });

  it('a date status that is already closed stays closed', () => {
    const t = readNoticeText('This posting is no longer valid.', 'X1');
    expect(statusWithNoticeText('archived', t).status).toBe('archived');
    expect(statusWithNoticeText('unknown', t)).toEqual({ status: 'unknown', not_biddable: true });
  });
});

// Adversarial pre-review probes (2026-12-22), kept as permanent cases.
describe('readNoticeText: hedged, historical and amendment wording is not a withdrawal', () => {
  const own = 'W912EP27RA009';
  const none = [
    'This notice will be superseded by the solicitation, to be issued on or about 15 January.',
    'This solicitation has been superseded by Amendment 0001.',
    'If this solicitation is canceled, the Government will not reimburse proposal costs.',
    'Note: the requirement will be cancelled if funds are not available.',
    'Previously this requirement was cancelled in 2025; it is now being re-solicited.',
    'This notice is not an intent to award a sole source contract; full and open competition will be used.',
    'If no responses are received, the Government intends to award a sole-source contract to Acme Inc.',
    'Competition is limited to eligible offerors for a new multiple award IDIQ contract.',
    'Participation is limited to contractors capable of servicing the swimming pool.',
    'Description not found',
    '[]',
    // Codex on #3607: a past sole-source award to the incumbent is history, not this notice's intent.
    'Background: These services are currently performed under a sole-source contract awarded to Acme Corporation in 2021. This RFI seeks industry input for a competitive follow-on. This is not a solicitation.',
    'The predecessor contract was a sole source award to Acme Inc. under 8(a).',
    'This solicitation is cancelled unless funds become available.',
    'This solicitation is cancelled, subject to final approval.',
  ];
  for (const d of none) {
    it(`unchanged: ${d}`, () => {
      const t = readNoticeText(d, own);
      expect(t.withdrawn).toBe(false);
      expect(t.restricted).toBe(false);
    });
  }
});

describe('readNoticeText: other real-world withdrawal and restriction wording', () => {
  const own = 'W912EP27RA009';
  const withdrawn = [
    'Solicitation cancelled.',
    'CANCELLED - This requirement is no longer needed.',
    'The purpose of Amendment 0002 is to cancel this solicitation in its entirety.',
    'This combined synopsis/solicitation is cancelled.',
    'This sources sought notice has been cancelled.',
    // Codex on #3607: words AFTER a definitive withdrawal never undo it.
    'This solicitation is no longer valid and should be disregarded.',
    'This solicitation is cancelled because the Government does not have funding for this requirement.',
  ];
  for (const d of withdrawn) {
    it(`withdrawn: ${d}`, () => {
      const t = readNoticeText(d, own);
      expect(t.withdrawn).toBe(true);
      for (const f of t.findings) expect(d).toContain(f.quote);
    });
  }
  const restricted = [
    'This is a notice of intent to sole source to Acme Inc.',
    'The Government intends to award a contract to Acme, Inc. on a sole-source basis.',
    'This procurement is restricted to SeaPort-NxG prime contract holders.',
    'Only contractors holding a current MATOC contract are eligible to submit proposals.',
    // Codex round 4 on #3607: holder-only eligibility named directly.
    'Only current BPA holders may submit quotes.',
    'Only existing SeaPort-NxG prime contract holders may respond.',
    // Codex round 6 on #3607: holder-only response instructions without a modal.
    'Only current BPA holders need respond.',
    'Only current BPA holders are to submit quotes.',
    // Codex round 7: "bid" after a modal, or as a noun, is a current instruction.
    'Only current BPA holders may bid on this solicitation.',
    'Only current BPA holders shall submit a bid.',
    'Only current BPA holders are eligible to bid.',
    // Codex round 10: publishing THIS notice is not history.
    'The Government has issued this notice of intent to sole source this requirement to Acme Corporation.',
    'Only current BPA holders need to respond.',
    'Only existing BPA holders are required to submit quotes.',
    'Only current BPA holders need respond. Late offers are not accepted.',
  ];
  // Codex round 5 on #3607.
  it('a cancellation "until/pending further notice" still withdraws', () => {
    for (const d of ['This solicitation is cancelled pending further notice.', 'This solicitation is cancelled until further notice.']) {
      expect(statusWithNoticeText('open', readNoticeText(d, own))).toMatchObject({ status: 'closed', not_biddable: true });
    }
    expect(readNoticeText('This solicitation is cancelled until funds are available.', own).withdrawn).toBe(false);
  });
  it('holder-only wording that recalls who responded before does not restrict', () => {
    expect(readNoticeText('Only current BPA holders responded to the previous solicitation. This RFI seeks input from all interested parties.', own).restricted).toBe(false);
    expect(readNoticeText('Only current BPA holders had bid on the prior IDIQ. This RFI seeks input from all interested parties.', own).restricted).toBe(false);
    // Codex round 9: a sole-source intent recalled from an earlier notice.
    expect(readNoticeText('In 2021, the Government issued a notice of intent to sole source this requirement to Acme Corporation. This RFI invites all interested vendors to respond for a competitive follow-on.', own).restricted).toBe(false);
    // Codex round 8: the same for "restricted to" recalled from an earlier procurement.
    expect(readNoticeText('Under the previous solicitation, participation was restricted to existing BPA holders. This RFI invites all interested vendors to respond.', own).restricted).toBe(false);
  });
  it('holder-only wording that is historical, conditional or negated does not restrict', () => {
    for (const d of [
      'Only current BPA holders responded to the previous solicitation.',
      'Only current BPA holders needed to respond to the previous solicitation.',
      'Only current BPA holders were asked to submit quotes last year.',
      'If funds are approved, only current BPA holders need respond.',
      'Only current BPA holders do not need to respond.',
      'Only current BPA holders need not respond.',
      'Only current BPA holders are not to submit quotes.',
      'Only current BPA holders may not submit quotes.',
      'Only current BPA holders will not be considered.',
      "Only current BPA holders don't need to respond.",
    ]) {
      expect(readNoticeText(d, own).restricted, d).toBe(false);
    }
  });
  it('"need respond" holder-only wording makes the notice not biddable', () => {
    for (const d of ['Only current BPA holders need respond.', 'Only current BPA holders are to submit quotes.']) {
      expect(statusWithNoticeText('open', readNoticeText(d, own))).toEqual({ status: 'open', not_biddable: true });
    }
  });
  for (const d of restricted) {
    it(`restricted: ${d}`, () => {
      const t = readNoticeText(d, own);
      expect(t.restricted).toBe(true);
      for (const f of t.findings) expect(d).toContain(f.quote);
    });
  }
});

// Cases from Eric's notice-disposition classifier (fix-notice-integrity-unseen12, 2026-12-21), kept as one suite.
describe('readNoticeText: cases carried over from the notice-disposition worktree', () => {
  it('a new notice that cites a prior cancelled solicitation is not withdrawn', () => {
    expect(readNoticeText('This notice replaces RFQ No. W912DY26Q0001X, which is cancelled. Proposals are due 15 January 2027.', 'W912DY27Q0001').withdrawn).toBe(false);
    expect(readNoticeText('Background. Previous Solicitation Number for the cancelled effort at Vogelweh HQ is N0017425R0999.', 'N0017427R0001').withdrawn).toBe(false);
  });
  it('the DCMA sole-source intent is restricted even with HTML entities left in the text', () => {
    const d = 'NOTICE OF INTENT - SOURCES SOUGHT. The Defense Information Systems Agency intends to negotiate a sole-source contract with Ryan Consulting Group Inc. A sole source Justification and Approval (J&amp;A) is being coordinated.';
    const t = readNoticeText(d, '632776097A');
    expect(t.restricted).toBe(true);
    for (const f of t.findings) expect(d).toContain(f.quote);
  });
  it('an RFI disclaimer alone changes nothing', () => {
    const t = readNoticeText('RFI Disclaimer: This RFI is issued solely for information and planning purposes and does not constitute a solicitation, request for proposal, invitation for bid, or promise to issue a future procurement.', '797-FSS-00-0115-R5');
    expect(t.withdrawn || t.restricted).toBe(false);
  });
  it('"posted in error" withdraws the notice', () => {
    expect(readNoticeText('This notice was posted in error. Disregard.', 'X12345').withdrawn).toBe(true);
  });
  it('an ordinary competitive notice changes nothing', () => {
    const t = readNoticeText('Phoenix VA Health Care System has a need for preventive and emergency repair services for their GE Lunar IDXA bone densitometer.', '36C26227Q0174');
    expect(t).toMatchObject({ state: 'read', withdrawn: false, restricted: false, findings: [] });
  });
});

// Codex review of PR #3607 (2026-12-22): a hedge word elsewhere in the sentence must not hide a definitive statement,
// and history is not current procurement intent.
describe('readNoticeText: a hedge governs only the event it sits next to', () => {
  const own = 'W912EP27RA009';
  const definitive = [
    'This solicitation is no longer valid and should be disregarded.',
    'This solicitation is cancelled because the Government does not have funding for this requirement.',
    'This notice is no longer valid; offerors should not submit proposals.',
  ];
  for (const d of definitive) {
    it(`still withdrawn: ${d}`, () => {
      const t = readNoticeText(d, own);
      expect(t.withdrawn).toBe(true);
      for (const f of t.findings) expect(d).toContain(f.quote);
    });
  }

  const conditional = [
    'This solicitation is cancelled if funding is not received by 1 March.',
    'Should funding lapse, this solicitation is canceled.',
    'The Government does not intend to cancel; this notice is not an intent to award a sole source contract.',
    'Offerors should note that if the agency decides, this solicitation is canceled.',
  ];
  for (const d of conditional) {
    it(`still hedged: ${d}`, () => {
      expect(readNoticeText(d, own).withdrawn).toBe(false);
      expect(readNoticeText(d, own).restricted).toBe(false);
    });
  }
});

describe('readNoticeText: sole-source restriction needs current procurement intent', () => {
  it('historical sole-source background on a competitive follow-on RFI is not restricted', () => {
    const d = 'Background: These services are currently performed under a sole-source contract awarded to Acme Corporation in 2021. This RFI seeks industry input for a competitive follow-on.';
    const t = readNoticeText(d, 'N0017427RI0001');
    expect(t.restricted).toBe(false);
    expect(t.findings.map((f) => f.reason)).not.toContain('sole_source');
  });

  it('a current sole-source award intent to a named source is still restricted', () => {
    for (const d of [
      'The Government will award a sole source contract to Acme Corporation for these services.',
      'This requirement will be a sole source purchase order to Acme Corporation.',
    ]) {
      expect(readNoticeText(d, 'N0017427RI0001').restricted, d).toBe(true);
    }
  });
});

// Codex on #3607 (86e41a05).
describe('readNoticeText: current sole-source intent without a repeated "sole source" token', () => {
  for (const d of [
    'The Government intends to sole source this requirement to Acme Corporation.',
    'The agency plans to sole-source the maintenance support to Acme Corporation.',
  ]) {
    it(`restricted: ${d}`, () => {
      const t = readNoticeText(d, 'N0017427RI0002');
      expect(t.restricted).toBe(true);
      for (const f of t.findings) expect(d).toContain(f.quote);
    });
  }
  it('a negated or conditional intent is not restricted', () => {
    expect(readNoticeText('The Government does not intend to sole source this requirement to Acme Corporation.', 'X123456').restricted).toBe(false);
    expect(readNoticeText('If no offers are received, the Government intends to sole source this requirement to Acme Corporation.', 'X123456').restricted).toBe(false);
  });
});

describe('readNoticeText: replaced by another notice, with or without a number named', () => {
  it('"superseded by a new notice" withdraws the notice and names no replacement number', () => {
    for (const d of ['This solicitation is superseded by a new notice.', 'This solicitation has been replaced by another solicitation.']) {
      const t = readNoticeText(d, 'W912EP27RA009');
      expect(t.withdrawn, d).toBe(true);
      const f = t.findings.find((x) => x.reason === 'replaced')!;
      expect(d).toContain(f.quote);
      expect(f.replaced_by).toBeUndefined();
      expect(noticeTextNote(t)).toMatch(/no longer stands/);
    }
  });
  it('a number-named replacement still carries it, and an amendment is still the same notice', () => {
    expect(readNoticeText('This solicitation has been superseded by W912EP27RA012.', 'W912EP27RA009').findings[0]).toMatchObject({ reason: 'replaced', replaced_by: 'W912EP27RA012' });
    expect(readNoticeText('This solicitation has been superseded by Amendment 0001.', 'W912EP27RA009').withdrawn).toBe(false);
    expect(readNoticeText('This solicitation is superseded by a new notice if funds are approved.', 'W912EP27RA009').withdrawn).toBe(false);
  });
});

// Reviewer B on #3607 (head c060ff46): a period after an abbreviation or inside a decimal is not a sentence end.
describe('readNoticeText: abbreviation- and decimal-aware sentences', () => {
  const OWN = 'W912EP27RA009';
  it('"superseded by Solicitation No. W912..." names the replacement', () => {
    const d = 'This solicitation is superseded by Solicitation No. W912EP27RA012.';
    const t = readNoticeText(d, OWN);
    expect(t.withdrawn).toBe(true);
    expect(t.findings).toEqual([{ reason: 'replaced', quote: d, replaced_by: 'W912EP27RA012' }]);
  });
  it('"canceled and replaced by Solicitation No. W912..." carries the replacement and the full sentence', () => {
    const d = 'Solicitation W912EP27RA009 is canceled and replaced by Solicitation No. W912EP27RA012.';
    const t = readNoticeText(d, OWN);
    expect(t.withdrawn).toBe(true);
    expect(t.findings.find((f) => f.reason === 'replaced')).toEqual({ reason: 'replaced', quote: d, replaced_by: 'W912EP27RA012' });
    expect(t.findings.find((f) => f.reason === 'canceled')?.quote).toBe(d);
  });
  it('a hedge before "FAR 15.206" still governs the cancel clause', () => {
    const t = readNoticeText('If FAR 15.206 applies, this solicitation is canceled.', OWN);
    expect(t.withdrawn).toBe(false);
    expect(t.findings).toEqual([]);
  });
  it('a past sole-source award to "Acme Corp." is history, not an intent', () => {
    const t = readNoticeText('A sole-source contract to Acme Corp. was awarded in 2021.', OWN);
    expect(t.restricted).toBe(false);
    expect(t.findings).toEqual([]);
  });
  it('"U.S." inside a sentence does not split it, and a real sentence end still does', () => {
    const t = readNoticeText('The U.S. Army says this solicitation is canceled. Offerors may ask questions.', OWN);
    expect(t.withdrawn).toBe(true);
    expect(t.findings[0].quote).toBe('The U.S. Army says this solicitation is canceled.');
    expect(readNoticeText('Is it open? No. This solicitation is canceled.', OWN).findings[0].quote).toBe('This solicitation is canceled.');
  });
  it('a restriction sentence containing "U.S." is still read', () => {
    const t = readNoticeText('This procurement is restricted to the U.S. Navy BPA holders.', OWN);
    expect(t.restricted).toBe(true);
  });
  it('a replacement named in the unnamed/named form is hedged by a condition after it', () => {
    const t = readNoticeText('This solicitation has been superseded by a new solicitation W912EP27RA012 if funds are approved.', OWN);
    expect(t.withdrawn).toBe(false);
    expect(t.findings).toEqual([]);
    const c = readNoticeText('This solicitation is canceled and replaced by solicitation W912EP27RA012 if funds are approved.', OWN);
    expect(c.withdrawn).toBe(true);
    expect(c.findings.map((f) => f.reason)).toEqual(['canceled']);
  });
});

describe('readNoticeText: negated intent is not a sole-source restriction', () => {
  for (const d of [
    'We do not intend to sole-source this requirement to Acme Corporation.',
    'The Government has no intent to sole-source this requirement.',
    'This notice is not an intention to sole-source this requirement to Acme Corporation.',
    'The Government has no intentions to sole source this requirement.',
    'The Government does not plan to sole-source this requirement.',
  ]) {
    it(`not restricted: ${d}`, () => {
      const t = readNoticeText(d, 'X123456');
      expect(t.restricted).toBe(false);
      expect(t.findings).toEqual([]);
    });
  }
  it('a plain current intent is still restricted', () => {
    expect(readNoticeText('The Government intends to sole-source this requirement to Acme Corporation.', 'X123456').restricted).toBe(true);
  });
});

// Codex round 3 on #3607 (1f75a8a9).
describe('readNoticeText: a definitive sole-source action with no recipient named', () => {
  for (const d of [
    'This requirement will be procured on a sole-source basis.',
    'This procurement is a sole-source acquisition.',
    'This requirement is being sole sourced.',
  ]) {
    it(`restricted: ${d}`, () => {
      const t = readNoticeText(d, 'X123456');
      expect(t.restricted).toBe(true);
      expect(t.findings[0]).toEqual({ reason: 'sole_source', quote: d });
      expect(statusWithNoticeText('open', t)).toEqual({ status: 'open', not_biddable: true });
    });
  }
  for (const d of [
    'This requirement will be procured on a sole-source basis if no offers are received.',
    'If funds are approved, this requirement will be procured on a sole-source basis.',
    'This requirement is not a sole-source procurement.',
    'This requirement will not be procured on a sole-source basis.',
    'The prior requirement was procured on a sole-source basis in 2021.',
  ]) {
    it(`not restricted: ${d}`, () => {
      expect(readNoticeText(d, 'X123456').restricted).toBe(false);
    });
  }
});

describe('readNoticeText: a lifted or negated vehicle restriction is not a restriction', () => {
  for (const d of [
    'This procurement is no longer restricted to existing BPA holders. Full and open competition is authorized.',
    'This procurement will not be restricted to existing BPA holders.',
    'Offerors are not limited to BPA holders.',
    'This procurement is no longer limited to approved contractors on the BPA.',
  ]) {
    it(`not restricted: ${d}`, () => {
      const t = readNoticeText(d, 'X123456');
      expect(t.restricted).toBe(false);
      expect(t.findings).toEqual([]);
    });
  }
  it('the same sentence without the negation is still restricted', () => {
    expect(readNoticeText('This procurement is restricted to existing BPA holders.', 'X123456').restricted).toBe(true);
  });
});

// Neon (Gemini) review of #3607 at 3f40493: each case below was run against that head and gave the wrong answer.
describe('readNoticeText: Neon review cases (#3607)', () => {
  const read = (t: string) => readNoticeText(t, 'W912EP27RA009');

  it('an ellipsis or double period never throws, and the sentence after it is still read', () => {
    expect(read('Note... This solicitation is cancelled.').withdrawn).toBe(true);
    expect(read('Update.. This posting is no longer valid.').withdrawn).toBe(true);
    expect(read('The Government intends to award a sole-source contract to Acme Inc... for IT support.').restricted).toBe(true);
    expect(read('See background... This is not a solicitation.').findings.map((f) => f.reason)).toEqual(['not_a_solicitation']);
    expect(read('Contract with Acme Inc.. This is not a solicitation.').findings.map((f) => f.reason)).toEqual(['not_a_solicitation']);
    expect(read('U.S.. Notice.').state).toBe('read');
  });

  it('"a sole-source award to <lowercase verb>" names no recipient: not restricted', () => {
    for (const t of [
      'Responses to this Sources Sought will determine whether a sole-source award to support these systems is warranted.',
      'This RFI seeks capable vendors to avoid a sole-source contract to meet mission needs.',
      'The agency seeks competition rather than a sole-source award to procure janitorial services.',
    ]) expect(read(t).restricted, t).toBe(false);
    expect(read('The contract will be awarded on a sole source basis to Raytheon Company.').restricted).toBe(true);
  });

  it('a prior, previous, draft, original or earlier notice withdrawn is not this notice withdrawn', () => {
    for (const t of [
      'The prior solicitation was posted in error. Proposals for this new solicitation are due 15 Feb 2027.',
      'The previous solicitation has been canceled and re-issued under this notice.',
      'The draft RFP has been withdrawn and replaced by this final solicitation.',
      'The original notice was invalid; please respond to this revised RFQ.',
      'The earlier notice has been superseded by a new solicitation.',
    ]) expect(read(t).withdrawn, t).toBe(false);
    expect(read('The current solicitation is hereby cancelled.').withdrawn).toBe(true);
    expect(read('This combined synopsis/solicitation is cancelled.').withdrawn).toBe(true);
  });

  it('the incumbent, existing or current contract being sole-source does not restrict this notice', () => {
    for (const t of [
      'The incumbent contract is a sole-source contract; this RFI seeks competitive proposals.',
      'The existing contract is a sole-source acquisition, and this solicitation opens full and open competition.',
      'The current contract is a sole-source effort expiring in FY27; the Government seeks small business sources.',
    ]) expect(read(t).restricted, t).toBe(false);
    expect(read('This procurement is a sole-source acquisition.').restricted).toBe(true);
  });

  it('"Not only existing BPA holders may bid" invites everyone', () => {
    expect(read('Not only existing BPA holders may bid; all small businesses are invited.').restricted).toBe(false);
    expect(read('Only current LMIR BPA holders may submit quotes.').restricted).toBe(true);
  });
});
