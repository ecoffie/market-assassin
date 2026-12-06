/**
 * Cross-tab auth lock fallback for browsers without the Web Locks API (pre-2022 browsers / legacy WebViews; #3082).
 *
 * When `navigator.locks` exists, supabase-js uses Web Locks natively and `resolveAuthLock()` returns `undefined`.
 * When `navigator.locks` is missing, supabase-js's default lock becomes a no-op, allowing two tabs to race token
 * refreshes or cross-tab session restores during an outage. This provides:
 * 1. An in-process per-key exclusive lock matching auth-js's `LockFunc` timeout semantics
 *    (`acquireTimeout === 0` fails fast with `isAcquireTimeout: true` when busy; `> 0` bounds total wait).
 * 2. A localStorage-backed lease mutex (`mindy-auth-lock:<name>`) with read-after-write ownership verification,
 *    heartbeat renewal for long operations, and automatic expiry recovery if a tab crashes while holding the lock.
 */
import type { LockFunc } from '@supabase/auth-js';

type LockStore = Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>;

interface LockRecord {
  owner: string;
  expiresAt: number;
}

const LOCK_PREFIX = 'mindy-auth-lock:';
const DEFAULT_LEASE_MS = 10_000;
const DEFAULT_POLL_MS = 25;
const DEFAULT_INDEFINITE_CAP_MS = 30_000;

function makeAcquireTimeoutError(name: string): Error & { isAcquireTimeout: true } {
  const err = new Error(`Lock "${name}" was not released within acquireTimeout`) as Error & { isAcquireTimeout: true };
  err.isAcquireTimeout = true;
  return err;
}

function parseLockRecord(raw: string | null): LockRecord | null {
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw) as Partial<LockRecord>;
    if (typeof parsed.owner === 'string' && typeof parsed.expiresAt === 'number' && Number.isFinite(parsed.expiresAt)) {
      return { owner: parsed.owner, expiresAt: parsed.expiresAt };
    }
  } catch {
    /* corrupted record treated as expired */
  }
  return null;
}

function randomOwnerId(): string {
  try {
    if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
      return crypto.randomUUID();
    }
  } catch {
    /* fall through */
  }
  return `${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export interface StorageAuthLockOptions {
  storage?: LockStore | null;
  ownerId?: string;
  leaseMs?: number;
  pollMs?: number;
}

export function createStorageAuthLock(opts: StorageAuthLockOptions = {}): LockFunc {
  const ownerBase = opts.ownerId ?? randomOwnerId();
  const leaseMs = opts.leaseMs ?? DEFAULT_LEASE_MS;
  const pollMs = opts.pollMs ?? DEFAULT_POLL_MS;
  const inProcessQueues = new Map<string, Promise<unknown>>();
  let seq = 0;

  const getStore = (): LockStore | null => {
    if (opts.storage !== undefined) return opts.storage;
    try {
      return typeof window !== 'undefined' ? window.localStorage : null;
    } catch {
      return null;
    }
  };

  return async function storageAuthLock<R>(name: string, acquireTimeout: number, fn: () => Promise<R>): Promise<R> {
    const prev = inProcessQueues.get(name);
    if (acquireTimeout === 0 && prev) {
      throw makeAcquireTimeoutError(name);
    }

    const start = Date.now();
    const deadline = acquireTimeout < 0
      ? start + DEFAULT_INDEFINITE_CAP_MS
      : acquireTimeout === 0
        ? start
        : start + acquireTimeout;

    const waitPrev = async (): Promise<void> => {
      if (!prev) return;
      if (acquireTimeout < 0) {
        await prev.catch(() => undefined);
        return;
      }
      const remaining = deadline - Date.now();
      if (remaining <= 0) throw makeAcquireTimeoutError(name);
      let timer: ReturnType<typeof setTimeout> | undefined;
      try {
        await Promise.race([
          prev.catch(() => undefined),
          new Promise<never>((_resolve, reject) => {
            timer = setTimeout(() => reject(makeAcquireTimeoutError(name)), remaining);
          }),
        ]);
      } finally {
        if (timer !== undefined) clearTimeout(timer);
      }
    };

    let releaseSlot!: () => void;
    const slotDone = new Promise<void>((resolve) => { releaseSlot = resolve; });

    // Wait for our turn in-process BEFORE claiming the slot, so a timed-out waiter never stalls later callers.
    // When uncontended (!inProcessQueues.has(name)), acquire synchronously before invoking fn() so auth-js
    // sets `this.lockAcquired = true` immediately on the same tick (matching lockNoOp / fast-path semantics).
    if (prev) {
      await waitPrev();
    }
    while (inProcessQueues.has(name)) {
      if (acquireTimeout === 0) throw makeAcquireTimeoutError(name);
      const current = inProcessQueues.get(name)!;
      if (acquireTimeout < 0) {
        await current.catch(() => undefined);
      } else {
        const remaining = deadline - Date.now();
        if (remaining <= 0) throw makeAcquireTimeoutError(name);
        let timer: ReturnType<typeof setTimeout> | undefined;
        try {
          await Promise.race([
            current.catch(() => undefined),
            new Promise<never>((_resolve, reject) => {
              timer = setTimeout(() => reject(makeAcquireTimeoutError(name)), remaining);
            }),
          ]);
        } finally {
          if (timer !== undefined) clearTimeout(timer);
        }
      }
    }

    inProcessQueues.set(name, slotDone);
    try {
      const store = getStore();
      if (!store) return await fn();

      const key = `${LOCK_PREFIX}${name}`;
      const token = `${ownerBase}:${++seq}`;
      let acquired = false;
      let contended = false;

      while (true) {
        const now = Date.now();
        try {
          const current = parseLockRecord(store.getItem(key));
          if (!current || current.expiresAt <= now || current.owner === token) {
            store.setItem(key, JSON.stringify({ owner: token, expiresAt: now + leaseMs }));
            if (contended) {
              // Brief settle window after contention so two tabs waking on the same released/expired lock
              // detect an overwrite before entering fn(). Uncontended single-tab calls stay synchronous.
              const settleMs = Math.min(15, Math.max(1, Math.floor(pollMs / 2)));
              await sleep(settleMs);
            }
            const verify = parseLockRecord(store.getItem(key));
            if (verify?.owner === token) {
              acquired = true;
              break;
            }
            contended = true;
          } else {
            contended = true;
          }
        } catch {
          // Storage blocked (e.g. private browsing quota/security error): run under in-process lock.
          return await fn();
        }
        if (now >= deadline) {
          throw makeAcquireTimeoutError(name);
        }
        const jitter = Math.floor(Math.random() * Math.max(1, Math.floor(pollMs / 2)));
        await sleep(Math.min(pollMs + jitter, Math.max(1, deadline - Date.now())));
      }

      const renewIntervalMs = Math.max(50, Math.floor(leaseMs / 2));
      const renewTimer = setInterval(() => {
        try {
          const current = parseLockRecord(store.getItem(key));
          if (current?.owner === token) {
            store.setItem(key, JSON.stringify({ owner: token, expiresAt: Date.now() + leaseMs }));
          }
        } catch {
          /* ignore */
        }
      }, renewIntervalMs);

      try {
        return await fn();
      } finally {
        clearInterval(renewTimer);
        if (acquired) {
          try {
            const current = parseLockRecord(store.getItem(key));
            if (current?.owner === token) {
              store.removeItem(key);
            }
          } catch {
            /* ignore */
          }
        }
      }
    } finally {
      if (inProcessQueues.get(name) === slotDone) {
        inProcessQueues.delete(name);
      }
      releaseSlot();
    }
  };
}

/**
 * Returns `undefined` when native Web Locks (`navigator.locks`) are available so supabase-js uses them directly.
 * Returns a localStorage-backed cross-tab LockFunc on browsers without Web Locks (pre-2022 / legacy WebViews).
 */
export function resolveAuthLock(opts?: { hasWebLocks?: boolean }): LockFunc | undefined {
  const hasWebLocks = opts?.hasWebLocks ?? (typeof navigator !== 'undefined' && typeof navigator.locks?.request === 'function');
  if (hasWebLocks) return undefined;
  return createStorageAuthLock();
}
