/**
 * Codex on #2998: get_balance is a FREE tool. A failed balance read used to be logged status 'success' next to a
 * degraded outcome, so status-based monitoring counted the outage as a success. This drives the REAL path:
 * runMeteredTool -> runMcpTool('get_balance') -> logCall, with only the account read and the log stubbed.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';

let account: Record<string, unknown>;
vi.mock('@/lib/mcp/credit-account', () => ({ creditAccountFor: vi.fn(async () => account) }));
vi.mock('./credits', async (orig) => ({
  ...(await orig<typeof import('./credits')>()),
  getBalance: vi.fn(async () => { throw new Error('balance read failed'); }),
  debitCredits: vi.fn(),
  logCall: vi.fn().mockResolvedValue(undefined),
}));
vi.mock('@/lib/ambassadors/store', () => ({ reserveAmbassadorCall: vi.fn(async () => null), refundAmbassadorCall: vi.fn(async () => undefined) }));

import { runMeteredTool } from './metered';
import * as credits from './credits';

// eslint-disable-next-line @typescript-eslint/no-explicit-any
const logs = () => (credits.logCall as any).mock.calls.map((c: unknown[]) => c[0] as Record<string, unknown>);

beforeEach(() => { vi.clearAllMocks(); });

describe('get_balance outage through the metered path', () => {
  it('a failed personal read: the payload (account + "unknown") is returned, and the call is logged failed/degraded, never success', async () => {
    account = { personalBalance: null, payer: 'personal', pool: null, spendable: null };
    const out = await runMeteredTool('get_balance', {}, { userEmail: 'owner@example.com', apiKeyId: 'k1' });
    expect(out.ok).toBe(true);
    if (out.ok) expect(out.result).toMatchObject({ balance: 'unknown', account: 'owner@example.com' });
    const row = logs().find((l) => l.toolName === 'get_balance')!;
    expect(row.status).toBe('failed');
    expect((row.outcome as Record<string, unknown>).outcome).toBe('degraded');
    expect(row.creditsCharged).toBe(0);
  });
  it('a healthy read is still logged success', async () => {
    account = { personalBalance: 75, payer: 'personal', pool: null, spendable: 75 };
    await runMeteredTool('get_balance', {}, { userEmail: 'owner@example.com', apiKeyId: 'k1' });
    expect(logs().find((l) => l.toolName === 'get_balance')!.status).toBe('success');
  });
});
