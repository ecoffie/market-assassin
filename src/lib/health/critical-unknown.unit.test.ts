import { expect, it, vi } from 'vitest';
import { recordCriticalUnknown } from './critical-unknown';

function fixture() {
  type Store = NonNullable<Parameters<typeof recordCriticalUnknown>[2]>['store'];
  type Streak = NonNullable<Awaited<ReturnType<Store['read']>>>;
  const rows = new Map<string, Streak>();
  const send = vi.fn(async (_message: { html: string }) => ({ ok: true }));
  const deps = {
    store: {
      read: async (key: string) => rows.get(key) ?? null,
      compareAndSet: async (key: string, expected: number, next: Streak) => {
        if ((rows.get(key)?.version ?? 0) !== expected) return false;
        rows.set(key, next);
        return true;
      },
    },
    send,
    now: () => Date.UTC(2026, 11, 6),
  };
  const run = (day: number, unknown = true, name = 'Alerts Signup') =>
    recordCriticalUnknown({ name, unknown }, Date.UTC(2026, 10, day), deps);

  return { run, send };
}

it('alerts once after three unreadable runs and starts over after a judged result', async () => {
  const { run, send } = fixture();
  await run(1);
  await run(2);
  await run(2); // repeated observation
  await run(2, true, 'Another Critical Check');
  expect(send).not.toHaveBeenCalled();

  await run(3);
  await run(4);
  expect(send).toHaveBeenCalledTimes(1);
  expect(send.mock.calls[0][0].html).toContain('unreadable for 3 consecutive runs since 2026-11-01T00:00:00.000Z');

  await run(5, false);
  await run(4); // stale observation
  await run(6);
  await run(7);
  expect(send).toHaveBeenCalledTimes(1);
  await run(8);
  expect(send).toHaveBeenCalledTimes(2);
  expect(send.mock.calls[1][0].html).toContain('unreadable for 3 consecutive runs since 2026-11-06T00:00:00.000Z');
});

it('retries an alert that was not delivered without resetting the streak', async () => {
  const { run, send } = fixture();
  send.mockResolvedValueOnce({ ok: false });
  await run(1);
  await run(2);
  await run(3);
  await run(4);
  await run(5);
  expect(send).toHaveBeenCalledTimes(2);
  expect(send.mock.calls[1][0].html).toContain('unreadable for 4 consecutive runs');
});
