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

type WriteLease =
  | { ok: true; release(): Promise<void>; invalidateInFlight(): Promise<boolean> }
  | { ok: false; busy: boolean; stale?: boolean };

/**
 * What a writer saw of its owners' deletion epochs when its request began. An owner's epoch moves
 * once every time a complete deletion finishes, so a writer that was authorized before a deletion
 * can tell, under the lease, that the account it was authorized for has since been torn down.
 */
export type VaultEpoch = Record<string, string>;

const EPOCH_UNKNOWN = 'unavailable';

function ownerKey(ownerEmail: string): string {
  return createHash('sha256').update(ownerEmail.trim().toLowerCase()).digest('hex');
}

async function readEpoch(hash: string): Promise<string> {
  try {
    const v = await kv.get<string | number>(`vault:delete-epoch:${hash}`);
    return v == null ? '0' : String(v);
  } catch {
    return EPOCH_UNKNOWN;
  }
}

/**
 * Call BEFORE the request is authorized or does any slow work. Pass every owner whose Vault the
 * request may write. Pass the result to acquireVaultWriteLease / withVaultMutation. A failed read
 * is remembered as unknown, which refuses the write; it is never treated as "no deletion".
 */
export async function captureVaultEpoch(...ownerEmails: string[]): Promise<VaultEpoch> {
  const epoch: VaultEpoch = {};
  if (!vaultCompleteDeletionEnabled()) return epoch;
  for (const email of ownerEmails) {
    const hash = ownerKey(email);
    if (!(hash in epoch)) epoch[hash] = await readEpoch(hash);
  }
  return epoch;
}

/** Add an owner learned after the request began (e.g. a client workspace) without losing earlier ones. */
export async function extendVaultEpoch(epoch: VaultEpoch | undefined, ownerEmail: string): Promise<VaultEpoch> {
  if (!vaultCompleteDeletionEnabled()) return epoch ?? {};
  const hash = ownerKey(ownerEmail);
  if (epoch && hash in epoch) return epoch;
  return { ...(epoch ?? {}), [hash]: await readEpoch(hash) };
}

/**
 * Serialize owner-scoped file and row writes against a complete Vault sweep. With `epoch`, also
 * refuse (stale) when a deletion of any captured owner finished after the request began.
 */
export async function acquireVaultWriteLease(ownerEmail: string, epoch?: VaultEpoch): Promise<WriteLease> {
  if (!vaultCompleteDeletionEnabled()) {
    return { ok: true, release: async () => {}, invalidateInFlight: async () => true };
  }

  const hash = ownerKey(ownerEmail);
  const key = `vault:write-fence:${hash}`;
  const value = randomUUID();
  try {
    if (await kv.set(key, value, { nx: true, ex: LEASE_SECONDS }) !== 'OK') {
      return { ok: false, busy: true };
    }
  } catch {
    console.error('[vault] could not acquire write fence');
    return { ok: false, busy: false };
  }

  const release = async () => {
    try {
      await kv.eval(releaseIfOwned, [key], [value]);
    } catch {
      console.error('[vault] could not release write fence; the lease will expire');
    }
  };

  if (epoch) {
    for (const [capturedHash, captured] of Object.entries(epoch)) {
      const now = await readEpoch(capturedHash);
      if (captured === EPOCH_UNKNOWN || now === EPOCH_UNKNOWN) {
        await release();
        return { ok: false, busy: false };
      }
      if (now !== captured) {
        await release();
        return { ok: false, busy: false, stale: true };
      }
    }
  }

  return {
    ok: true,
    release,
    async invalidateInFlight() {
      try {
        // A fresh random value, never a counter: a counter that is evicted and restarts could
        // return to a value an old writer captured. No TTL; production KV must not evict it.
        return await kv.set(`vault:delete-epoch:${hash}`, randomUUID()) === 'OK';
      } catch {
        console.error('[vault] could not advance the deletion epoch');
        return false;
      }
    },
  };
}

/** Standard refusal for a writer that did not get the lease (409 busy / 409 deleted / 503 unavailable). */
export function vaultFenceRefusal(lease: { busy: boolean; stale?: boolean }): { status: 409 | 503; error: string } {
  if (lease.stale) return { status: 409, error: 'This Vault was deleted while the request was in progress. Nothing was saved.' };
  return lease.busy
    ? { status: 409, error: 'Another Vault operation is in progress. Try again.' }
    : { status: 503, error: 'Vault writes are temporarily unavailable. Try again.' };
}

/** Apply the same fence to route handlers that add Vault rows without a file. */
export async function withVaultMutation(
  ownerEmail: string,
  mutate: () => Promise<NextResponse>,
  epoch?: VaultEpoch,
): Promise<NextResponse> {
  const lease = await acquireVaultWriteLease(ownerEmail, epoch);
  if (!lease.ok) {
    const refusal = vaultFenceRefusal(lease);
    return NextResponse.json({ success: false, error: refusal.error }, { status: refusal.status });
  }
  try {
    return await mutate();
  } finally {
    await lease.release();
  }
}
