import { describe, it, expect } from 'vitest';
import { spendCeilingState, pastCeiling } from './spend-ceiling';

/**
 * Two questions sent at the same moment from one account near its monthly ceiling (Eric, 2026-12-24: two concurrent
 * questions both going over the cap is NOT a pass).
 *
 * The month spend lives in a shared ledger, like llm_usage_log. A turn reads it once, and if it may use Opus, its cost
 * lands in the ledger only after the answer is written. Both turns here read the ledger before either one has written,
 * which is what happens when a customer, or a script, sends two questions at once.
 *
 * This test states the outcome only. It does not say how a fix must work.
 */
const CEILING = 15;
const OPUS_TURN_USD = 0.5; // one Opus standard question costs about $0.25-$0.58 (measured 2026-12-24)

function ledger(startUsd: number) {
  let usd = startUsd;
  return {
    read: async () => {
      await new Promise((r) => setTimeout(r, 0)); // a database round trip: both turns are in flight together
      return { usd, complete: true };
    },
    record: (cost: number) => { usd += cost; },
    get usd() { return usd; },
  };
}

async function turn(email: string, book: ReturnType<typeof ledger>) {
  const state = await spendCeilingState(email, { read: book.read, ceilingUsd: CEILING, alert: () => {} });
  const opus = !pastCeiling(state);
  await new Promise((r) => setTimeout(r, 5)); // the answer is written
  if (opus) book.record(OPUS_TURN_USD); // cost is logged after the answer, as llm_usage_log is today
  return opus;
}

describe('monthly ceiling under two questions at once', () => {
  it('an account with less than one Opus turn left gets Opus for at most one of two simultaneous questions', async () => {
    const book = ledger(CEILING - 0.3);
    const opus = await Promise.all([turn('a@example.com', book), turn('a@example.com', book)]);
    expect(opus.filter(Boolean).length).toBeLessThanOrEqual(1);
  });

  it('ten simultaneous questions with $0.30 left never push the month past the ceiling by more than one Opus turn', async () => {
    const book = ledger(CEILING - 0.3);
    await Promise.all(Array.from({ length: 10 }, () => turn('a@example.com', book)));
    expect(book.usd).toBeLessThanOrEqual(CEILING + OPUS_TURN_USD);
  });

  it('control: questions sent one after another stop at the ceiling today', async () => {
    const book = ledger(CEILING - 0.3);
    const first = await turn('a@example.com', book);
    const second = await turn('a@example.com', book);
    expect([first, second]).toEqual([true, false]);
  });
});
