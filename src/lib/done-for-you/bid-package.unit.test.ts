import { describe, expect, it } from 'vitest';
import { statusCaveat } from './bid-package';

// Reviewer B on #3607: an unconfirmed (unknown) notice must not read as closed or awaiting an award.
describe('statusCaveat', () => {
  it('says nothing for a biddable notice', () => {
    expect(statusCaveat({ status: 'open', not_biddable: false })).toBe('');
    expect(statusCaveat({ status: 'open' })).toBe('');
  });
  it('unknown + not_biddable is "not confirmed", never closed, awarded or "not open for bids"', () => {
    const c = statusCaveat({ status: 'unknown', not_biddable: true, notice_text_unavailable: true });
    expect(c).toMatch(/not confirmed/);
    expect(c).toMatch(/verify on SAM\.gov/);
    expect(c).not.toMatch(/not open for bids|closed|award/i);
  });
  it('a notice whose own text withdrew it says so', () => {
    expect(statusCaveat({ status: 'closed', not_biddable: true, notice_text: { withdrawn: true, restricted: false } })).toMatch(/no longer stands/);
  });
  it('an open vehicle-restricted notice says who can respond, not that it is closed', () => {
    const c = statusCaveat({ status: 'open', not_biddable: true, notice_text: { withdrawn: false, restricted: true } });
    expect(c).toMatch(/existing vehicle holders or one source only/);
    expect(c).not.toMatch(/not open for bids/);
  });
  it('closed and archived notices are "not open for bids"', () => {
    expect(statusCaveat({ status: 'closed', not_biddable: true })).toMatch(/not open for bids/);
    expect(statusCaveat({ status: 'archived', not_biddable: true })).toMatch(/not open for bids/);
  });
});
