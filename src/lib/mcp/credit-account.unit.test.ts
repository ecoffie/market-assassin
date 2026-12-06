/**
 * The balance a person can SPEND — the Team pool for a pooled member, personal otherwise.
 * Regression: a Team-seat subscriber (Mindy Day 2-seat yearly) saw "0 credits remaining" and
 * get_balance=0 while their org's pool held the monthly allowance, because every surface read
 * the personal balance only.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';

type Resp = { data: unknown; error: { message: string } | null };
const responses: Record<string, Resp> = {};
const likeCalls: string[] = [];
let likeResponder: ((pattern: string) => Resp) | null = null;

function builder(table: string) {
  const b: Record<string, unknown> = {};
  let pattern = '';
  for (const m of ['select', 'eq', 'in', 'limit']) b[m] = () => b;
  b.like = (_col: string, p: string) => { pattern = p; likeCalls.push(p); return b; };
  b.maybeSingle = async () => responses[table] ?? { data: null, error: null };
  b.then = (resolve: (r: Resp) => unknown) =>
    resolve(likeResponder && table === 'mcp_pool_credit_grants' ? likeResponder(pattern) : (responses[table] ?? { data: [], error: null }));
  return b;
}

vi.mock('@/lib/supabase/server-clients', () => ({
  getReadClient: () => ({ from: (t: string) => builder(t) }),
  getWriteClient: () => ({ from: (t: string) => builder(t) }),
}));

let personal = 0;
let balanceThrows = false;
vi.mock('./credits', () => ({
  getBalance: vi.fn(async () => { if (balanceThrows) throw new Error('getBalance failed: db down'); return personal; }),
}));

let payer: Record<string, unknown> = { kind: 'personal' };
let payerThrows = false;
vi.mock('./payer', () => ({
  resolvePayer: vi.fn(async () => { if (payerThrows) throw new Error('boom'); return payer; }),
}));

vi.mock('./team-pools', () => ({ poolReplenishKey: (org: string, month: string) => `pool:${org}:${month}` }));
vi.mock('./recurring-credit-status', () => ({
  currentAndPreviousMonth: (now: Date) => {
    const cur = now.toISOString().slice(0, 7);
    const prev = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - 1, 1)).toISOString().slice(0, 7);
    return [cur, prev];
  },
}));

import { spendableBalance, creditAccountFor, poolMonthlyClaim, teamPoolSummaryFor } from './credit-account';

const POOL = { kind: 'pool', poolId: 'p1', orgId: 'org1', orgName: 'Acme team' };

beforeEach(() => {
  for (const k of Object.keys(responses)) delete responses[k];
  likeCalls.length = 0;
  likeResponder = null;
  personal = 0;
  payer = { kind: 'personal' };
  payerThrows = false;
  balanceThrows = false;
});

describe('spendableBalance', () => {
  it('personal payer spends the personal balance', () => {
    expect(spendableBalance(120, 'personal', null)).toBe(120);
  });
  it('pool payer spends the pool, never the personal balance', () => {
    expect(spendableBalance(0, 'pool', 6000)).toBe(6000);
    expect(spendableBalance(500, 'pool', 0)).toBe(0);
  });
  it('an unreadable pool or unresolved payer is unknown (null), never 0', () => {
    expect(spendableBalance(0, 'pool', null)).toBeNull();
    expect(spendableBalance(10, 'unavailable', null)).toBeNull();
    expect(spendableBalance(10, 'selection_required', null)).toBeNull();
  });
});

describe('creditAccountFor', () => {
  it('a pooled Team-seat owner with 0 personal credits sees the pool balance', async () => {
    payer = POOL;
    responses.mcp_credit_pool = { data: { balance: 6000 }, error: null };
    responses.organizations = { data: { name: 'Acme team', seat_limit: 2, pool_monthly_credits: 3000 }, error: null };
    const a = await creditAccountFor('Owner@Example.com');
    expect(a).toMatchObject({ personalBalance: 0, payer: 'pool', spendable: 6000 });
    expect(a.pool).toMatchObject({ orgName: 'Acme team', balance: 6000, monthlyCredits: 3000, seatLimit: 2 });
  });

  it('a person with no team is unchanged: personal balance, no pool', async () => {
    personal = 250;
    const a = await creditAccountFor('solo@example.com');
    expect(a).toEqual({ personalBalance: 250, payer: 'personal', pool: null, spendable: 250 });
  });

  it('a failed pool read keeps the pool identity but reports the balance as unknown', async () => {
    payer = POOL;
    responses.mcp_credit_pool = { data: null, error: { message: 'timeout' } };
    const a = await creditAccountFor('owner@example.com');
    expect(a.payer).toBe('pool');
    expect(a.pool?.balance).toBeNull();
    expect(a.spendable).toBeNull();
  });

  it('a thrown payer lookup is unavailable, not personal', async () => {
    payerThrows = true;
    personal = 40;
    const a = await creditAccountFor('x@example.com');
    expect(a).toMatchObject({ payer: 'unavailable', personalBalance: 40, spendable: null, pool: null });
  });
});

describe('poolMonthlyClaim', () => {
  const NOW = new Date('2026-11-30T12:00:00Z');

  it('reads the claimed ceiling, so a Mindy Day doubled month reads 6,000', async () => {
    likeResponder = (p) => (p.startsWith('pool:org1:2026-11')
      ? { data: [{ idempotency_key: 'pool:org1:2026-11:c6000' }], error: null }
      : { data: [], error: null });
    expect(await poolMonthlyClaim('org1', NOW)).toBe(6000);
  });

  it('takes the highest ceiling claimed in the month (a mid-month upgrade)', async () => {
    likeResponder = () => ({ data: [{ idempotency_key: 'pool:org1:2026-11:c3000' }, { idempotency_key: 'pool:org1:2026-11:c4500' }], error: null });
    expect(await poolMonthlyClaim('org1', NOW)).toBe(4500);
  });

  it('falls back to the previous month (the 1st, before the daily run)', async () => {
    likeResponder = (p) => (p.startsWith('pool:org1:2026-10')
      ? { data: [{ idempotency_key: 'pool:org1:2026-10:c3000' }], error: null }
      : { data: [], error: null });
    expect(await poolMonthlyClaim('org1', NOW)).toBe(3000);
  });

  it('no claim, or a read error, is null — never 0', async () => {
    expect(await poolMonthlyClaim('org1', NOW)).toBeNull();
    likeResponder = () => ({ data: null, error: { message: 'down' } });
    expect(await poolMonthlyClaim('org1', NOW)).toBeNull();
  });
});

describe('teamPoolSummaryFor', () => {
  it('summarises seats, allowance and this month as granted', async () => {
    payer = POOL;
    responses.mcp_credit_pool = { data: { balance: 5990 }, error: null };
    responses.organizations = { data: { name: 'Acme team', seat_limit: 2, pool_monthly_credits: 3000 }, error: null };
    likeResponder = () => ({ data: [{ idempotency_key: 'pool:org1:2026-11:c6000' }], error: null });
    expect(await teamPoolSummaryFor('owner@example.com', new Date('2026-11-30T12:00:00Z'))).toEqual({
      orgName: 'Acme team', seats: 2, monthlyCredits: 3000, thisMonthCredits: 6000, balance: 5990,
    });
  });

  it('null for someone who is not on a Team pool', async () => {
    expect(await teamPoolSummaryFor('solo@example.com')).toBeNull();
  });
});

describe('creditAccountFor: a personal balance read error is unknown, never 0 (#1975)', () => {
  it('does not throw; personalBalance and spendable are null for a personal payer', async () => {
    balanceThrows = true;
    const a = await creditAccountFor('u@example.com');
    expect(a.personalBalance).toBeNull();
    expect(a.spendable).toBeNull();
    expect(a.payer).toBe('personal');
  });

  it('a pooled member still gets the pool balance when only the personal read fails', async () => {
    balanceThrows = true;
    payer = POOL;
    responses.mcp_credit_pool = { data: { balance: 4200 }, error: null };
    responses.organizations = { data: { name: 'Acme team', seat_limit: 2, pool_monthly_credits: 3000 }, error: null };
    const a = await creditAccountFor('u@example.com');
    expect(a.personalBalance).toBeNull();
    expect(a.spendable).toBe(4200);
  });
});
