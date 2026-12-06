/**
 * get_balance (MCP) reports what the caller can SPEND — the same source as the app's Credits
 * console (credit-account.ts). A pooled Team-seat member's calls bill the team pool, so the
 * personal-only answer ("balance: 0") was wrong for a funded team. One fix = every surface.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';

let account: Record<string, unknown>;
vi.mock('@/lib/mcp/credit-account', () => ({ creditAccountFor: vi.fn(async () => account) }));

import { runMcpTool, listMcpTools } from './tool-registry';

const ctx = { userEmail: 'owner@example.com' } as Parameters<typeof runMcpTool>[2];

beforeEach(() => {
  account = { personalBalance: 75, payer: 'personal', pool: null, spendable: 75 };
});

describe('get_balance', () => {
  it('personal accounts keep the exact prior shape', async () => {
    const { result } = await runMcpTool('get_balance', {}, ctx);
    expect(result).toMatchObject({ balance: 75 });
    expect(result).not.toHaveProperty('team');
  });

  it('a pooled Team-seat member gets the pool balance and where it comes from', async () => {
    account = {
      personalBalance: 0, payer: 'pool', spendable: 6000,
      pool: { poolId: 'p1', orgId: 'o1', orgName: 'Acme team', balance: 6000, monthlyCredits: 3000, seatLimit: 2 },
    };
    const { result } = await runMcpTool('get_balance', {}, ctx);
    expect(result).toMatchObject({
      balance: 6000,
      billed_to: 'team_pool',
      team: { name: 'Acme team', balance: 6000, monthly_credits: 3000, seats: 2 },
      personal_balance: 0,
    });
  });

  it('an unreadable personal balance is "unknown", never "balance: 0" (#1975), and still names the verified account', async () => {
    account = { personalBalance: null, payer: 'personal', pool: null, spendable: null };
    const { result } = await runMcpTool('get_balance', { email: 'someone-else@example.com' }, ctx);
    expect(result).toMatchObject({ balance: 'unknown', account: 'owner@example.com' });
    expect((result as Record<string, unknown>).balance).not.toBe(0);
    expect(JSON.stringify(result)).toMatch(/temporarily unavailable/);
    expect((result as Record<string, unknown>).account).toBe('owner@example.com'); // never the arg
    // an outage, not a success: degraded per the result contract, and metering classifies it as a system failure
    expect((result as { _meta?: Record<string, unknown> })._meta).toMatchObject({ grounded: false, degraded: true, result_state: 'unavailable' });
    const { classifyBillingOutcome } = await import('./credit-integrity');
    const { classifyCallOutcome } = await import('./call-outcome');
    expect(classifyBillingOutcome(result)).toBe('nonbillable_system_failure');
    expect(classifyCallOutcome(result).outcome).toBe('degraded');
  });

  // Customer call 2026-12-05: inside Claude nothing showed which Mindy account the connector
  // was signed into, so a smaller-than-expected balance could not be told apart from a wrong
  // account. get_balance now names the VERIFIED caller (ctx.userEmail) — never an arg.
  it('names the signed-in account (the verified caller) with a reconnect hint', async () => {
    const { result } = await runMcpTool('get_balance', { email: 'someone-else@example.com' }, ctx);
    expect(result).toMatchObject({ balance: 75, account: 'owner@example.com' });
    expect(String(result.account_hint)).toMatch(/disconnect and reconnect Mindy/i);
    expect(result.account).not.toBe('someone-else@example.com'); // an arg can never pick the account
  });

  it('a pooled Team-seat member also sees which account is signed in', async () => {
    account = {
      personalBalance: 0, payer: 'pool', spendable: 6000,
      pool: { poolId: 'p1', orgId: 'o1', orgName: 'Acme team', balance: 6000, monthlyCredits: 3000, seatLimit: 2 },
    };
    const { result } = await runMcpTool('get_balance', {}, ctx);
    expect(result).toMatchObject({ account: 'owner@example.com', billed_to: 'team_pool' });
    expect(String(result.account_hint)).toMatch(/disconnect and reconnect Mindy/i);
  });

  it('the tool description says it returns the signed-in account', () => {
    const defs = listMcpTools() as Array<{ function: { name: string; description: string } }>;
    const def = defs.find((t) => t.function.name === 'get_balance');
    expect(def?.function.description).toMatch(/signed-in Mindy account/i);
  });

  it('a failed TEAM-POOL read is "unknown" (never null a client could coerce to 0) and marked degraded', async () => {
    account = {
      personalBalance: 0, payer: 'pool', spendable: null,
      pool: { poolId: 'p1', orgId: 'o1', orgName: 'Acme team', balance: null, monthlyCredits: null, seatLimit: null },
    };
    const { result } = await runMcpTool('get_balance', {}, ctx);
    expect(result).toMatchObject({ balance: 'unknown', account: 'owner@example.com', billed_to: 'team_pool', team: { balance: 'unknown' } });
    expect(JSON.stringify(result)).not.toMatch(/"balance":null/);
    expect((result as { _meta?: Record<string, unknown> })._meta).toMatchObject({ degraded: true, result_state: 'unavailable' });
  });

  it('a failed PAYER lookup: the readable personal balance is NOT shown as balance (the next call would be refused)', async () => {
    account = { personalBalance: 0, payer: 'unavailable', pool: null, spendable: null };
    const { result } = await runMcpTool('get_balance', {}, ctx);
    expect(result).toMatchObject({ balance: 'unknown', account: 'owner@example.com' });
    expect((result as { _meta?: Record<string, unknown> })._meta).toMatchObject({ degraded: true, degraded_reason: 'payer_unresolved' });
  });
});

