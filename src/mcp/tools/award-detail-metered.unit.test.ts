/**
 * Reviewer A/B on #3471: get_award_detail's new narrowing args through the REAL metered path — runMeteredTool →
 * the real tool registry (forwards piid, parent_piid, agency, recipient, recipient_uei) → getAwardDetail →
 * classifyBillingOutcome → debit. Only the credit store, payer, paywall and ambassador store are mocked, and
 * the stored rows are the captured shared-PIID fixture. A question the caller still has to answer (ambiguous, or a filter
 * that removed every award of a number the copy has) debits nothing; a resolved award debits the tool price.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('@/lib/mcp/flags', async (orig) => ({
  ...(await orig<typeof import('@/lib/mcp/flags')>()),
  mcpFlags: { enforceTiers: false, extractionGuard: false, extractionEnforce: false, oauth: true, aiHint: false },
}));
vi.mock('@/lib/mcp/credits', async (orig) => ({
  ...(await orig<typeof import('@/lib/mcp/credits')>()),
  getBalance: vi.fn(async () => 1000),
  debitCredits: vi.fn(async () => ({ ok: true, newBalance: 990 })),
  logCall: vi.fn(async () => undefined),
}));
vi.mock('@/lib/mcp/paywall', () => ({
  recordPaywallAttempt: vi.fn(async () => 'attempt-test'),
  paywallMessage: vi.fn(() => 'pay'),
  RESUME_BASE: 'https://getmindy.ai/mcp/continue',
}));
vi.mock('@/lib/ambassadors/store', () => ({ reserveAmbassadorCall: vi.fn(async () => null), refundAmbassadorCall: vi.fn(async () => undefined) }));
vi.mock('@/lib/mcp/payer', () => ({
  resolvePayer: vi.fn().mockResolvedValue({ kind: 'personal' }),
  isChargeable: (r: { kind: string }) => r.kind === 'personal' || r.kind === 'pool',
  getPoolBalance: vi.fn(),
  debitResolvedPayer: vi.fn(async (email: string, amount: number, meta: unknown) => {
    const { debitCredits } = await import('@/lib/mcp/credits');
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const r = await (debitCredits as any)(email, amount, meta);
    return { ...r, payer: 'personal' };
  }),
}));
const announced = vi.hoisted(() => ({ calls: 0 }));
vi.mock('@/lib/dod-contracts/lookup', async (orig) => ({
  ...(await orig<typeof import('@/lib/dod-contracts/lookup')>()),
  defaultDodAwardsSource: () => ({ byContractNumbers: async () => { announced.calls++; return []; }, search: async () => [] }),
}));
vi.mock('@/lib/search-history', () => ({ recordSearchAxes: vi.fn() }));
vi.mock('@/lib/supabase/server-clients', async (orig) => ({
  ...(await orig<object>()),
  getReadClient: (await import('@/lib/awards/__fixtures__/fake-award-table')).fakeReadClient,
}));
vi.mock('@/lib/usaspending/freshness', async (orig) => ({
  ...(await orig<typeof import('@/lib/usaspending/freshness')>()),
  fetchUsaSpendingLastUpdated: vi.fn(async () => '2026-12-14'),
}));

import { runMeteredTool } from '@/lib/mcp/metered';
import { creditsFor } from '@/lib/mcp/tool-registry';
import * as credits from '@/lib/mcp/credits';
import { awardTable, storedFromSearch } from '@/lib/awards/__fixtures__/fake-award-table';
import { ILLUMINA_ID, SHARED_A, SHARED_B, rowsFor } from '@/lib/usaspending/__fixtures__/shared-piid/fake-usaspending';

const ctx = { userEmail: 'u@x.com', apiKeyId: 'k1' };
beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date('2026-12-14T12:00:00Z'));
  vi.clearAllMocks(); announced.calls = 0; awardTable.reset(storedFromSearch([...rowsFor(SHARED_A), ...rowsFor(SHARED_B)]));
});
afterEach(() => { vi.useRealTimers(); });
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const resultOf = (o: any) => o.result ?? o;

describe('get_award_detail through runMeteredTool (real registry forwarding, real billing decision)', () => {
  it('an ambiguous contract number debits nothing', async () => {
    const out = await runMeteredTool('get_award_detail', { piid: SHARED_A }, ctx);
    expect(out).toMatchObject({ ok: true, creditsCharged: 0 });
    expect(credits.debitCredits).not.toHaveBeenCalled();
    expect(resultOf(out)._meta.resolution).toBe('ambiguous');
  });

  it('a filter that removes every award of a number the copy has debits nothing, says how many matched, and skips announcements', async () => {
    const out = await runMeteredTool('get_award_detail', { piid: SHARED_B, recipient: 'NO SUCH VENDOR CORP' }, ctx);
    expect(out).toMatchObject({ ok: true, creditsCharged: 0 });
    expect(credits.debitCredits).not.toHaveBeenCalled();
    const r = resultOf(out);
    expect(r._meta).toMatchObject({ resolution: 'not_found', piid_matches: 28, incomplete_reason: 'narrowing_excluded_all', billing_outcome: 'nonbillable_invalid_input' });
    expect(r.disambiguation).toMatch(/matched 28 awards.*none fit the filters given/);
    expect(r.queried).toMatchObject({ piid: SHARED_B, recipient: 'NO SUCH VENDOR CORP' });
    expect(announced.calls).toBe(0);
  });

  it('parent_piid is forwarded by the registry and the resolved award debits the tool price', async () => {
    const out = await runMeteredTool('get_award_detail', { piid: SHARED_A, parent_piid: '75N92020D00022' }, ctx);
    const price = creditsFor('get_award_detail');
    expect(price).toBeGreaterThan(0);
    expect(out).toMatchObject({ ok: true, creditsCharged: price });
    expect(credits.debitCredits).toHaveBeenCalledTimes(1);
    expect(resultOf(out)._meta).toMatchObject({ resolution: 'found', resolved_id: ILLUMINA_ID, result_state: 'results' });
  });

  it('agency and recipient_uei are forwarded too', async () => {
    const out = await runMeteredTool('get_award_detail', { piid: SHARED_B, agency: 'HHS', recipient_uei: '---' }, ctx);
    // HHS keeps all 28 (all NIH); "---" is no filter at all: still ambiguous, still free.
    expect(out).toMatchObject({ ok: true, creditsCharged: 0 });
    expect(resultOf(out)._meta).toMatchObject({ resolution: 'ambiguous', piid_matches: 28 });
    expect(resultOf(out).queried).toMatchObject({ agency: 'HHS', recipient_uei: '---' });
  });
});
