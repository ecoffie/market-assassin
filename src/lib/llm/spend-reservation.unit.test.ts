import { describe, it, expect, beforeEach } from 'vitest';
import { PGlite } from '@electric-sql/pglite';
import { reserveSpendCeiling, pastCeiling } from './spend-ceiling';
import { reserveMonthSpend, spendLockDbUrl, RESERVATION_TOOL, RESERVATION_TTL_MS } from './spend-reservation';
import { pgliteConnect, total, LLM_USAGE_LOG_DDL } from './spend-reservation.test-helper';
import { COST_SAVE_WAIT_MS } from './spend-ceiling';
import { CHAT_ROUTE_MAX_DURATION_S } from '@/lib/chat/turn-deadlines';
import { RESEARCH_TURN_MS } from '@/lib/ask-mindy/research-mode';

/**
 * The hold a turn writes before it runs (spend-reservation.ts): the transaction's logic, on PGlite. PGlite is one
 * session, so connections are handed out one at a time here; whether the lock closes the race is shown only by the
 * real-Postgres suite (spend-ceiling.concurrent.unit.test.ts).
 */
const CEILING = 15;
const EMAIL = 'a@example.com';

let pg: PGlite;
const q = (t: string, p?: unknown[]) => pg.query<Record<string, unknown>>(t, p).then((r) => ({ rows: r.rows }));
beforeEach(async () => {
  pg = new PGlite();
  await pg.exec(LLM_USAGE_LOG_DDL);
});
async function ledger(usd: number) {
  await q(`INSERT INTO llm_usage_log (user_email, tool, cost_usd) VALUES ($1, 'chat', $2)`, [EMAIL, usd]);
}
const holds = async () => Number((await q(`SELECT COALESCE(SUM(cost_usd),0) AS c FROM llm_usage_log WHERE tool = $1`, [RESERVATION_TOOL])).rows[0].c);

async function turn(opts: { costUsd?: number; fail?: boolean; now?: () => number } = {}) {
  const decision = await reserveSpendCeiling(EMAIL, 'standard', {
    reserve: (e, o) => reserveMonthSpend(e, { ...o, connect: pgliteConnect(pg), now: opts.now }),
    ceilingUsd: CEILING,
    alert: () => {},
  });
  const opus = !pastCeiling(decision.state);
  try {
    if (opts.fail) throw new Error('provider failed');
    if (opus) await q(`INSERT INTO llm_usage_log (user_email, tool, job, cost_usd) VALUES ($1, 'chat', 'answer', $2)`, [EMAIL, opts.costUsd ?? 0.5]);
  } catch { /* a failed call logs nothing */ } finally {
    await decision.release();
  }
  return opus;
}

describe('the hold on the month (spend-reservation.ts)', () => {
  it('under the ceiling: writes a hold for the estimate, which counts until released', async () => {
    await ledger(1);
    const r = await reserveMonthSpend(EMAIL, { estimateUsd: 0.6, ceilingUsd: CEILING, connect: pgliteConnect(pg) });
    expect(r.state).toBe('under');
    expect(r.usdBefore).toBe(1);
    expect(await holds()).toBe(0.6);
    const next = await reserveMonthSpend(EMAIL, { estimateUsd: 0.6, ceilingUsd: CEILING, connect: pgliteConnect(pg) });
    expect(next.usdBefore).toBe(1.6);
    await r.release();
    await r.release(); // safe twice
    await next.release();
    expect(await holds()).toBe(0);
    expect(await total(q, EMAIL)).toBe(1);
  });

  it('an address typed with capitals or spaces is the same account: its month is read and its hold written under one spelling (Gemini on #3613 at ab9c88ce3)', async () => {
    await ledger(CEILING - 0.3); // logged by the route, whose address is lower-case
    const typed = `  ${EMAIL.toUpperCase()} `;
    const r = await reserveMonthSpend(typed, { estimateUsd: 0.6, ceilingUsd: CEILING, connect: pgliteConnect(pg) });
    expect(r.usdBefore).toBe(CEILING - 0.3);
    expect(r.state).toBe('under');
    expect((await q(`SELECT user_email FROM llm_usage_log WHERE tool = $1`, [RESERVATION_TOOL])).rows.map((x) => x.user_email)).toEqual([EMAIL]);
    expect((await reserveMonthSpend(EMAIL, { estimateUsd: 0.6, ceilingUsd: CEILING, connect: pgliteConnect(pg) })).state).toBe('over');
  });

  it('at or past the ceiling: over, and nothing is written', async () => {
    await ledger(CEILING);
    const r = await reserveMonthSpend(EMAIL, { estimateUsd: 0.6, ceilingUsd: CEILING, connect: pgliteConnect(pg) });
    expect(r.state).toBe('over');
    expect(await holds()).toBe(0);
  });

  it('a turn that costs less than it held leaves only what it cost', async () => {
    await ledger(10);
    expect(await turn({ costUsd: 0.23 })).toBe(true);
    expect(await total(q, EMAIL)).toBe(10.23);
  });

  it('a turn whose call fails releases its hold and adds nothing', async () => {
    await ledger(10);
    expect(await turn({ fail: true })).toBe(true);
    expect(await total(q, EMAIL)).toBe(10);
  });

  it('a hold nobody released counts while it could still be running, then stops counting and is set to 0', async () => {
    await ledger(CEILING - 0.3);
    const t0 = Date.now();
    const dead = await reserveMonthSpend(EMAIL, { estimateUsd: 0.6, ceilingUsd: CEILING, connect: pgliteConnect(pg), now: () => t0 });
    expect(dead.state).toBe('under');
    expect(await turn({ now: () => t0 + 60_000 })).toBe(false);
    expect(await turn({ now: () => t0 + RESERVATION_TTL_MS + 60_000, costUsd: 0.2 })).toBe(true);
    expect(await holds()).toBe(0);
    expect(await total(q, EMAIL)).toBe(14.9);
  });

  it('a hold outlives the longest turn the route allows, plus the time its costs take to save (Codex P1 on 3a513713f)', () => {
    const longestTurnMs = Math.max(CHAT_ROUTE_MAX_DURATION_S * 1000, RESEARCH_TURN_MS);
    expect(RESERVATION_TTL_MS).toBeGreaterThan(longestTurnMs + COST_SAVE_WAIT_MS);
  });

  it('a research turn still running at the route limit keeps its hold: a second question then is past the ceiling', async () => {
    await ledger(CEILING - 1);
    const t0 = Date.now();
    const research = await reserveMonthSpend(EMAIL, { estimateUsd: 1.5, ceilingUsd: CEILING, connect: pgliteConnect(pg), now: () => t0 });
    expect(research.state).toBe('under');
    // The research turn is still running (its costs are saved only when the loop ends) at the route's limit.
    expect(await turn({ now: () => t0 + CHAT_ROUTE_MAX_DURATION_S * 1000 })).toBe(false);
    expect(await holds()).toBe(1.5);
  });

  it('no direct connection: unknown, the cheaper model and one alert, nothing held', async () => {
    await ledger(1);
    let alerts = 0;
    const d = await reserveSpendCeiling(EMAIL, 'standard', { reserve: (e, o) => reserveMonthSpend(e, { ...o, connect: pgliteConnect(pg, { failConnect: true }) }), ceilingUsd: CEILING, alert: () => { alerts++; } });
    expect(d.state).toBe('unknown');
    expect(pastCeiling(d.state)).toBe(true);
    expect(alerts).toBe(1);
    expect(await holds()).toBe(0);
  });

  it('the lock cannot be taken (timeout): unknown, rolled back, nothing held', async () => {
    await ledger(1);
    const r = await reserveMonthSpend(EMAIL, { estimateUsd: 0.6, ceilingUsd: CEILING, connect: pgliteConnect(pg, { failOn: /pg_advisory_xact_lock/ }) });
    expect(r.state).toBe('unknown');
    expect(await holds()).toBe(0);
  });

  it('the month cannot be read: unknown, nothing held', async () => {
    await ledger(1);
    const r = await reserveMonthSpend(EMAIL, { estimateUsd: 0.6, ceilingUsd: CEILING, connect: pgliteConnect(pg, { failOn: /SUM\(/ }) });
    expect(r.state).toBe('unknown');
    expect(r.usdBefore).toBeNull();
    expect(await holds()).toBe(0);
  });

  it('the hold cannot be written: unknown, nothing held', async () => {
    await ledger(1);
    const r = await reserveMonthSpend(EMAIL, { estimateUsd: 0.6, ceilingUsd: CEILING, connect: pgliteConnect(pg, { failOn: /^INSERT/ }) });
    expect(r.state).toBe('unknown');
    expect(await holds()).toBe(0);
  });

  it('a commit that fails after the hold was inserted rolls it back: unknown, nothing held', async () => {
    await ledger(1);
    const r = await reserveMonthSpend(EMAIL, { estimateUsd: 0.6, ceilingUsd: CEILING, connect: pgliteConnect(pg, { failOn: /^COMMIT/ }) });
    expect(r.state).toBe('unknown');
    expect(await holds()).toBe(0);
  });

  it('the first question of the month (no usage row yet) still gets a hold', async () => {
    const r = await reserveMonthSpend(EMAIL, { estimateUsd: 0.6, ceilingUsd: CEILING, connect: pgliteConnect(pg) });
    expect(r.state).toBe('under');
    expect(r.usdBefore).toBe(0);
    expect(await holds()).toBe(0.6);
  });

  it('only the Supabase transaction pooler is used, from DATABASE_URL', () => {
    expect(spendLockDbUrl({})).toBeNull();
    expect(spendLockDbUrl({ DATABASE_URL: 'postgres://u:p@db.example.supabase.co:5432/postgres' })).toBeNull();
    expect(spendLockDbUrl({ DATABASE_URL: 'postgres://u:p@aws-0-us-east-1.pooler.supabase.com:5432/postgres' })).toContain(':6543/');
    expect(spendLockDbUrl({ DATABASE_URL: 'postgres://u:p@aws-0-us-east-1.pooler.supabase.com:6543/postgres', RECOMPETE_PG_URL: 'postgres://x@elsewhere:1/db' })).toContain('pooler.supabase.com:6543');
  });

  it('staff and the internal team are exempt and hold nothing', async () => {
    const { INTERNAL_TEAM_EMAILS } = await import('@/lib/access/staff-role');
    let called = false;
    const d = await reserveSpendCeiling([...INTERNAL_TEAM_EMAILS][0], 'standard', { reserve: async () => { called = true; throw new Error('no'); } });
    expect(d.state).toBe('exempt');
    expect(called).toBe(false);
  });
});
