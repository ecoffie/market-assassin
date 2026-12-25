import { describe, it, expect } from 'vitest';
import { landingReport } from './signup-landing-report';

const CHANGE = '2020-01-10T00:00:00.000Z';
const at = (day: number, hour = 12) => new Date(Date.parse(CHANGE) + day * 86_400_000 + hour * 3_600_000).toISOString();
const NOW_DONE = Date.parse(CHANGE) + 30 * 86_400_000;

describe('landingReport', () => {
  const rows = {
    completions: [
      { email: 'a@x.test', createdAt: at(-3) }, { email: 'b@x.test', createdAt: at(-2) }, { email: 'A@x.test', createdAt: at(-1) },
      { email: 'c@x.test', createdAt: at(1) },
    ],
    trials: [
      { email: 'a@x.test', customerId: 'cus_a', trialStart: at(-3) },
      { email: 'b@x.test', customerId: 'cus_b', trialStart: at(-2) },
      { email: 'c@x.test', customerId: 'cus_c', trialStart: at(1) },
      { email: 'd@x.test', customerId: 'cus_d', trialStart: at(2) },
    ],
    chats: [
      { email: 'a@x.test', createdAt: at(-3, 13) },  // same day: asked
      { email: 'b@x.test', createdAt: at(0, 13) },   // two days later: not day one
      { email: 'c@x.test', createdAt: at(1, 12.5) }, // asked
      { email: 'd@x.test', createdAt: at(2, 13) },   // asked
    ],
    purchases: [
      { email: null, customerId: 'cus_a', amountCents: 14900, createdAt: at(5) },   // paid by day 14 via customer id
      { email: 'b@x.test', customerId: null, amountCents: 14900, createdAt: at(20) }, // too late
      { email: 'c@x.test', customerId: null, amountCents: 0, createdAt: at(3) },     // zero amount: not paid
      { email: 'd@x.test', customerId: null, amountCents: 14900, createdAt: at(10) },
    ],
  };

  it('counts each window the same way', () => {
    const r = landingReport(CHANGE, NOW_DONE, rows);
    expect(r.before).toMatchObject({ finishedSignup: 2, trials: 2, askedDayOne: 1, trialsMatured: 2, paidBy14: 1, pending: 0 });
    expect(r.after).toMatchObject({ finishedSignup: 1, trials: 2, askedDayOne: 2, trialsMatured: 2, paidBy14: 1, pending: 0 });
  });

  it('the revert rule: fewer finished signups after than before', () => {
    expect(landingReport(CHANGE, NOW_DONE, rows).revert).toBe(true);
  });

  it('a trial still inside its 14 days is pending, never unpaid; the verdict waits for the full window', () => {
    const r = landingReport(CHANGE, Date.parse(CHANGE) + 5 * 86_400_000, rows);
    expect(r.after).toMatchObject({ trials: 2, trialsMatured: 0, paidBy14: 0, pending: 2 });
    expect(r.revert).toBeNull();
  });

  it('rejects an invalid change date', () => {
    expect(() => landingReport('nope', NOW_DONE, rows)).toThrow(/invalid change date/);
  });
});
