import { describe, it, expect, vi, beforeEach } from 'vitest';

vi.mock('./tool-registry', () => ({
  isMcpTool: vi.fn(),
  creditsFor: vi.fn(),
  runMcpTool: vi.fn(),
}));
vi.mock('./credits', () => ({
  getBalance: vi.fn(),
  debitCredits: vi.fn(),
  logCall: vi.fn().mockResolvedValue(undefined),
}));
// insufficient_credits → recordPaywallAttempt → live Supabase without this mock
// (hung unit gate 2026-11-21). Same shape as metered.ambassador.unit.test.ts.
vi.mock('./paywall', () => ({
  recordPaywallAttempt: vi.fn(async () => 'attempt-test'),
  paywallMessage: vi.fn(() => 'pay'),
  RESUME_BASE: 'https://getmindy.ai/mcp/continue',
}));
vi.mock('@/lib/ambassadors/store', () => ({ reserveAmbassadorCall: vi.fn(async () => null), refundAmbassadorCall: vi.fn(async () => undefined) }));
// PR 4A: runMeteredTool now resolves WHO PAYS before charging. Mocked to the
// production-today answer — zero pools exist, so every real caller is `personal` and
// `debitResolvedPayer` delegates straight to `debitCredits`. Mocking it this way keeps
// these tests asserting the SAME behaviour they always did (the personal path), which
// is exactly the regression this PR must not cause.
vi.mock('./payer', () => ({
  resolvePayer: vi.fn().mockResolvedValue({ kind: 'personal' }),
  isChargeable: (r: { kind: string }) => r.kind === 'personal' || r.kind === 'pool',
  getPoolBalance: vi.fn(),
  debitResolvedPayer: vi.fn(async (email: string, amount: number, meta: unknown) => {
    const { debitCredits } = await import('./credits');
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const r = await (debitCredits as any)(email, amount, meta);
    return { ...r, payer: 'personal' };
  }),
}));

import { runMeteredTool } from './metered';
import * as registry from './tool-registry';
import * as credits from './credits';

const ctx = { userEmail: 'u@x.com', apiKeyId: 'k1' };
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const m = (fn: unknown) => fn as any;

beforeEach(() => {
  vi.clearAllMocks();
  m(credits.logCall).mockResolvedValue(undefined);
  m(registry.isMcpTool).mockReturnValue(true);
});

describe('runMeteredTool', () => {
  it('rejects an unknown tool without running or charging', async () => {
    m(registry.isMcpTool).mockReturnValue(false);
    const r = await runMeteredTool('nope', {}, ctx);
    expect(r.ok).toBe(false);
    expect(r.ok === false && r.error.code).toBe('unknown_tool');
    expect(registry.runMcpTool).not.toHaveBeenCalled();
  });

  it('rejects insufficient balance BEFORE running the tool (top-up message)', async () => {
    m(registry.creditsFor).mockReturnValue(5);
    m(credits.getBalance).mockResolvedValue(2);
    const r = await runMeteredTool('get_contractor_profile', {}, ctx);
    expect(r.ok).toBe(false);
    expect(r.ok === false && r.error.code).toBe('insufficient_credits');
    expect(registry.runMcpTool).not.toHaveBeenCalled();
    expect(credits.debitCredits).not.toHaveBeenCalled();
    expect(credits.logCall).toHaveBeenCalledWith(expect.objectContaining({ status: 'rejected_no_credits', creditsCharged: 0 }));
  });

  it('debits on success by exactly the tool price', async () => {
    m(registry.creditsFor).mockReturnValue(5);
    m(credits.getBalance).mockResolvedValue(10);
    m(registry.runMcpTool).mockResolvedValue({ result: { a: 1 }, credits: 5 });
    m(credits.debitCredits).mockResolvedValue({ ok: true, newBalance: 5 });
    const r = await runMeteredTool('get_contractor_profile', {}, ctx);
    expect(r).toMatchObject({ ok: true, creditsCharged: 5, balance: 5 });
    expect(credits.debitCredits).toHaveBeenCalledTimes(1);
    expect(credits.logCall).toHaveBeenCalledWith(expect.objectContaining({ status: 'success', creditsCharged: 5 }));
  });

  it('a failed tool debits 0 and never calls debit', async () => {
    m(registry.creditsFor).mockReturnValue(5);
    m(credits.getBalance).mockResolvedValue(10);
    m(registry.runMcpTool).mockRejectedValue(new Error('boom'));
    const r = await runMeteredTool('get_contractor_profile', {}, ctx);
    expect(r.ok).toBe(false);
    expect(r.ok === false && r.error.code).toBe('tool_error');
    expect(r.creditsCharged).toBe(0);
    expect(credits.debitCredits).not.toHaveBeenCalled();
    expect(credits.logCall).toHaveBeenCalledWith(expect.objectContaining({ status: 'failed', creditsCharged: 0 }));
  });

  it('a free tool (cost 0) runs with no pre-check and no debit', async () => {
    m(registry.creditsFor).mockReturnValue(0);
    m(registry.runMcpTool).mockResolvedValue({ result: { balance: 3 }, credits: 0 });
    const r = await runMeteredTool('get_balance', {}, ctx);
    expect(r).toMatchObject({ ok: true, creditsCharged: 0 });
    expect(credits.getBalance).not.toHaveBeenCalled(); // no pre-check for free tools
    expect(credits.debitCredits).not.toHaveBeenCalled();
  });

  it('edge race: debit fails after a successful run → deliver result, charge 0, mark uncharged', async () => {
    m(registry.creditsFor).mockReturnValue(5);
    m(credits.getBalance).mockResolvedValue(10);
    m(registry.runMcpTool).mockResolvedValue({ result: { a: 1 }, credits: 5 });
    m(credits.debitCredits).mockResolvedValue({ ok: false, newBalance: 1 });
    const r = await runMeteredTool('get_contractor_profile', {}, ctx);
    expect(r).toMatchObject({ ok: true, creditsCharged: 0 });
    expect(credits.logCall).toHaveBeenCalledWith(expect.objectContaining({ status: 'uncharged', creditsCharged: 0 }));
  });

  // capability_market_match charging contract (Eric 2026-09-15):
  // coverage timeout → degraded+!grounded → DEFECT-7 uncharged;
  // grounded core + omitted enrichment → full price (sections_omitted is not a discount).
  it('coverage-timeout shape (degraded && !grounded) is uncharged — DEFECT-7', async () => {
    m(registry.creditsFor).mockReturnValue(50);
    m(credits.getBalance).mockResolvedValue(100);
    m(registry.runMcpTool).mockResolvedValue({
      result: {
        market: null,
        _meta: { grounded: false, degraded: true, degraded_reason: 'deadline_exceeded' },
      },
      credits: 50,
    });
    const r = await runMeteredTool('capability_market_match', {}, ctx);
    expect(r).toMatchObject({ ok: true, creditsCharged: 0 });
    expect(credits.debitCredits).not.toHaveBeenCalled();
    expect(credits.logCall).toHaveBeenCalledWith(expect.objectContaining({ status: 'uncharged', creditsCharged: 0 }));
  });

  it('grounded core + sections_omitted still bills the full tool price', async () => {
    m(registry.creditsFor).mockReturnValue(50);
    m(credits.getBalance).mockResolvedValue(100);
    m(registry.runMcpTool).mockResolvedValue({
      result: {
        market: { lead_keyword: 'cnc', total_market: 1 },
        competitors: [],
        _meta: {
          grounded: true,
          degraded: false,
          sections_omitted: ['competitors', 'forecasts'],
        },
      },
      credits: 50,
    });
    m(credits.debitCredits).mockResolvedValue({ ok: true, newBalance: 50 });
    const r = await runMeteredTool('capability_market_match', {}, ctx);
    expect(r).toMatchObject({ ok: true, creditsCharged: 50, balance: 50 });
    expect(credits.debitCredits).toHaveBeenCalledWith('u@x.com', 50, expect.anything());
    expect(credits.logCall).toHaveBeenCalledWith(expect.objectContaining({ status: 'success', creditsCharged: 50 }));
  });
});

describe('runMeteredTool — pooled team credits (PRD-pooled-team-credits)', () => {
  const pool = { kind: 'pool', poolId: 'p1', orgId: 'o1', orgName: 'Acme' };

  it('an empty TEAM pool refuses with a team message — never the personal paywall', async () => {
    const payer = await import('./payer');
    m(payer.resolvePayer).mockResolvedValueOnce(pool);
    m(payer.getPoolBalance).mockResolvedValueOnce(2);
    m(registry.creditsFor).mockReturnValue(5);
    const r = await runMeteredTool('get_contractor_profile', {}, ctx);
    expect(r.ok).toBe(false);
    expect(r.ok === false && r.error.code).toBe('team_pool_insufficient_credits');
    expect(r.ok === false && r.error.message).toMatch(/Acme/);
    // No pool top-up purchase exists, so nothing may promise the owner can buy more.
    expect(r.ok === false && r.error.message).not.toMatch(/can add credits|top up|getmindy\.ai\/mcp/i);
    expect(r.ok === false && r.error.commercial).toBeUndefined(); // no personal checkout
    expect(registry.runMcpTool).not.toHaveBeenCalled();
    expect(credits.getBalance).not.toHaveBeenCalled(); // personal balance is irrelevant
  });

  it('a pooled debit never signals PERSONAL auto-recharge, even when the pool runs low', async () => {
    const payer = await import('./payer');
    m(payer.resolvePayer).mockResolvedValueOnce(pool);
    m(payer.getPoolBalance).mockResolvedValueOnce(100);
    m(registry.creditsFor).mockReturnValue(5);
    m(registry.runMcpTool).mockResolvedValue({ result: { a: 1 }, credits: 5 });
    m(payer.debitResolvedPayer).mockResolvedValueOnce({ ok: true, newBalance: 1, payer: 'pool', poolId: 'p1' });
    const r = await runMeteredTool('get_contractor_profile', {}, ctx);
    expect(r).toMatchObject({ ok: true, creditsCharged: 5, balance: 1, needsRecharge: false });
    // The transport shows the TEAM footer only if it knows the pool paid.
    expect(r).toMatchObject({ funding: { kind: 'pool', orgId: 'o1', orgName: 'Acme' } });
  });

  it('a personal debit still signals auto-recharge when low (unchanged behaviour)', async () => {
    m(registry.creditsFor).mockReturnValue(5);
    m(credits.getBalance).mockResolvedValue(10);
    m(registry.runMcpTool).mockResolvedValue({ result: { a: 1 }, credits: 5 });
    m(credits.debitCredits).mockResolvedValue({ ok: true, newBalance: 1 });
    const r = await runMeteredTool('get_contractor_profile', {}, ctx);
    expect(r).toMatchObject({ ok: true, needsRecharge: true });
    expect(r.ok && r.funding).toBeUndefined(); // personal calls carry no pool funding
  });

  it('an uncharged pooled call reports the POOL balance, not the personal one', async () => {
    const payer = await import('./payer');
    m(payer.resolvePayer).mockResolvedValueOnce(pool);
    m(payer.getPoolBalance).mockResolvedValue(700);
    m(registry.creditsFor).mockReturnValue(5);
    m(registry.runMcpTool).mockResolvedValue({ result: { _meta: { degraded: true, grounded: false } }, credits: 5 });
    const r = await runMeteredTool('get_contractor_profile', {}, ctx);
    expect(r).toMatchObject({ ok: true, creditsCharged: 0, balance: 700 });
    expect(credits.getBalance).not.toHaveBeenCalled();
  });
});
