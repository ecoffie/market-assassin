/**
 * Cross-tab auth lock fallback for browsers without the Web Locks API (pre-2022 browsers / legacy WebViews; #3082).
 *
 * When `navigator.locks` exists, supabase-js uses Web Locks natively and `resolveFallbackAuth()` /
 * `resolveAuthLock()` return `undefined`. When `navigator.locks` is missing, supabase-js's default lock becomes
 * a no-op, allowing two tabs to race token refreshes or cross-tab session restores during an outage. This provides:
 * 1. An in-process per-key exclusive lock matching auth-js's `LockFunc` timeout semantics
 *    (`acquireTimeout === 0` fails fast with `isAcquireTimeout: true` when busy; `> 0` bounds total wait).
 * 2. Lamport's fast mutual exclusion algorithm (1987) over localStorage read/write registers
 *    (`mindy-auth-lock:<name>` for Y, `:x` for X, `:b:<token>` per contender), providing best-effort cross-tab
 *    mutual exclusion without hardware CAS, synchronous uncontended acquisition, heartbeat renewal for long
 *    operations, and automatic lease-expiry recovery if a tab crashes while holding the lock.
 * 3. Lease-fenced session writes (`storage`) and auth fetches (`wrapFetch`) plus post-callback expiry validation:
 *    if a tab is suspended or throttled past lease expiry and another tab takes over, the resumed holder's
 *    in-flight auth fetch is aborted/rejected and any session write/remove is refused with `isLockExpired: true`
 *    before mutating localStorage or emitting stale `TOKEN_REFRESHED` / `SIGNED_OUT` state.
 */
import type { LockFunc } from '@supabase/auth-js';

type LockStore = Pick<Storage, 'getItem' | 'setItem' | 'removeItem' | 'key' | 'length'>;
type AuthStorage = Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>;

interface LockRecord {
  owner: string;
  expiresAt: number;
}

interface ActiveHold {
  name: string;
  store: LockStore;
  token: string;
  yKey: string;
  bKey: string;
  holdsB: boolean;
  leaseExpiresAt: number;
  fenced: boolean;
  abortController: AbortController | null;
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

function makeLockExpiredError(name: string): Error & { isLockExpired: true } {
  const err = new Error(`Lock "${name}" lease expired before protected operation completed`) as Error & { isLockExpired: true };
  err.isLockExpired = true;
  return err;
}

function isSupabaseAuthRequest(input: RequestInfo | URL): boolean {
  const raw = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
  try {
    return new URL(raw, 'https://localhost').pathname.includes('/auth/v1/');
  } catch {
    return raw.includes('/auth/v1/');
  }
}

function linkAbortSignals(
  leaseSignal: AbortSignal | undefined,
  callerSignal: AbortSignal | null | undefined,
): { signal: AbortSignal | undefined; cleanup: () => void } {
  if (!leaseSignal) return { signal: callerSignal ?? undefined, cleanup: () => {} };
  if (!callerSignal) return { signal: leaseSignal, cleanup: () => {} };
  if (typeof AbortController === 'undefined') return { signal: leaseSignal, cleanup: () => {} };
  const merged = new AbortController();
  const onAbort = (src: AbortSignal) => {
    if (!merged.signal.aborted) {
      merged.abort(src.reason);
    }
  };
  if (leaseSignal.aborted) {
    onAbort(leaseSignal);
    return { signal: merged.signal, cleanup: () => {} };
  }
  if (callerSignal.aborted) {
    onAbort(callerSignal);
    return { signal: merged.signal, cleanup: () => {} };
  }
  const onLeaseAbort = () => onAbort(leaseSignal);
  const onCallerAbort = () => onAbort(callerSignal);
  leaseSignal.addEventListener('abort', onLeaseAbort, { once: true });
  callerSignal.addEventListener('abort', onCallerAbort, { once: true });
  return {
    signal: merged.signal,
    cleanup: () => {
      leaseSignal.removeEventListener('abort', onLeaseAbort);
      callerSignal.removeEventListener('abort', onCallerAbort);
    },
  };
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

function hasOtherLiveContender(store: LockStore, bPrefix: string, selfBKey: string, now: number): boolean {
  const expiredKeys: string[] = [];
  let found = false;

  // Snapshot keys safely: scan both forward and reverse and re-scan if store.length changed mid-pass
  // (protects against a concurrent tab deleting an earlier key and shifting indices downward).
  for (let pass = 0; pass < 3; pass++) {
    const lenBefore = store.length;
    const seen = new Set<string>();
    for (let i = 0; i < store.length; i++) {
      const k = store.key(i);
      if (k && k.startsWith(bPrefix) && k !== selfBKey) seen.add(k);
    }
    for (let i = store.length - 1; i >= 0; i--) {
      const k = store.key(i);
      if (k && k.startsWith(bPrefix) && k !== selfBKey) seen.add(k);
    }
    for (const k of seen) {
      const rec = parseLockRecord(store.getItem(k));
      if (rec && rec.expiresAt > now) {
        found = true;
      } else {
        expiredKeys.push(k);
      }
    }
    if (found || store.length === lenBefore) break;
  }

  for (const k of expiredKeys) {
    try {
      store.removeItem(k);
    } catch {
      /* ignore */
    }
  }
  return found;
}

function isQuotaError(err: unknown): boolean {
  if (!err || typeof err !== 'object') return false;
  const e = err as { name?: string; code?: number };
  return e.name === 'QuotaExceededError' || e.name === 'NS_ERROR_DOM_QUOTA_REACHED' || e.code === 22 || e.code === 1014;
}

function isContenderAlive(store: LockStore, bPrefix: string, owner: string, now: number): boolean {
  const rec = parseLockRecord(store.getItem(`${bPrefix}${owner}`));
  return !!rec && rec.expiresAt > now;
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

export type StorageLockStep = 'after_b' | 'after_x' | 'after_y_read' | 'after_y_write' | 'after_x_read';

export interface StorageAuthLockOptions {
  storage?: LockStore | null;
  ownerId?: string;
  leaseMs?: number;
  pollMs?: number;
  /** Clock function (defaults to `Date.now`; injectable for deterministic suspension tests). */
  now?: () => number;
  /** Test-only hook to deterministically pause between storage register ops across two contexts. */
  onStep?: (step: StorageLockStep) => void | Promise<void>;
}

export interface FencedStorageAuth {
  lock: LockFunc;
  /** Lease-fenced Storage adapter: rejects `setItem`/`removeItem` once an active lock hold expires. */
  storage: AuthStorage;
  /** Wraps `fetch` so auth requests (`/auth/v1/*`) under an expired lock hold abort/reject before returning tokens. */
  wrapFetch: (baseFetch?: typeof fetch) => typeof fetch;
  /** Returns true iff the named lock (or all active holds) is currently held with a live, unexpired lease. */
  isActiveLeaseValid: (name?: string) => boolean;
}

export function createFencedStorageAuth(opts: StorageAuthLockOptions = {}): FencedStorageAuth {
  const ownerBase = opts.ownerId ?? randomOwnerId();
  const leaseMs = opts.leaseMs ?? DEFAULT_LEASE_MS;
  const pollMs = opts.pollMs ?? DEFAULT_POLL_MS;
  const nowFn = opts.now ?? Date.now;
  const onStep = opts.onStep;
  const inProcessQueues = new Map<string, Promise<unknown>>();
  const activeHolds = new Map<string, ActiveHold>();
  const memoryFallback = new Map<string, string>();
  let seq = 0;

  const getStore = (): LockStore | null => {
    if (opts.storage !== undefined) return opts.storage;
    try {
      return typeof window !== 'undefined' ? window.localStorage : null;
    } catch {
      return null;
    }
  };

  const fenceHold = (hold: ActiveHold) => {
    if (!hold.fenced) {
      hold.fenced = true;
      try {
        hold.abortController?.abort(makeLockExpiredError(hold.name));
      } catch {
        /* ignore */
      }
    }
  };

  const isHoldValid = (hold: ActiveHold): boolean => {
    if (hold.fenced) return false;
    const now = nowFn();
    if (now >= hold.leaseExpiresAt) {
      fenceHold(hold);
      return false;
    }
    try {
      const curY = parseLockRecord(hold.store.getItem(hold.yKey));
      if (!curY || curY.expiresAt <= now) {
        fenceHold(hold);
        return false;
      }
      if (hold.holdsB) {
        const curB = parseLockRecord(hold.store.getItem(hold.bKey));
        if (!curB || curB.owner !== hold.token || curB.expiresAt <= now) {
          fenceHold(hold);
          return false;
        }
        return true;
      }
      if (curY.owner !== hold.token) {
        fenceHold(hold);
        return false;
      }
      return true;
    } catch {
      fenceHold(hold);
      return false;
    }
  };

  const assertHoldsValidForKey = (storageKey?: string): ActiveHold | null => {
    if (activeHolds.size === 0) return null;
    if (activeHolds.size === 1) {
      const hold = activeHolds.values().next().value!;
      if (!isHoldValid(hold)) throw makeLockExpiredError(hold.name);
      return hold;
    }
    let matched: ActiveHold | null = null;
    if (storageKey) {
      for (const hold of activeHolds.values()) {
        const base = hold.name.startsWith('lock:') ? hold.name.slice(5) : hold.name;
        if (storageKey === base || storageKey.startsWith(`${base}-`)) {
          if (!isHoldValid(hold)) throw makeLockExpiredError(hold.name);
          matched = hold;
        }
      }
    }
    if (matched) return matched;
    for (const hold of activeHolds.values()) {
      if (!isHoldValid(hold)) throw makeLockExpiredError(hold.name);
    }
    return activeHolds.values().next().value ?? null;
  };

  const storage: AuthStorage = {
    getItem(key: string): string | null {
      const store = getStore();
      if (!store) return memoryFallback.get(key) ?? null;
      try {
        return store.getItem(key);
      } catch {
        return memoryFallback.get(key) ?? null;
      }
    },
    setItem(key: string, value: string): void {
      assertHoldsValidForKey(key);
      const store = getStore();
      if (!store) {
        memoryFallback.set(key, value);
        return;
      }
      try {
        store.setItem(key, value);
      } catch (err) {
        if (isQuotaError(err)) throw err;
        memoryFallback.set(key, value);
      }
    },
    removeItem(key: string): void {
      assertHoldsValidForKey(key);
      const store = getStore();
      if (!store) {
        memoryFallback.delete(key);
        return;
      }
      try {
        store.removeItem(key);
      } catch {
        memoryFallback.delete(key);
      }
    },
  };

  const wrapFetch = (baseFetch?: typeof fetch): typeof fetch => {
    return async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
      const fn = baseFetch ?? globalThis.fetch;
      if (!isSupabaseAuthRequest(input) || activeHolds.size === 0) {
        return fn(input, init);
      }
      const hold = assertHoldsValidForKey();
      const callerSignal = init?.signal ?? (typeof input === 'object' && input !== null && 'signal' in input ? (input as Request).signal : undefined);
      const { signal, cleanup } = linkAbortSignals(hold?.abortController?.signal, callerSignal);
      try {
        const res = await fn(input, signal ? { ...init, signal } : init);
        if (hold && !isHoldValid(hold)) {
          throw makeLockExpiredError(hold.name);
        }
        return res;
      } catch (err) {
        if (hold && !isHoldValid(hold)) {
          throw makeLockExpiredError(hold.name);
        }
        throw err;
      } finally {
        cleanup();
      }
    };
  };

  const isActiveLeaseValid = (name?: string): boolean => {
    if (name !== undefined) {
      const hold = activeHolds.get(name);
      return !!hold && isHoldValid(hold);
    }
    if (activeHolds.size === 0) return false;
    for (const hold of activeHolds.values()) {
      if (!isHoldValid(hold)) return false;
    }
    return true;
  };

  const lock: LockFunc = async function storageAuthLock<R>(name: string, acquireTimeout: number, fn: () => Promise<R>): Promise<R> {
    const prev = inProcessQueues.get(name);
    if (acquireTimeout === 0 && prev) {
      throw makeAcquireTimeoutError(name);
    }

    const start = nowFn();
    // Note: acquireTimeout < 0 is bounded to DEFAULT_INDEFINITE_CAP_MS (30s) rather than waiting forever,
    // so a wedged lock in a legacy browser errors instead of hanging getSession() indefinitely.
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
      const remaining = deadline - nowFn();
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
        const remaining = deadline - nowFn();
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

      const yKey = `${LOCK_PREFIX}${name}`;
      const xKey = `${LOCK_PREFIX}${name}:x`;
      const bPrefix = `${LOCK_PREFIX}${name}:b:`;
      const token = `${ownerBase}:${++seq}`;
      const bKey = `${bPrefix}${token}`;
      let acquired = false;
      let holdsB = false;
      let leaseExpiresAt = 0;

      const writeLease = (k: string, at: number) => {
        store.setItem(k, JSON.stringify({ owner: token, expiresAt: at + leaseMs }));
      };
      const clearB = () => {
        if (!holdsB) return;
        holdsB = false;
        try {
          store.removeItem(bKey);
        } catch {
          /* ignore */
        }
      };

      let firstAttempt = true;
      while (true) {
        const now = nowFn();
        if (!firstAttempt && now > deadline) {
          clearB();
          throw makeAcquireTimeoutError(name);
        }
        firstAttempt = false;
        try {
          // Lamport's fast mutual exclusion algorithm (1987) over Storage read/write registers:
          //   1. b[i] := true
          //   2. x := i
          //   3. if y != 0: b[i] := false; await y == 0; retry
          //   4. y := i
          //   5. if x != i:
          //        b[i] := false
          //        for all live j != i: await !b[j]
          //        if y != i: await y == 0; retry
          writeLease(bKey, now);
          holdsB = true;
          leaseExpiresAt = now + leaseMs;
          if (onStep) await onStep('after_b');

          writeLease(xKey, now);
          if (onStep) await onStep('after_x');

          const y1 = parseLockRecord(store.getItem(yKey));
          if (onStep) await onStep('after_y_read');

          if (y1 && y1.expiresAt > now && y1.owner !== token) {
            clearB();
          } else {
            writeLease(yKey, now);
            if (onStep) await onStep('after_y_write');

            const x1 = parseLockRecord(store.getItem(xKey));
            if (onStep) await onStep('after_x_read');

            if (x1?.owner === token) {
              // Fast path: uncontended (synchronous when onStep is unset).
              acquired = true;
              break;
            }

            // Contention detected: release b[i], then wait until every other live contender
            // finishes its b[j] phase (or expires) before checking whether we still own y.
            clearB();
            while (hasOtherLiveContender(store, bPrefix, bKey, nowFn())) {
              if (nowFn() >= deadline) {
                // If no other contender remains at exit, avoid leaving an abandoned y=token behind.
                if (!hasOtherLiveContender(store, bPrefix, bKey, nowFn())) {
                  try {
                    const curY = parseLockRecord(store.getItem(yKey));
                    if (curY?.owner === token) store.removeItem(yKey);
                  } catch {
                    /* ignore */
                  }
                }
                throw makeAcquireTimeoutError(name);
              }
              const jitter = Math.floor(Math.random() * Math.max(1, Math.floor(pollMs / 2)));
              await sleep(Math.min(pollMs + jitter, Math.max(1, deadline - nowFn())));
            }

            const checkNow = nowFn();
            const y2 = parseLockRecord(store.getItem(yKey));
            if (y2 && y2.expiresAt > checkNow && y2.owner === token) {
              // Slow path win: every prior contender cleared b[j] and y === token.
              writeLease(yKey, checkNow);
              leaseExpiresAt = checkNow + leaseMs;
              acquired = true;
              break;
            }
          }
        } catch (err) {
          clearB();
          if (err instanceof Error && (err as { isAcquireTimeout?: boolean }).isAcquireTimeout) {
            throw err;
          }
          // Quota error: fail closed (never admit a contender alongside a potentially live holder in another tab).
          if (isQuotaError(err)) {
            throw makeAcquireTimeoutError(name);
          }
          // If storage is still readable and shows another live holder, fail closed rather than racing.
          try {
            const curY = parseLockRecord(store.getItem(yKey));
            if (curY && curY.expiresAt > nowFn() && curY.owner !== token) {
              throw makeAcquireTimeoutError(name);
            }
          } catch (readErr) {
            if (readErr instanceof Error && (readErr as { isAcquireTimeout?: boolean }).isAcquireTimeout) {
              throw readErr;
            }
          }
          // Storage completely unavailable (e.g. private browsing SecurityError): fall back to in-process lock.
          return await fn();
        }
        if (nowFn() >= deadline) {
          clearB();
          throw makeAcquireTimeoutError(name);
        }
        const jitter = Math.floor(Math.random() * Math.max(1, Math.floor(pollMs / 2)));
        await sleep(Math.min(pollMs + jitter, Math.max(1, deadline - nowFn())));
      }

      const hold: ActiveHold = {
        name,
        store,
        token,
        yKey,
        bKey,
        holdsB,
        leaseExpiresAt,
        fenced: false,
        abortController: typeof AbortController !== 'undefined' ? new AbortController() : null,
      };
      activeHolds.set(name, hold);

      const renewIntervalMs = Math.max(50, Math.floor(leaseMs / 2));
      const renewTimer = setInterval(() => {
        try {
          const tickNow = nowFn();
          // Never republish a lease after it has already expired (e.g. tab resumed from suspension).
          if (hold.fenced || tickNow >= hold.leaseExpiresAt) {
            fenceHold(hold);
            clearInterval(renewTimer);
            return;
          }
          if (hold.holdsB) {
            const curB = parseLockRecord(store.getItem(bKey));
            if (!curB || curB.owner !== token || curB.expiresAt <= tickNow) {
              fenceHold(hold);
              clearInterval(renewTimer);
              return;
            }
            writeLease(bKey, tickNow);
            const curY = parseLockRecord(store.getItem(yKey));
            if (!curY || curY.expiresAt <= tickNow || curY.owner === token || !isContenderAlive(store, bPrefix, curY.owner, tickNow)) {
              // Keep Y alive while this fast-path holder is healthy, even if a timed-out contender overwrote Y.
              writeLease(yKey, tickNow);
            } else {
              // Contender still holds b[other]; extend Y's TTL under its owner so Y cannot expire while we hold fn().
              store.setItem(yKey, JSON.stringify({ owner: curY.owner, expiresAt: tickNow + leaseMs }));
            }
          } else {
            const curY = parseLockRecord(store.getItem(yKey));
            if (!curY || curY.owner !== token || curY.expiresAt <= tickNow) {
              fenceHold(hold);
              clearInterval(renewTimer);
              return;
            }
            writeLease(yKey, tickNow);
          }
          hold.leaseExpiresAt = tickNow + leaseMs;
        } catch {
          /* leaseExpiresAt is not extended; hold fences automatically at expiry */
        }
      }, renewIntervalMs);

      try {
        const result = await fn();
        // If the lease expired while fn() was suspended, reject even if fn() never wrote to storage directly.
        if (!isHoldValid(hold)) {
          throw makeLockExpiredError(name);
        }
        return result;
      } finally {
        clearInterval(renewTimer);
        activeHolds.delete(name);
        if (acquired) {
          try {
            const exitNow = nowFn();
            if (!hold.fenced && exitNow < hold.leaseExpiresAt) {
              const curY = parseLockRecord(store.getItem(yKey));
              if (curY && curY.expiresAt > exitNow) {
                // Release y if we own it, OR if we held the fast-path lock within our active lease
                // and the tab that overwrote y has already cleared its b[j] (so it is waiting on our b[i]).
                if (
                  curY.owner === token
                  || (holdsB && !isContenderAlive(store, bPrefix, curY.owner, exitNow))
                ) {
                  store.removeItem(yKey);
                }
              }
            }
          } catch {
            /* ignore */
          }
          clearB();
        }
      }
    } finally {
      if (inProcessQueues.get(name) === slotDone) {
        inProcessQueues.delete(name);
      }
      releaseSlot();
    }
  };

  return { lock, storage, wrapFetch, isActiveLeaseValid };
}

export function createStorageAuthLock(opts: StorageAuthLockOptions = {}): LockFunc {
  return createFencedStorageAuth(opts).lock;
}

/**
 * Returns `undefined` when native Web Locks (`navigator.locks`) are available so supabase-js uses them directly.
 * Returns a lease-fenced localStorage lock + storage + fetch bundle on browsers without Web Locks (pre-2022 / legacy WebViews).
 */
export function resolveFallbackAuth(opts?: { hasWebLocks?: boolean }): FencedStorageAuth | undefined {
  const hasWebLocks = opts?.hasWebLocks ?? (typeof navigator !== 'undefined' && typeof navigator.locks?.request === 'function');
  if (hasWebLocks) return undefined;
  return createFencedStorageAuth();
}

/**
 * Returns `undefined` when native Web Locks (`navigator.locks`) are available so supabase-js uses them directly.
 * Returns a localStorage-backed cross-tab LockFunc on browsers without Web Locks (pre-2022 / legacy WebViews).
 */
export function resolveAuthLock(opts?: { hasWebLocks?: boolean }): LockFunc | undefined {
  return resolveFallbackAuth(opts)?.lock;
}
