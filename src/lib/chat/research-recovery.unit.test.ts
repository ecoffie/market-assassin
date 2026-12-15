import { describe, it, expect, vi } from 'vitest';
import {
  findRecoveredAssistantMessage,
  pollForRecoveredAnswer,
  sleepWithSignal,
} from './research-recovery';

describe('findRecoveredAssistantMessage', () => {
  it('returns null until the persisted assistant count exceeds priorAssistantCount', () => {
    expect(findRecoveredAssistantMessage([], 0)).toBeNull();
    expect(findRecoveredAssistantMessage([{ role: 'user', content: 'hi' }], 0)).toBeNull();
    expect(findRecoveredAssistantMessage([{ role: 'assistant', content: '   ' }], 0)).toBeNull();
    expect(findRecoveredAssistantMessage([
      { role: 'user', content: 'q1' },
      { role: 'assistant', content: 'a1' },
    ], 1)).toBeNull();
  });

  it('returns the newest persisted assistant message once it exceeds priorAssistantCount', () => {
    const saved = [
      { id: '1', role: 'user', content: 'q1' },
      { id: '2', role: 'assistant', content: 'a1' },
      { id: '3', role: 'user', content: 'q2' },
      { id: '4', role: 'assistant', content: 'Top 25 buyers for 541613.' },
    ];
    expect(findRecoveredAssistantMessage(saved, 1)).toEqual(saved[3]);
  });
});

describe('pollForRecoveredAnswer', () => {
  it('polls until the server finishes persisting and tolerates transient fetch errors', async () => {
    let calls = 0;
    const wait = vi.fn(async () => {});
    const fetchMessages = vi.fn(async () => {
      calls++;
      if (calls === 1) return [];
      if (calls === 2) throw new Error('network blip');
      return [
        { id: 'u1', role: 'user', content: 'Identify Top 25 Buyers' },
        { id: 'a1', role: 'assistant', content: 'Here are the top 25 buyers.' },
      ];
    });

    const found = await pollForRecoveredAnswer({
      fetchMessages,
      priorAssistantCount: 0,
      attempts: 5,
      intervalMs: 100,
      wait,
    });

    expect(found).toEqual({ id: 'a1', role: 'assistant', content: 'Here are the top 25 buyers.' });
    expect(fetchMessages).toHaveBeenCalledTimes(3);
    expect(wait).toHaveBeenCalledTimes(2);
  });

  it('returns null after exhausting attempts without a new assistant message', async () => {
    const wait = vi.fn(async () => {});
    const fetchMessages = vi.fn(async () => [{ id: 'u1', role: 'user', content: 'q' }]);

    const found = await pollForRecoveredAnswer({
      fetchMessages,
      priorAssistantCount: 0,
      attempts: 3,
      intervalMs: 50,
      wait,
    });

    expect(found).toBeNull();
    expect(fetchMessages).toHaveBeenCalledTimes(3);
    expect(wait).toHaveBeenCalledTimes(2);
  });

  it('stops immediately when aborted or when shouldStop returns true', async () => {
    const ac = new AbortController();
    const fetchMessages = vi.fn(async () => {
      ac.abort();
      return [];
    });
    const wait = vi.fn(async () => {});

    const found = await pollForRecoveredAnswer({
      fetchMessages,
      priorAssistantCount: 0,
      signal: ac.signal,
      attempts: 5,
      intervalMs: 1_000,
      wait,
    });

    expect(found).toBeNull();
    expect(fetchMessages).toHaveBeenCalledTimes(1);
    expect(wait).not.toHaveBeenCalled();
  });

  it('sleepWithSignal wakes immediately on abort', async () => {
    const ac = new AbortController();
    const t0 = Date.now();
    const p = sleepWithSignal(10_000, ac.signal);
    ac.abort();
    await p;
    expect(Date.now() - t0).toBeLessThan(500);
  });
});
