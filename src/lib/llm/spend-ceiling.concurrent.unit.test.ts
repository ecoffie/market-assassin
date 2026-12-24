import { describe, it, expect, beforeEach } from 'vitest';
import { PGlite } from '@electric-sql/pglite';
import { reserveSpendCeiling, pastCeiling } from './spend-ceiling';
import { reserveMonthSpend } from './spend-reservation';
import { pgliteUsageDb, monthTotal, LLM_USAGE_LOG_DDL } from './pglite-postgrest.test-helper';

/**
 * Two questions sent at the same moment from one account near its monthly ceiling (Eric, 2026-12-24: two concurrent
 * questions both going over the cap is NOT a pass).
 *
 * The month spend lives in llm_usage_log, here on a real Postgres engine. A turn decides once, and if it may use Opus,
 * its cost lands in the table only after the answer is written. Both turns here decide before either one has written,
 * which is what happens when a customer, or a script, sends two questions at once. Each turn may run on its own server
 * instance (its own client over the same database).
 */
const CEILING = 15;
const OPUS_TURN_USD = 0.5; // one Opus standard question costs about $0.25-$0.58 (measured 2026-12-24)
const EMAIL = 'a@example.com';

let pg: PGlite;
beforeEach(async () => {
  pg = new PGlite();
  await pg.exec(LLM_USAGE_LOG_DDL);
});

async function ledger(startUsd: number) {
  await pg.query(`INSERT INTO llm_usage_log (user_email, tool, cost_usd) VALUES ($1, 'chat', $2)`, [EMAIL, startUsd]);
  return { get usd() { return monthTotal(pg, EMAIL); } };
}

/** One turn on one server instance: decide, answer, log the real cost, end the hold. */
async function turn(email: string, opts: { instance?: ReturnType<typeof pgliteUsageDb>; costUsd?: number; fail?: boolean; now?: () => number } = {}) {
  const db = opts.instance ?? pgliteUsageDb(pg);
  const decision = await reserveSpendCeiling(email, 'standard', {
    reserve: (e, o) => reserveMonthSpend(e, { ...o, db, now: opts.now }),
    ceilingUsd: CEILING,
    alert: () => {},
  });
  const opus = !pastCeiling(decision.state);
  try {
    await new Promise((r) => setTimeout(r, 5)); // the answer is written
    if (opts.fail) throw new Error('provider failed');
    if (opus) await pg.query(`INSERT INTO llm_usage_log (user_email, tool, job, cost_usd) VALUES ($1, 'chat', 'answer', $2)`, [email, opts.costUsd ?? OPUS_TURN_USD]);
  } catch { /* a failed call logs nothing */ } finally {
    await decision.release(); // the route's `finally`
  }
  return opus;
}

describe('monthly ceiling under two questions at once', () => {
  it('an account with less than one Opus turn left gets Opus for at most one of two simultaneous questions', async () => {
    await ledger(CEILING - 0.3);
    const opus = await Promise.all([turn(EMAIL), turn(EMAIL)]);
    expect(opus.filter(Boolean).length).toBeLessThanOrEqual(1);
  });

  it('ten simultaneous questions with $0.30 left never push the month past the ceiling by more than one Opus turn', async () => {
    const book = await ledger(CEILING - 0.3);
    await Promise.all(Array.from({ length: 10 }, () => turn(EMAIL)));
    expect(await book.usd).toBeLessThanOrEqual(CEILING + OPUS_TURN_USD);
  });

  it('control: questions sent one after another stop at the ceiling today', async () => {
    await ledger(CEILING - 0.3);
    const first = await turn(EMAIL);
    const second = await turn(EMAIL);
    expect([first, second]).toEqual([true, false]);
  });
});
