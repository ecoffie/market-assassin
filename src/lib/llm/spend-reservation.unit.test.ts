import { describe, it, expect, beforeEach } from 'vitest';
import { PGlite } from '@electric-sql/pglite';
import { reserveSpendCeiling, pastCeiling } from './spend-ceiling';
import { reserveMonthSpend, countsBefore, RESERVATION_TOOL, RESERVATION_TTL_MS } from './spend-reservation';
import { pgliteUsageDb, monthTotal, LLM_USAGE_LOG_DDL } from './pglite-postgrest.test-helper';

/**
 * The hold a turn puts on the month before it runs (spend-reservation.ts), on a real Postgres engine: separate server
 * instances, a turn that fails or costs less than it held, a hold nobody released, and a hold or read that fails.
 * Companion to spend-ceiling.concurrent.unit.test.ts (two questions at once).
 *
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

describe('the hold on the month (spend-reservation.ts)', () => {
  it('counts logged costs and earlier live holds, never its own, later or expired holds', () => {
    const live = new Date(Date.now() - 60_000).toISOString();
    const since = new Date(Date.now() - RESERVATION_TTL_MS).toISOString();
    const old = new Date(Date.now() - RESERVATION_TTL_MS - 60_000).toISOString();
    expect(countsBefore({ id: 9, tool: 'chat', cost_usd: '0.25', created_at: live }, 5, since)).toBe(0.25);
    expect(countsBefore({ id: 9, tool: 'chat', cost_usd: null, created_at: live }, 5, since)).toBe(0);
    expect(countsBefore({ id: 4, tool: RESERVATION_TOOL, cost_usd: 0.6, created_at: live }, 5, since)).toBe(0.6);
    expect(countsBefore({ id: 5, tool: RESERVATION_TOOL, cost_usd: 0.6, created_at: live }, 5, since)).toBe(0);
    expect(countsBefore({ id: 6, tool: RESERVATION_TOOL, cost_usd: 0.6, created_at: live }, 5, since)).toBe(0);
    expect(countsBefore({ id: 4, tool: RESERVATION_TOOL, cost_usd: 0.6, created_at: old }, 5, since)).toBe(0);
    expect(countsBefore({ id: 4, tool: RESERVATION_TOOL, cost_usd: 0.6, created_at: null }, 5, since)).toBe(0);
  });

  it('release is safe to call twice and never throws', async () => {
    await ledger(1);
    const r = await reserveMonthSpend(EMAIL, { estimateUsd: 0.6, ceilingUsd: CEILING, db: pgliteUsageDb(pg) });
    expect(r.state).toBe('under');
    expect(r.usdBefore).toBe(1);
    await r.release();
    await r.release();
    expect(await monthTotal(pg, EMAIL)).toBe(1);
  });

  it('holds across separate server instances: two instances, different query delays, one Opus turn', async () => {
    await ledger(CEILING - 0.3);
    const a = pgliteUsageDb(pg, { delayMs: 1 });
    const b = pgliteUsageDb(pg, { delayMs: 3 });
    const opus = await Promise.all([turn(EMAIL, { instance: a }), turn(EMAIL, { instance: b }), turn(EMAIL, { instance: a }), turn(EMAIL, { instance: b })]);
    expect(opus.filter(Boolean)).toHaveLength(1);
  });

  it('plenty of room: simultaneous questions all run', async () => {
    await ledger(2);
    const opus = await Promise.all(Array.from({ length: 5 }, () => turn(EMAIL)));
    expect(opus.every(Boolean)).toBe(true);
  });

  it('a turn that costs less than it held leaves only what it cost', async () => {
    const book = await ledger(10);
    expect(await turn(EMAIL, { costUsd: 0.23 })).toBe(true);
    expect(await book.usd).toBe(10.23);
  });

  it('a turn whose call fails releases its hold and adds nothing', async () => {
    const book = await ledger(10);
    expect(await turn(EMAIL, { fail: true })).toBe(true);
    expect(await book.usd).toBe(10);
  });

  it('a hold nobody released counts while it could still be running, then stops counting and is set to 0', async () => {
    const book = await ledger(CEILING - 0.3);
    const t0 = Date.now();
    // An instance died after holding: its reservation is never released.
    const dead = await reserveMonthSpend(EMAIL, { estimateUsd: 0.6, ceilingUsd: CEILING, db: pgliteUsageDb(pg), now: () => t0 });
    expect(dead.state).toBe('under');
    // Still inside the hold's lifetime: it counts, so the next question is over.
    expect(await turn(EMAIL, { now: () => t0 + 60_000 })).toBe(false);
    // Past its lifetime: it no longer counts, and it is set to 0 so the month is not held for good.
    expect(await turn(EMAIL, { now: () => t0 + RESERVATION_TTL_MS + 60_000, costUsd: 0.2 })).toBe(true);
    const held = await pg.query<{ c: string }>(`SELECT COALESCE(SUM(cost_usd),0) AS c FROM llm_usage_log WHERE tool = $1`, [RESERVATION_TOOL]);
    expect(Number(held.rows[0].c)).toBe(0);
    expect(await book.usd).toBe(14.9);
  });

  it('a hold that cannot be written is unknown: the turn takes the cheaper model and nothing is held', async () => {
    const book = await ledger(1);
    let alerts = 0;
    const d = await reserveSpendCeiling(EMAIL, 'standard', { reserve: (e, o) => reserveMonthSpend(e, { ...o, db: pgliteUsageDb(pg, { failInsert: true }) }), ceilingUsd: CEILING, alert: () => { alerts++; } });
    expect(d.state).toBe('unknown');
    expect(pastCeiling(d.state)).toBe(true);
    expect(alerts).toBe(1);
    expect(await book.usd).toBe(1);
  });

  it('a month that cannot be read is unknown, and the hold just written is released', async () => {
    const book = await ledger(1);
    const d = await reserveSpendCeiling(EMAIL, 'standard', { reserve: (e, o) => reserveMonthSpend(e, { ...o, db: pgliteUsageDb(pg, { failSelect: true }) }), ceilingUsd: CEILING, alert: () => {} });
    expect(d.state).toBe('unknown');
    expect(await book.usd).toBe(1);
  });

  it('staff and the internal team are exempt and hold nothing', async () => {
    const { INTERNAL_TEAM_EMAILS } = await import('@/lib/access/staff-role');
    const internal = [...INTERNAL_TEAM_EMAILS][0];
    let called = false;
    const d = await reserveSpendCeiling(internal, 'standard', { reserve: async () => { called = true; throw new Error('no'); } });
    expect(d.state).toBe('exempt');
    expect(called).toBe(false);
  });
});
