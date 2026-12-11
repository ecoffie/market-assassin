import { expect, it, vi } from 'vitest';
import { acquirePushTokenLease } from './token-lease';

const { leases } = vi.hoisted(() => ({ leases: new Map<string, string>() }));
vi.mock('@vercel/kv', () => ({
  kv: {
    set: async (key: string, owner: string) => {
      if (leases.has(key)) return null;
      leases.set(key, owner);
      return 'OK';
    },
    eval: async (_script: string, [key]: string[], [owner]: string[]) => {
      if (leases.get(key) === owner) leases.delete(key);
    },
  },
}));

it('excludes concurrent token changes during dispatch and permits them after release', async () => {
  const token = 'fixture-token';
  const release = await acquirePushTokenLease(token);
  expect(release).not.toBeNull();
  expect(await acquirePushTokenLease(token)).toBeNull();
  await release?.();
  const releaseNext = await acquirePushTokenLease(token);
  expect(releaseNext).not.toBeNull();
  await releaseNext?.();
});
