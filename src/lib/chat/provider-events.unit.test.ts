import { describe, it, expect, vi, beforeEach } from 'vitest';

const { logToolError, sendOpsAlert } = vi.hoisted(() => ({
  logToolError: vi.fn(async () => null),
  sendOpsAlert: vi.fn(async () => ({ ok: true })),
}));
vi.mock('@/lib/tool-errors', async (orig) => ({ ...(await orig<typeof import('@/lib/tool-errors')>()), logToolError }));
vi.mock('@/lib/ops-alert', () => ({ sendOpsAlert }));

import { recordProviderEvent, __resetProviderEventCooldown } from './provider-events';

beforeEach(() => { logToolError.mockClear(); sendOpsAlert.mockClear(); __resetProviderEventCooldown(); });

describe('provider events', () => {
  it('a configuration block (planner_unavailable) writes one row per cooldown, not one per turn', async () => {
    for (let i = 0; i < 25; i++) {
      await recordProviderEvent({ kind: 'planner_unavailable', provider: 'anthropic', model: 'claude-sonnet-5', detail: 'not on approved list' });
    }
    expect(logToolError).toHaveBeenCalledTimes(1);
    expect(sendOpsAlert).toHaveBeenCalledTimes(1);
  });

  it('real provider failures are always recorded (alerts stay throttled)', async () => {
    for (let i = 0; i < 3; i++) {
      await recordProviderEvent({ kind: 'planner_failure', provider: 'openai', model: 'gpt-4o', status: 500, detail: 'upstream error' });
    }
    expect(logToolError).toHaveBeenCalledTimes(3);
    expect(sendOpsAlert).toHaveBeenCalledTimes(1);
  });

  it('different providers are tracked separately', async () => {
    await recordProviderEvent({ kind: 'planner_unavailable', provider: 'anthropic', model: 'a', detail: 'x' });
    await recordProviderEvent({ kind: 'planner_unavailable', provider: 'openai', model: 'b', detail: 'x' });
    expect(logToolError).toHaveBeenCalledTimes(2);
  });

  it('a research credit outage alerts at once on its own subject, even right after a generic research failure alert', async () => {
    await recordProviderEvent({ kind: 'research_failure', provider: 'anthropic', model: 'claude-opus-5-5', status: 529, detail: 'overloaded_error: Overloaded' });
    for (let i = 0; i < 39; i++) {
      await recordProviderEvent({ kind: 'research_quota', provider: 'anthropic', model: 'claude-opus-5-5', status: 400, detail: 'credit_balance_too_low: Your credit balance is too low' });
    }
    expect(logToolError).toHaveBeenCalledTimes(40); // every failed turn is a row
    expect(sendOpsAlert).toHaveBeenCalledTimes(2);   // one alert per kind per cooldown, not one per turn
    const subjects = sendOpsAlert.mock.calls.map((c) => (c as unknown as [{ subject: string }])[0].subject);
    expect(subjects[1]).toMatch(/research quota \(provider credit\/billing refusal: research mode is down/);
  });

  it('never throws even when logging and alerting fail', async () => {
    logToolError.mockRejectedValueOnce(new Error('db down'));
    sendOpsAlert.mockRejectedValueOnce(new Error('slack down'));
    vi.spyOn(console, 'error').mockImplementation(() => {});
    await expect(recordProviderEvent({ kind: 'answer_failure', provider: 'openai', model: 'gpt-4o', detail: 'x' })).resolves.toBeUndefined();
  });
});
