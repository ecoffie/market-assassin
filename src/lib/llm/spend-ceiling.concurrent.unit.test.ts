import { describe, it, expect, beforeAll, beforeEach, afterAll } from 'vitest';
import { Client } from 'pg';
import { reserveSpendCeiling, pastCeiling } from './spend-ceiling';
import { reserveMonthSpend, type Connect } from './spend-reservation';
import { pgPoolConnect, total, LLM_USAGE_LOG_DDL } from './spend-reservation.test-helper';

/**
 * Two questions sent at the same moment from one account near its monthly ceiling (Eric, 2026-12-24: two concurrent
 * questions both going over the cap is NOT a pass; 13:20Z: two writes a few milliseconds apart must not both get Opus).
 *
 * Runs on a REAL Postgres server with separate connections, two pools standing in for two server instances. A
 * single-session engine (PGlite) cannot overlap two transactions, so it cannot show the lock working.
 *   SPEND_LOCK_TEST_PG_URL=postgres://...  required; without it this file is skipped (CI has no Postgres service).
 *   SPEND_LOCK_TEST_LOCK=off                runs the same transaction without the account lock.
 *
 * The overlap is forced every time: each turn, after it has summed the month and before it commits, waits until every
 * other turn has also summed (or 150 ms pass). Without the lock all of them sum before any commits, which is the
 * few-milliseconds race made certain. With the lock the others are stuck behind it, so the wait just times out.
 */
const URL = process.env.SPEND_LOCK_TEST_PG_URL;
const LOCK = process.env.SPEND_LOCK_TEST_LOCK !== 'off';
const CEILING = 15;
const OPUS_TURN_USD = 0.5; // one Opus standard question costs about $0.23-$0.58 (measured 2026-12-24)
const EMAIL = 'a@example.com';

let admin: Client;
let instances: Array<{ connect: Connect; end: () => Promise<void> }> = [];
const q = (t: string, p?: unknown[]) => admin.query(t, p as unknown[]) as unknown as Promise<{ rows: Array<Record<string, unknown>> }>;

describe.skipIf(!URL)(`monthly ceiling under two questions at once (real Postgres, lock ${LOCK ? 'on' : 'off'})`, () => {
  beforeAll(async () => {
    admin = new Client({ connectionString: URL });
    await admin.connect();
    await admin.query(LLM_USAGE_LOG_DDL);
    instances = [pgPoolConnect(URL!), pgPoolConnect(URL!)];
  });
  afterAll(async () => {
    await Promise.all(instances.map((i) => i.end()));
    await admin?.end();
  });
  beforeEach(async () => { await admin.query('TRUNCATE llm_usage_log RESTART IDENTITY'); });

  async function ledger(startUsd: number) {
    await q(`INSERT INTO llm_usage_log (user_email, tool, cost_usd) VALUES ($1, 'chat', $2)`, [EMAIL, startUsd]);
    return { get usd() { return total(q, EMAIL); } };
  }

  /** A barrier for `n` simultaneous turns: wait until all have summed the month, or 150 ms. */
  function overlap(n: number) {
    let summed = 0;
    const waiters: Array<() => void> = [];
    return async () => {
      summed += 1;
      if (summed >= n) waiters.splice(0).forEach((w) => w());
      await new Promise<void>((r) => { waiters.push(r); setTimeout(r, 150); });
    };
  }

  /** One turn on server instance `i`: decide, answer, log the real cost, end the hold. */
  async function turn(i: number, beforeCommit?: () => Promise<void>) {
    const decision = await reserveSpendCeiling(EMAIL, 'standard', {
      reserve: (e, o) => reserveMonthSpend(e, { ...o, connect: instances[i % 2].connect, lock: LOCK, lockTimeoutMs: 10_000, beforeCommit }),
      ceilingUsd: CEILING,
      alert: () => {},
    });
    const opus = !pastCeiling(decision.state);
    try {
      await new Promise((r) => setTimeout(r, 5)); // the answer is written
      if (opus) await q(`INSERT INTO llm_usage_log (user_email, tool, job, cost_usd) VALUES ($1, 'chat', 'answer', $2)`, [EMAIL, OPUS_TURN_USD]);
    } finally {
      await decision.release(); // the route's `finally`
    }
    return opus;
  }

  it('an account with less than one Opus turn left gets Opus for at most one of two simultaneous questions', async () => {
    await ledger(CEILING - 0.3);
    const gate = overlap(2);
    const opus = await Promise.all([turn(0, gate), turn(1, gate)]);
    expect(opus.filter(Boolean).length).toBeLessThanOrEqual(1);
  });

  it('ten simultaneous questions with $0.30 left never push the month past the ceiling by more than one Opus turn', async () => {
    const book = await ledger(CEILING - 0.3);
    const gate = overlap(10);
    await Promise.all(Array.from({ length: 10 }, (_, i) => turn(i, gate)));
    expect(await book.usd).toBeLessThanOrEqual(CEILING + OPUS_TURN_USD);
  });

  it('control: questions sent one after another stop at the ceiling today', async () => {
    await ledger(CEILING - 0.3);
    const first = await turn(0);
    const second = await turn(1);
    expect([first, second]).toEqual([true, false]);
  });

  it('a question waits only for the other question from the SAME account; past the lock timeout it is unknown (cheaper model)', async () => {
    await ledger(1);
    const held = reserveMonthSpend(EMAIL, { estimateUsd: 0.6, ceilingUsd: CEILING, connect: instances[0].connect, lock: LOCK, beforeCommit: () => new Promise((r) => setTimeout(r, 800)) });
    await new Promise((r) => setTimeout(r, 100));
    const t0 = Date.now();
    const other = await reserveMonthSpend('b@example.com', { estimateUsd: 0.6, ceilingUsd: CEILING, connect: instances[1].connect, lock: LOCK });
    const otherMs = Date.now() - t0;
    const same = await reserveMonthSpend(EMAIL, { estimateUsd: 0.6, ceilingUsd: CEILING, connect: instances[1].connect, lock: LOCK, lockTimeoutMs: 200 });
    const first = await held;
    expect(other.state).toBe('under');
    expect(otherMs).toBeLessThan(300);
    expect(first.state).toBe('under');
    // With the lock the same account times out at 200 ms (unknown, nothing written); without it, it does not wait.
    expect(same.state).toBe(LOCK ? 'unknown' : 'under');
    await Promise.all([first.release(), other.release(), same.release()]);
  });
});
