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
  it('missing, empty or link-only text is unavailable, and changes nothing', () => {
    for (const d of [null, undefined, '', '   ', 'https://api.sam.gov/prod/opportunities/v1/noticedesc?noticeid=abc']) {
      const t = readNoticeText(d, 'W912EP27RA009');
      expect(t).toMatchObject({ state: 'unavailable', withdrawn: false, restricted: false, findings: [] });
      expect(statusWithNoticeText('open', t)).toEqual({ status: 'open', not_biddable: false });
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
