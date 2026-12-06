/**
 * get_balance (MCP) reports what the caller can SPEND — the same source as the app's Credits
 * console (credit-account.ts). A pooled Team-seat member's calls bill the team pool, so the
 * personal-only answer ("balance: 0") was wrong for a funded team. One fix = every surface.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';

let account: Record<string, unknown>;
vi.mock('@/lib/mcp/credit-account', () => ({ creditAccountFor: vi.fn(async () => account) }));

import { runMcpTool } from './tool-registry';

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

  it('an unreadable personal balance is an error, never "balance: 0" (#1975)', async () => {
    account = { personalBalance: null, payer: 'personal', pool: null, spendable: null };
    await expect(runMcpTool('get_balance', {}, ctx)).rejects.toThrow(/temporarily unavailable/);
  });
});
