import { createHash, randomUUID } from 'node:crypto';
import { kv } from '@vercel/kv';

// Longer than the maximum push cron invocation, with automatic recovery if a worker exits.
const LEASE_SECONDS = 180;
const RELEASE_IF_OWNED = "if redis.call('GET',KEYS[1]) == ARGV[1] then return redis.call('DEL',KEYS[1]) end return 0";

export async function acquirePushTokenLease(token: string): Promise<(() => Promise<void>) | null> {
  const key = `mobile-push:token:${createHash('sha256').update(token).digest('hex')}`;
  const owner = randomUUID();
  try {
    if (await kv.set(key, owner, { nx: true, ex: LEASE_SECONDS }) !== 'OK') return null;
  } catch {
    console.error('[mobile-push] token lease unavailable');
    return null;
  }
  return async () => {
    try {
      await kv.eval(RELEASE_IF_OWNED, [key], [owner]);
    } catch {
      console.error('[mobile-push] token lease release failed');
    }
  };
}
