import { NextResponse } from 'next/server';
import { createHash, randomUUID } from 'node:crypto';
import { kv } from '@vercel/kv';
import { vaultCompleteDeletionEnabled } from './flags';

// Outlives the maximum invocation of any route that writes Vault files. A
// crashed invocation cannot block later work forever.
const LEASE_SECONDS = 30 * 60;
const releaseIfOwned = `
  if redis.call('GET', KEYS[1]) == ARGV[1] then
    return redis.call('DEL', KEYS[1])
  end
  return 0
`;

type WriteLease = { ok: true; release(): Promise<void> } | { ok: false; busy: boolean };

/** Serialize owner-scoped file and row writes against a complete Vault sweep. */
export async function acquireVaultWriteLease(ownerEmail: string): Promise<WriteLease> {
  if (!vaultCompleteDeletionEnabled()) return { ok: true, release: async () => {} };

  const ownerKey = createHash('sha256').update(ownerEmail.trim().toLowerCase()).digest('hex');
  const key = `vault:write-fence:${ownerKey}`;
  const value = randomUUID();
  try {
    if (await kv.set(key, value, { nx: true, ex: LEASE_SECONDS }) !== 'OK') {
      return { ok: false, busy: true };
    }
  } catch {
    console.error('[vault] could not acquire write fence');
    return { ok: false, busy: false };
  }

  return {
    ok: true,
    async release() {
      try {
        await kv.eval(releaseIfOwned, [key], [value]);
      } catch {
        console.error('[vault] could not release write fence; the lease will expire');
      }
    },
  };
}

/** Apply the same fence to route handlers that add Vault rows without a file. */
export async function withVaultMutation(ownerEmail: string, mutate: () => Promise<NextResponse>): Promise<NextResponse> {
  const lease = await acquireVaultWriteLease(ownerEmail);
  if (!lease.ok) {
    return NextResponse.json({
      success: false,
      error: lease.busy ? 'Another Vault operation is in progress. Try again.' : 'Vault writes are temporarily unavailable. Try again.',
    }, { status: lease.busy ? 409 : 503 });
  }
  try {
    return await mutate();
  } finally {
    await lease.release();
  }
}
