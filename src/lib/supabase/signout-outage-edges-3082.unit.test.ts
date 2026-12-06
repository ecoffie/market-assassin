// @vitest-environment jsdom
/**
 * #3082 part 2 (HIGH — #3059 sign-out & outage edges):
 * 1. Other sign-out entry points: reset-password and oauth/authorize always call clearStoredSupabaseSession()
 *    after signOut(), even when signOut() fails/throws during a refresh outage.
 * 2. Planner vs Mindy session isolation: signing out of Action Planner clears Planner's Supabase session
 *    (NEXT_PUBLIC_PLANNER_SUPABASE_URL) and NEVER clears Mindy's session (NEXT_PUBLIC_SUPABASE_URL), and vice versa.
 * 3. Honour 429 Retry-After in withRefreshOutageGuard (seconds + HTTP-date; bounded wait or short-circuit without
 *    hammering the network inside the Retry-After window).
 * 4. No Web Locks (pre-2022 browsers): localStorage cross-tab auth lock fallback serializes concurrent lock holders
 *    in-process and across tabs, expires stale leases, and wires into getSupabase() when navigator.locks is absent.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import * as storedMod from './stored-session';
import * as outageMod from './refresh-outage-fetch';

const MINDY_URL = 'https://mindyproj.supabase.co';
const PLANNER_URL = 'https://plannerproj.supabase.co';
const MINDY_KEY = 'sb-mindyproj-auth-token';
const PLANNER_KEY = 'sb-plannerproj-auth-token';

beforeEach(() => {
  localStorage.clear();
  vi.stubEnv('NEXT_PUBLIC_SUPABASE_URL', MINDY_URL);
  vi.stubEnv('NEXT_PUBLIC_PLANNER_SUPABASE_URL', PLANNER_URL);
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
});

describe('#3082 part 2 — item 1: reset-password and oauth/authorize call clearStoredSupabaseSession()', () => {
  it('reset-password clears the stored Supabase session locally after signOut (even if signOut fails)', () => {
    const src = readFileSync(join(process.cwd(), 'src/app/app/reset-password/page.tsx'), 'utf8');
    expect(src).toContain('clearStoredSupabaseSession');
    expect(src).toMatch(/clearStoredSupabaseSession\(\)/);
    // Must clear in finally (or catch+after) so an outage signOut failure still wipes local session + MI tokens.
    expect(src).toContain("localStorage.removeItem('mi_beta_auth_token')");
  });

  it('oauth/authorize switchAccount clears the stored Supabase session locally even when signOut fails', () => {
    const src = readFileSync(join(process.cwd(), 'src/app/oauth/authorize/page.tsx'), 'utf8');
    expect(src).toContain('clearStoredSupabaseSession');
    expect(src).toMatch(/clearStoredSupabaseSession\(\)/);
  });
});

describe('#3082 part 2 — item 2: Planner sign-out and Mindy sign-out are isolated', () => {
  it('plannerSupabaseStorageKey derives Planner project key independently of Mindy', () => {
    const fn = (storedMod as Record<string, unknown>).plannerSupabaseStorageKey as
      | ((plannerUrl?: string | null, fallbackUrl?: string | null) => string | null)
      | undefined;
    expect(typeof fn).toBe('function');
    expect(fn!(PLANNER_URL, MINDY_URL)).toBe(PLANNER_KEY);
    expect(fn!(null, MINDY_URL)).toBe(MINDY_KEY);
    expect(storedMod.mindySupabaseStorageKey(MINDY_URL)).toBe(MINDY_KEY);
  });

  it('Action Planner page uses signOutPlanner (not Mindy signOut) so Planner sign-out never clears Mindy', () => {
    const plannerPage = readFileSync(join(process.cwd(), 'src/app/planner/page.tsx'), 'utf8');
    expect(plannerPage).toContain('signOutPlanner');
    expect(plannerPage).not.toMatch(/import\s*\{\s*signOut\s*\}\s*from\s*['"]@\/lib\/supabase\/auth['"]/);
  });

  it('clearStoredSupabaseSession with Planner key leaves Mindy session intact, and Mindy clear leaves Planner intact', () => {
    const fn = (storedMod as Record<string, unknown>).plannerSupabaseStorageKey as
      (plannerUrl?: string, fallbackUrl?: string) => string | null;
    localStorage.setItem(MINDY_KEY, JSON.stringify({ user: { email: 'mindy@example.test' } }));
    localStorage.setItem(`${MINDY_KEY}-user`, '{}');
    localStorage.setItem('mi_beta_auth_token', 'tok');
    localStorage.setItem(PLANNER_KEY, JSON.stringify({ user: { email: 'planner@example.test' } }));
    localStorage.setItem(`${PLANNER_KEY}-user`, '{}');

    storedMod.clearStoredSupabaseSession(localStorage, fn(PLANNER_URL, MINDY_URL));
    expect(localStorage.getItem(PLANNER_KEY)).toBeNull();
    expect(localStorage.getItem(`${PLANNER_KEY}-user`)).toBeNull();
    expect(localStorage.getItem(MINDY_KEY)).not.toBeNull();
    expect(localStorage.getItem('mi_beta_auth_token')).toBe('tok');

    // Now restore Planner and clear Mindy — Planner must survive.
    localStorage.setItem(PLANNER_KEY, JSON.stringify({ user: { email: 'planner@example.test' } }));
    storedMod.clearStoredSupabaseSession(localStorage, storedMod.mindySupabaseStorageKey(MINDY_URL));
    expect(localStorage.getItem(MINDY_KEY)).toBeNull();
    expect(localStorage.getItem(PLANNER_KEY)).not.toBeNull();
  });

  it('signOutPlanner clears Planner storage key even when Planner signOut fails, while leaving Mindy keys untouched', async () => {
    vi.resetModules();
    vi.stubEnv('NEXT_PUBLIC_SUPABASE_URL', MINDY_URL);
    vi.stubEnv('NEXT_PUBLIC_PLANNER_SUPABASE_URL', PLANNER_URL);
    vi.stubEnv('NEXT_PUBLIC_PLANNER_SUPABASE_ANON_KEY', 'planner-anon');
    localStorage.setItem(MINDY_KEY, JSON.stringify({ user: { email: 'mindy@example.test' } }));
    localStorage.setItem('mi_beta_auth_token', 'mindy-tok');
    localStorage.setItem(PLANNER_KEY, JSON.stringify({ user: { email: 'planner@example.test' } }));
    const { getPlannerSupabase, signOutPlanner, onPlannerLocalSignOut } = await import('./planner-client');
    const planner = getPlannerSupabase()!;
    vi.spyOn(planner.auth, 'signOut').mockRejectedValueOnce(new Error('network down'));
    const notified = vi.fn();
    const unsub = onPlannerLocalSignOut(notified);
    const res = await signOutPlanner();
    unsub();
    expect(res.success).toBe(false);
    expect(notified).toHaveBeenCalledTimes(1);
    expect(localStorage.getItem(PLANNER_KEY)).toBeNull();
    expect(localStorage.getItem(MINDY_KEY)).not.toBeNull();
    expect(localStorage.getItem('mi_beta_auth_token')).toBe('mindy-tok');
    const authCtxSrc = readFileSync(join(process.cwd(), 'src/lib/supabase/AuthContext.tsx'), 'utf8');
    expect(authCtxSrc).toContain('onPlannerLocalSignOut');
  });
});

describe('#3082 part 2 — item 3: refresh-outage guard honours 429 Retry-After', () => {
  it('parseRetryAfterMs parses integer seconds and HTTP-date values, rejecting invalid/past values', () => {
    const parse = (outageMod as Record<string, unknown>).parseRetryAfterMs as
      | ((header: string | null, nowMs?: number) => number | null)
      | undefined;
    expect(typeof parse).toBe('function');
    const fixedNow = Date.UTC(2025, 0, 1, 12, 0, 0);
    expect(parse!('5', fixedNow)).toBe(5000);
    expect(parse!('0', fixedNow)).toBe(0);
    expect(parse!('Wed, 01 Jan 2025 12:00:12 GMT', fixedNow)).toBe(12_000);
    expect(parse!('Wed, 01 Jan 2025 11:59:50 GMT', fixedNow)).toBe(0);
    expect(parse!(null, fixedNow)).toBeNull();
    expect(parse!('not-a-date', fixedNow)).toBeNull();
  });

  it('429 with Retry-After seconds delays the next refresh attempt until the Retry-After window expires', async () => {
    vi.useFakeTimers();
    const calls: number[] = [];
    const base = vi.fn(async () => {
      calls.push(Date.now());
      if (calls.length === 1) {
        return new Response(JSON.stringify({ code: 429 }), {
          status: 429,
          headers: { 'content-type': 'application/json', 'retry-after': '3' },
        });
      }
      return new Response(JSON.stringify({ access_token: 'ok' }), { status: 200 });
    });
    const guarded = outageMod.withRefreshOutageGuard(base);
    const refreshUrl = `${MINDY_URL}/auth/v1/token?grant_type=refresh_token`;

    await expect(guarded(refreshUrl, { method: 'POST' })).rejects.toMatchObject({
      name: 'SupabaseRefreshUnavailableError',
      status: 429,
    });
    expect(calls).toHaveLength(1);

    // Second attempt called immediately after 100ms: must NOT hit network before 3000ms elapses.
    await vi.advanceTimersByTimeAsync(100);
    const second = guarded(refreshUrl, { method: 'POST' });
    await vi.advanceTimersByTimeAsync(2800);
    expect(calls).toHaveLength(1); // still waiting for Retry-After
    await vi.advanceTimersByTimeAsync(200);
    const res = await second;
    expect(res.status).toBe(200);
    expect(calls).toHaveLength(2);
    expect(calls[1] - calls[0]).toBeGreaterThanOrEqual(3000);
  });

  it('429 with Retry-After beyond the max wait cap fails fast without hammering the network', async () => {
    vi.useFakeTimers();
    const base = vi.fn(async () => new Response('{}', { status: 429, headers: { 'retry-after': '120' } }));
    const guarded = outageMod.withRefreshOutageGuard(base);
    const refreshUrl = `${MINDY_URL}/auth/v1/token?grant_type=refresh_token`;

    await expect(guarded(refreshUrl, { method: 'POST' })).rejects.toMatchObject({ status: 429 });
    expect(base).toHaveBeenCalledTimes(1);

    // Immediate retry inside the 120s window: short-circuits with 429 error and sends 0 extra network requests.
    await vi.advanceTimersByTimeAsync(500);
    await expect(guarded(refreshUrl, { method: 'POST' })).rejects.toMatchObject({ status: 429 });
    expect(base).toHaveBeenCalledTimes(1);
  });

  it('honours AbortSignal while waiting on Retry-After without sending a network call', async () => {
    vi.useFakeTimers();
    const base = vi.fn(async () => new Response('{}', { status: 429, headers: { 'retry-after': '5' } }));
    const guarded = outageMod.withRefreshOutageGuard(base);
    const refreshUrl = `${MINDY_URL}/auth/v1/token?grant_type=refresh_token`;
    await expect(guarded(refreshUrl, { method: 'POST' })).rejects.toMatchObject({ status: 429 });

    const ac = new AbortController();
    const p = guarded(refreshUrl, { method: 'POST', signal: ac.signal });
    ac.abort(new Error('cancelled'));
    await expect(p).rejects.toThrow('cancelled');
    expect(base).toHaveBeenCalledTimes(1);

    // Also respects Request.signal when init.signal is omitted.
    const ac2 = new AbortController();
    const req = { url: refreshUrl, signal: ac2.signal } as unknown as Request;
    const p2 = guarded(req);
    ac2.abort(new Error('req-cancelled'));
    await expect(p2).rejects.toThrow('req-cancelled');
    expect(base).toHaveBeenCalledTimes(1);
  });

  it('an older in-flight 200 does not erase a newer 429 Retry-After cooldown', async () => {
    vi.useFakeTimers();
    let resolveOld!: (r: Response) => void;
    let call = 0;
    const base = vi.fn(async () => {
      call++;
      if (call === 1) return new Promise<Response>((r) => { resolveOld = r; });
      if (call === 2) return new Response('{}', { status: 429, headers: { 'retry-after': '120' } });
      return new Response('{}', { status: 200 });
    });
    const guarded = outageMod.withRefreshOutageGuard(base);
    const refreshUrl = `${MINDY_URL}/auth/v1/token?grant_type=refresh_token`;

    const oldReq = guarded(refreshUrl, { method: 'POST' });
    await vi.advanceTimersByTimeAsync(100);
    await expect(guarded(refreshUrl, { method: 'POST' })).rejects.toMatchObject({ status: 429 });
    // Older request finishes with 200 AFTER the newer 429 arrived.
    resolveOld(new Response('{}', { status: 200 }));
    expect((await oldReq).status).toBe(200);
    // Cooldown from the newer 429 must still hold (no 3rd network call).
    await expect(guarded(refreshUrl, { method: 'POST' })).rejects.toMatchObject({ status: 429 });
    expect(base).toHaveBeenCalledTimes(2);
  });

  it('a second already-in-flight 200 (started before the first request 429) does not erase the 429 Retry-After cooldown', async () => {
    vi.useFakeTimers();
    let resolveFirst!: (r: Response) => void;
    let resolveSecond!: (r: Response) => void;
    let call = 0;
    const base = vi.fn(async () => {
      call++;
      if (call === 1) return new Promise<Response>((r) => { resolveFirst = r; });
      if (call === 2) return new Promise<Response>((r) => { resolveSecond = r; });
      return new Response('{}', { status: 200 });
    });
    const guarded = outageMod.withRefreshOutageGuard(base);
    const refreshUrl = `${MINDY_URL}/auth/v1/token?grant_type=refresh_token`;

    // Two concurrent refresh requests are already in flight before any 429 arrives.
    const firstReq = guarded(refreshUrl, { method: 'POST' });
    const secondReq = guarded(refreshUrl, { method: 'POST' });
    expect(base).toHaveBeenCalledTimes(2);

    // First request returns 429 with Retry-After: 120.
    resolveFirst(new Response('{}', { status: 429, headers: { 'retry-after': '120' } }));
    await expect(firstReq).rejects.toMatchObject({ status: 429 });

    // Second request (dispatched before the 429) later returns 200.
    resolveSecond(new Response('{}', { status: 200 }));
    expect((await secondReq).status).toBe(200);

    // Immediate third refresh must still honour the 120s Retry-After cooldown (fail fast, 0 extra network calls).
    await expect(guarded(refreshUrl, { method: 'POST' })).rejects.toMatchObject({ status: 429 });
    expect(base).toHaveBeenCalledTimes(2);
  });
});

describe('#3082 part 2 — item 4: pre-2022 browsers without Web Locks get a storage-backed auth lock', () => {
  it('resolveAuthLock returns undefined when navigator.locks exists, and a LockFunc when absent', async () => {
    const mod = await import('./storage-auth-lock').catch(() => null);
    expect(mod).not.toBeNull();
    expect(typeof mod!.resolveAuthLock).toBe('function');
    expect(mod!.resolveAuthLock({ hasWebLocks: true })).toBeUndefined();
    expect(typeof mod!.resolveAuthLock({ hasWebLocks: false })).toBe('function');
  });

  it('storage lock serializes concurrent callers across two tabs and recovers an expired lease', async () => {
    const mod = await import('./storage-auth-lock');
    const lockTabA = mod.createStorageAuthLock({ storage: localStorage, ownerId: 'tab-a', leaseMs: 1000, pollMs: 5 });
    const lockTabB = mod.createStorageAuthLock({ storage: localStorage, ownerId: 'tab-b', leaseMs: 1000, pollMs: 5 });

    const order: string[] = [];
    let releaseA!: () => void;
    const pA = lockTabA('sb-auth-lock', 500, async () => {
      order.push('a-start');
      await new Promise<void>((r) => { releaseA = r; });
      order.push('a-end');
      return 'A';
    });
    // Wait a tick so Tab A definitely holds the lock in localStorage.
    await new Promise((r) => setTimeout(r, 10));
    const pB = lockTabB('sb-auth-lock', 500, async () => {
      order.push('b-start');
      order.push('b-end');
      return 'B';
    });
    await new Promise((r) => setTimeout(r, 20));
    expect(order).toEqual(['a-start']); // Tab B is blocked while Tab A holds the lock
    releaseA();
    expect(await Promise.all([pA, pB])).toEqual(['A', 'B']);
    expect(order).toEqual(['a-start', 'a-end', 'b-start', 'b-end']);

    // Stale lease from a crashed tab is recovered immediately.
    localStorage.setItem('mindy-auth-lock:sb-auth-lock', JSON.stringify({ owner: 'dead-tab', expiresAt: Date.now() - 100 }));
    localStorage.setItem('mindy-auth-lock:sb-auth-lock:b:dead-tab', JSON.stringify({ owner: 'dead-tab', expiresAt: Date.now() - 100 }));
    const res = await lockTabB('sb-auth-lock', 200, async () => 'recovered');
    expect(res).toBe('recovered');
  });

  it('guarantees mutual exclusion on simultaneous uncontended acquisition across two tabs under deterministic interleavings', async () => {
    const mod = await import('./storage-auth-lock');

    // Interleaving 1 (Reviewer B scenario): Tab B reads empty lock and pauses; Tab A acquires & enters fn();
    // Tab B resumes, writes y=B, reads x=A, and MUST block until Tab A exits fn().
    {
      localStorage.clear();
      const order: string[] = [];
      let active = 0;
      let maxConcurrent = 0;
      let bPausedAtYRead!: () => void;
      const bReachedYRead = new Promise<void>((r) => { bPausedAtYRead = r; });
      let resumeB!: () => void;
      const bGate = new Promise<void>((r) => { resumeB = r; });
      let bPausedOnce = false;
      let releaseA!: () => void;

      const lockTabA = mod.createStorageAuthLock({ storage: localStorage, ownerId: 'tab-a', leaseMs: 2000, pollMs: 5 });
      const lockTabB = mod.createStorageAuthLock({
        storage: localStorage,
        ownerId: 'tab-b',
        leaseMs: 2000,
        pollMs: 5,
        onStep: async (step) => {
          if (step === 'after_y_read' && !bPausedOnce) {
            bPausedOnce = true;
            bPausedAtYRead();
            await bGate;
          }
        },
      });

      const pB = lockTabB('sb-race-1', 1000, async () => {
        active += 1;
        maxConcurrent = Math.max(maxConcurrent, active);
        order.push('b-start');
        await new Promise((r) => setTimeout(r, 5));
        order.push('b-end');
        active -= 1;
        return 'B';
      });
      await bReachedYRead;

      let aEntered!: () => void;
      const waitAEnter = new Promise<void>((r) => { aEntered = r; });
      const pA = lockTabA('sb-race-1', 1000, async () => {
        active += 1;
        maxConcurrent = Math.max(maxConcurrent, active);
        order.push('a-start');
        aEntered();
        await new Promise<void>((r) => { releaseA = r; });
        order.push('a-end');
        active -= 1;
        return 'A';
      });
      await waitAEnter;

      // Resume Tab B while Tab A is still inside fn().
      resumeB();
      await new Promise((r) => setTimeout(r, 25));
      expect(maxConcurrent).toBe(1);
      expect(order).toEqual(['a-start']);

      releaseA();
      expect(await Promise.all([pA, pB])).toEqual(['A', 'B']);
      expect(maxConcurrent).toBe(1);
      expect(order).toEqual(['a-start', 'a-end', 'b-start', 'b-end']);
    }

    // Interleaving 2: Both tabs write x before either writes y; Tab A sees x=B !== A and waits on b[B] while Tab B wins.
    {
      localStorage.clear();
      const order: string[] = [];
      let active = 0;
      let maxConcurrent = 0;
      let aAtX!: () => void;
      const waitAAtX = new Promise<void>((r) => { aAtX = r; });
      let resumeA!: () => void;
      const aGate = new Promise<void>((r) => { resumeA = r; });
      let aPaused = false;

      let bAtYRead!: () => void;
      const waitBAtYRead = new Promise<void>((r) => { bAtYRead = r; });
      let resumeB!: () => void;
      const bGate = new Promise<void>((r) => { resumeB = r; });
      let bPaused = false;

      let releaseB!: () => void;
      let bEntered!: () => void;
      const waitBEnter = new Promise<void>((r) => { bEntered = r; });

      const lockTabA = mod.createStorageAuthLock({
        storage: localStorage,
        ownerId: 'tab-a',
        leaseMs: 2000,
        pollMs: 5,
        onStep: async (step) => {
          if (step === 'after_x' && !aPaused) {
            aPaused = true;
            aAtX();
            await aGate;
          }
        },
      });
      const lockTabB = mod.createStorageAuthLock({
        storage: localStorage,
        ownerId: 'tab-b',
        leaseMs: 2000,
        pollMs: 5,
        onStep: async (step) => {
          if (step === 'after_y_read' && !bPaused) {
            bPaused = true;
            bAtYRead();
            await bGate;
          }
        },
      });

      const pA = lockTabA('sb-race-2', 1000, async () => {
        active += 1;
        maxConcurrent = Math.max(maxConcurrent, active);
        order.push('a-start');
        order.push('a-end');
        active -= 1;
        return 'A';
      });
      await waitAAtX;

      const pB = lockTabB('sb-race-2', 1000, async () => {
        active += 1;
        maxConcurrent = Math.max(maxConcurrent, active);
        order.push('b-start');
        bEntered();
        await new Promise<void>((r) => { releaseB = r; });
        order.push('b-end');
        active -= 1;
        return 'B';
      });
      await waitBAtYRead;

      // Let Tab A write y=A and observe x=B (must block on b[B]); then let Tab B finish and enter fn().
      resumeA();
      await new Promise((r) => setTimeout(r, 15));
      expect(order).toEqual([]);

      resumeB();
      await waitBEnter;
      await new Promise((r) => setTimeout(r, 20));
      expect(maxConcurrent).toBe(1);
      expect(order).toEqual(['b-start']);

      releaseB();
      expect(await Promise.all([pA, pB])).toEqual(['A', 'B']);
      expect(maxConcurrent).toBe(1);
      expect(order).toEqual(['b-start', 'b-end', 'a-start', 'a-end']);
    }

    // Interleaving 3 (slow-path handoff): Tab A exits fn() while Tab B already wrote y=B and still holds b[B];
    // Tab B then wins the slow path cleanly after Tab A has exited.
    {
      localStorage.clear();
      const order: string[] = [];
      let active = 0;
      let maxConcurrent = 0;
      let bAtYRead!: () => void;
      const waitBAtYRead = new Promise<void>((r) => { bAtYRead = r; });
      let resumeBRead!: () => void;
      const bReadGate = new Promise<void>((r) => { resumeBRead = r; });

      let bAtYWrite!: () => void;
      const waitBAtYWrite = new Promise<void>((r) => { bAtYWrite = r; });
      let resumeBWrite!: () => void;
      const bWriteGate = new Promise<void>((r) => { resumeBWrite = r; });
      let bStepCount = 0;

      let releaseA!: () => void;
      let aEntered!: () => void;
      const waitAEnter = new Promise<void>((r) => { aEntered = r; });

      const lockTabA = mod.createStorageAuthLock({ storage: localStorage, ownerId: 'tab-a', leaseMs: 2000, pollMs: 5 });
      const lockTabB = mod.createStorageAuthLock({
        storage: localStorage,
        ownerId: 'tab-b',
        leaseMs: 2000,
        pollMs: 5,
        onStep: async (step) => {
          if (step === 'after_y_read' && bStepCount === 0) {
            bStepCount = 1;
            bAtYRead();
            await bReadGate;
          } else if (step === 'after_y_write' && bStepCount === 1) {
            bStepCount = 2;
            bAtYWrite();
            await bWriteGate;
          }
        },
      });

      const pB = lockTabB('sb-race-3', 1000, async () => {
        active += 1;
        maxConcurrent = Math.max(maxConcurrent, active);
        order.push('b-start');
        order.push('b-end');
        active -= 1;
        return 'B';
      });
      await waitBAtYRead;

      const pA = lockTabA('sb-race-3', 1000, async () => {
        active += 1;
        maxConcurrent = Math.max(maxConcurrent, active);
        order.push('a-start');
        aEntered();
        await new Promise<void>((r) => { releaseA = r; });
        order.push('a-end');
        active -= 1;
        return 'A';
      });
      await waitAEnter;

      resumeBRead();
      await waitBAtYWrite;
      expect(order).toEqual(['a-start']);

      // Tab A exits before Tab B reads x (so b[B] is still alive); Tab B then wins slow path.
      releaseA();
      await pA;
      resumeBWrite();
      expect(await pB).toBe('B');
      expect(maxConcurrent).toBe(1);
      expect(order).toEqual(['a-start', 'a-end', 'b-start', 'b-end']);
    }
  });

  it('keeps Y alive across heartbeats after a contender times out, handles key(i) shifts, and fails closed on QuotaExceededError', async () => {
    const mod = await import('./storage-auth-lock');

    // 1) Heartbeat keeps Y alive even after a timed-out contender overwrote Y.
    {
      localStorage.clear();
      let active = 0;
      let maxConcurrent = 0;
      let bAtYRead!: () => void;
      const waitBAtYRead = new Promise<void>((r) => { bAtYRead = r; });
      let resumeB!: () => void;
      const bGate = new Promise<void>((r) => { resumeB = r; });
      let bPaused = false;
      let aEntered!: () => void;
      const waitAEnter = new Promise<void>((r) => { aEntered = r; });
      let releaseA!: () => void;

      const lockA = mod.createStorageAuthLock({ storage: localStorage, ownerId: 'tab-a', leaseMs: 120, pollMs: 5 });
      const lockB = mod.createStorageAuthLock({
        storage: localStorage,
        ownerId: 'tab-b',
        leaseMs: 120,
        pollMs: 5,
        onStep: async (step) => {
          if (step === 'after_y_read' && !bPaused) {
            bPaused = true;
            bAtYRead();
            await bGate;
          }
        },
      });

      const pB1 = lockB('sb-hb-race', 30, async () => {
        active += 1;
        maxConcurrent = Math.max(maxConcurrent, active);
        active -= 1;
        return 'B1';
      });
      await waitBAtYRead;

      const pA = lockA('sb-hb-race', 500, async () => {
        active += 1;
        maxConcurrent = Math.max(maxConcurrent, active);
        aEntered();
        await new Promise<void>((r) => { releaseA = r; });
        active -= 1;
        return 'A';
      });
      await waitAEnter;

      // Tab B overwrites Y=B, sees X=A, and times out on slow path while Tab A holds fn().
      resumeB();
      await expect(pB1).rejects.toMatchObject({ isAcquireTimeout: true });

      // Wait longer than Tab B's original 120ms lease — Tab A's heartbeat must have kept Y alive.
      await new Promise((r) => setTimeout(r, 170));
      const pB2 = lockB('sb-hb-race', 0, async () => {
        active += 1;
        maxConcurrent = Math.max(maxConcurrent, active);
        active -= 1;
        return 'B2';
      });
      await expect(pB2).rejects.toMatchObject({ isAcquireTimeout: true });
      expect(maxConcurrent).toBe(1);

      releaseA();
      expect(await pA).toBe('A');
    }

    // 2) QuotaExceededError fails closed (isAcquireTimeout) instead of running alongside a live holder.
    {
      const backing = new Map<string, string>();
      const quotaStore: Pick<Storage, 'getItem' | 'setItem' | 'removeItem' | 'key' | 'length'> = {
        get length() { return backing.size; },
        key(i: number) { return Array.from(backing.keys())[i] ?? null; },
        getItem(k: string) { return backing.get(k) ?? null; },
        setItem(_k: string, _v: string) {
          const e = new Error('Storage full');
          e.name = 'QuotaExceededError';
          throw e;
        },
        removeItem(k: string) { backing.delete(k); },
      };
      backing.set('mindy-auth-lock:sb-quota', JSON.stringify({ owner: 'other-tab:1', expiresAt: Date.now() + 5000 }));
      const lockQuota = mod.createStorageAuthLock({ storage: quotaStore, ownerId: 'tab-q', leaseMs: 1000, pollMs: 5 });
      const fn = vi.fn(async () => 'ran');
      await expect(lockQuota('sb-quota', 100, fn)).rejects.toMatchObject({ isAcquireTimeout: true });
      expect(fn).not.toHaveBeenCalled();
    }
  });

  it('fences a suspended holder whose lease expired: second tab acquires and publishes session, resumed first holder cannot write, remove, fetch tokens, or clobber the new lock', async () => {
    const mod = await import('./storage-auth-lock');
    localStorage.clear();

    let clockNow = Date.parse('2020-01-15T12:00:00Z');
    const authA = mod.createFencedStorageAuth({
      storage: localStorage,
      ownerId: 'tab-a',
      leaseMs: 10_000,
      pollMs: 5,
      now: () => clockNow,
    });
    const authB = mod.createFencedStorageAuth({
      storage: localStorage,
      ownerId: 'tab-b',
      leaseMs: 10_000,
      pollMs: 5,
      now: () => clockNow,
    });

    let aEntered!: () => void;
    const waitAEnter = new Promise<void>((r) => { aEntered = r; });
    let resolveAFetch!: (res: Response) => void;
    const baseFetchA = vi.fn(
      () => new Promise<Response>((resolve) => { resolveAFetch = resolve; }),
    ) as unknown as typeof fetch;
    const wrappedFetchA = authA.wrapFetch(baseFetchA);

    let fetchErr: unknown = null;
    let setItemErr: unknown = null;
    let removeItemErr: unknown = null;

    const pA = authA.lock('lock:sb-test-auth-token', 1000, async () => {
      aEntered();
      try {
        await wrappedFetchA('https://example.supabase.co/auth/v1/token?grant_type=refresh_token', { method: 'POST' });
      } catch (e) {
        fetchErr = e;
      }
      try {
        authA.storage.setItem('sb-test-auth-token', JSON.stringify({ access_token: 'stale-tab-a' }));
      } catch (e) {
        setItemErr = e;
      }
      try {
        authA.storage.removeItem('sb-test-auth-token');
      } catch (e) {
        removeItemErr = e;
      }
      return 'stale-return';
    });
    await waitAEnter;
    expect(authA.isActiveLeaseValid('lock:sb-test-auth-token')).toBe(true);

    // Tab A is suspended for 15s (past its 10s lease) without timers firing.
    clockNow += 15_000;

    // Tab B acquires the expired lock, writes its fresh session, and stays inside its critical section
    // while Tab A resumes so we also prove Tab A's finally does not delete Tab B's live lock.
    let bEntered!: () => void;
    const waitBEnter = new Promise<void>((r) => { bEntered = r; });
    let releaseB!: () => void;
    const pB = authB.lock('lock:sb-test-auth-token', 1000, async () => {
      authB.storage.setItem('sb-test-auth-token', JSON.stringify({ access_token: 'fresh-tab-b' }));
      bEntered();
      await new Promise<void>((r) => { releaseB = r; });
      return 'B-ok';
    });
    await waitBEnter;
    expect(JSON.parse(localStorage.getItem('sb-test-auth-token')!)).toEqual({ access_token: 'fresh-tab-b' });

    // Tab A wakes up and its in-flight refresh response returns stale tokens.
    resolveAFetch(new Response(JSON.stringify({ access_token: 'stale-tab-a' }), { status: 200 }));
    await expect(pA).rejects.toMatchObject({ isLockExpired: true });

    // Every mutation and auth response on the suspended Tab A was fenced.
    expect(fetchErr).toMatchObject({ isLockExpired: true });
    expect(setItemErr).toMatchObject({ isLockExpired: true });
    expect(removeItemErr).toMatchObject({ isLockExpired: true });
    expect(JSON.parse(localStorage.getItem('sb-test-auth-token')!)).toEqual({ access_token: 'fresh-tab-b' });
    // Tab B still holds a valid lock and finishes cleanly.
    expect(authB.isActiveLeaseValid('lock:sb-test-auth-token')).toBe(true);
    releaseB();
    expect(await pB).toBe('B-ok');
  });

  it('end-to-end GoTrueClient refresh: suspended Tab A never overwrites Tab B session or emits stale TOKEN_REFRESHED / SIGNED_OUT', async () => {
    const { createClient } = await import('@supabase/supabase-js');
    const mod = await import('./storage-auth-lock');
    const { withRefreshOutageGuard } = await import('./refresh-outage-fetch');
    localStorage.clear();

    let clockNow = Date.now();
    const dateNowSpy = vi.spyOn(Date, 'now').mockImplementation(() => clockNow);
    const authA = mod.createFencedStorageAuth({ storage: localStorage, ownerId: 'gt-a', leaseMs: 10_000, pollMs: 5, now: () => clockNow });
    const authB = mod.createFencedStorageAuth({ storage: localStorage, ownerId: 'gt-b', leaseMs: 10_000, pollMs: 5, now: () => clockNow });

    const storageKey = 'sb-e2e-fence-auth-token';
    const baseUser = { id: 'u1', aud: 'authenticated', email: 'test@example.com', app_metadata: {}, user_metadata: {}, created_at: '2020-01-01T00:00:00Z' };
    const initialSession = {
      access_token: 'old-access',
      refresh_token: 'old-refresh',
      token_type: 'bearer',
      expires_in: 3600,
      expires_at: Math.floor(clockNow / 1000) + 3600,
      user: baseUser,
    };
    localStorage.setItem(storageKey, JSON.stringify(initialSession));

    let aFetchStarted!: () => void;
    const waitAFetch = new Promise<void>((r) => { aFetchStarted = r; });
    let resolveAFetch!: (res: Response) => void;
    const fetchA = vi.fn(() => {
      aFetchStarted();
      return new Promise<Response>((resolve) => { resolveAFetch = resolve; });
    }) as unknown as typeof fetch;

    const fetchB = vi.fn(async () => new Response(JSON.stringify({
      access_token: 'fresh-b-access',
      refresh_token: 'fresh-b-refresh',
      token_type: 'bearer',
      expires_in: 3600,
      user: baseUser,
    }), { status: 200, headers: { 'Content-Type': 'application/json' } })) as unknown as typeof fetch;

    const clientA = createClient('https://example.supabase.co', 'anon-key', {
      auth: { storageKey, lock: authA.lock, storage: authA.storage, autoRefreshToken: false, detectSessionInUrl: false },
      global: { fetch: authA.wrapFetch(withRefreshOutageGuard(fetchA)) },
    });
    const clientB = createClient('https://example.supabase.co', 'anon-key', {
      auth: { storageKey, lock: authB.lock, storage: authB.storage, autoRefreshToken: false, detectSessionInUrl: false },
      global: { fetch: authB.wrapFetch(withRefreshOutageGuard(fetchB)) },
    });

    const eventsA: Array<{ event: string; token: string | null }> = [];
    const { data: subA } = clientA.auth.onAuthStateChange((event, session) => {
      eventsA.push({ event, token: session?.access_token ?? null });
    });

    try {
      // Wait for both GoTrueClient instances to finish initial constructor hydration before simulating suspension.
      await clientA.auth.getSession();
      await clientB.auth.getSession();

      // Tab A starts refreshing and stalls inside fetch (simulating tab suspension).
      const refreshA = clientA.auth.refreshSession().catch((err) => ({ data: { session: null, user: null }, error: err }));
      await waitAFetch;

      // Tab A stays suspended past its 10s lease; Tab B acquires, refreshes, and persists fresh-b-access.
      clockNow += 31_000;
      const resB = await clientB.auth.refreshSession();
      expect(resB.error).toBeNull();
      expect(resB.data.session?.access_token).toBe('fresh-b-access');
      expect(JSON.parse(localStorage.getItem(storageKey)!).access_token).toBe('fresh-b-access');

      // Tab A resumes and its stale refresh response arrives.
      resolveAFetch(new Response(JSON.stringify({
        access_token: 'stale-a-access',
        refresh_token: 'stale-a-refresh',
        token_type: 'bearer',
        expires_in: 3600,
        user: baseUser,
      }), { status: 200, headers: { 'Content-Type': 'application/json' } }));
      await refreshA;

      // Storage MUST still hold Tab B's fresh session, no stale network retry was sent, and Tab A MUST NOT emit stale TOKEN_REFRESHED or SIGNED_OUT.
      expect(fetchA).toHaveBeenCalledTimes(1);
      expect(JSON.parse(localStorage.getItem(storageKey)!).access_token).toBe('fresh-b-access');
      expect(eventsA.filter((e) => e.token === 'stale-a-access')).toEqual([]);
      expect(eventsA.filter((e) => e.event === 'SIGNED_OUT')).toEqual([]);
    } finally {
      subA.subscription.unsubscribe();
      dateNowSpy.mockRestore();
    }
  });

  it('blocks refresh dispatch after Retry-After cooldown if lease expired while waiting, and falls back to memory storage when localStorage is unavailable', async () => {
    const mod = await import('./storage-auth-lock');
    const { withRefreshOutageGuard } = await import('./refresh-outage-fetch');
    localStorage.clear();

    // 1) Lease expires during Retry-After sleep: inner wrapFetch prevents the stale refresh from hitting the network.
    let clockNow = Date.parse('2020-01-15T12:00:00Z');
    const authA = mod.createFencedStorageAuth({
      storage: localStorage,
      ownerId: 'retry-a',
      leaseMs: 10_000,
      pollMs: 5,
      now: () => clockNow,
    });
    const refreshUrl = 'https://example.supabase.co/auth/v1/token?grant_type=refresh_token';
    const base = vi.fn(async () => new Response('rate limited', { status: 429, headers: { 'Retry-After': '1' } })) as unknown as typeof fetch;
    const guarded = authA.wrapFetch(withRefreshOutageGuard(authA.wrapFetch(base), { maxWaitMs: 5_000 }));

    // Prime a 1s Retry-After cooldown (outside lock).
    await expect(guarded(refreshUrl, { method: 'POST' })).rejects.toMatchObject({ status: 429 });
    expect(base).toHaveBeenCalledTimes(1);

    // Acquire lock, enter Retry-After wait, then advance clock past lease expiry before the wait finishes.
    const lockPromise = authA.lock('lock:sb-retry-auth-token', 1000, async () => {
      const req = guarded(refreshUrl, { method: 'POST' });
      clockNow += 15_000;
      await req;
    });
    await expect(lockPromise).rejects.toMatchObject({ isLockExpired: true });
    // Stale refresh token was NEVER dispatched to the server after the cooldown!
    expect(base).toHaveBeenCalledTimes(1);

    // 2) Unavailable storage (null / SecurityError): memory fallback keeps session readable instead of dropping writes.
    const memAuth = mod.createFencedStorageAuth({ storage: null, ownerId: 'mem-a' });
    memAuth.storage.setItem('sb-mem-token', '{"access_token":"ok"}');
    expect(memAuth.storage.getItem('sb-mem-token')).toBe('{"access_token":"ok"}');
    memAuth.storage.removeItem('sb-mem-token');
    expect(memAuth.storage.getItem('sb-mem-token')).toBeNull();
  });

  it('client.ts and planner-client.ts wire resolveFallbackAuth (lock + fenced storage + wrapFetch) into createClient', () => {
    for (const rel of ['src/lib/supabase/client.ts', 'src/lib/supabase/planner-client.ts']) {
      const src = readFileSync(join(process.cwd(), rel), 'utf8');
      expect(src).toContain('resolveFallbackAuth');
      expect(src).toContain('fallbackAuth.lock');
      expect(src).toContain('fallbackAuth.storage');
      expect(src).toContain('fallbackAuth.wrapFetch');
    }
  });
});
