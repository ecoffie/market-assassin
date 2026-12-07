/**
 * Account-bound native push registration lifecycle (Reviewer B on #1916).
 *
 * Binds Capacitor push token registration to the active authenticated account:
 *  - On sign-in: registers the device token with POST /api/app/push-token for that email,
 *    storing the server-minted single-purpose `revokeToken` alongside `{ email, token }`.
 *  - On sign-out or permission opt-out: records a durable pending revocation in
 *    `mindy_push_pending_revocations` BEFORE clearing `mindy_push_registered`, then sends
 *    DELETE /api/app/push-token. The pending revocation is removed ONLY after the server
 *    confirms 2xx — so offline/failed DELETEs survive local credential clearing and full
 *    app restarts and automatically retry using the device-scoped `revokeToken`.
 *  - On account switch (A -> B): waits for any in-flight registration POSTs, enqueues and
 *    attempts DELETE for A, flushes pending revocations, then registers B.
 *  - `mindy_push_registered` is always cleared on sign-out/opt-out/switch so re-registration
 *    for the same or a new account is never suppressed.
 */

export const PUSH_REGISTERED_KEY = 'mindy_push_registered';
export const PUSH_PENDING_REVOCATIONS_KEY = 'mindy_push_pending_revocations';
export const MINDY_AUTH_CHANGED_EVENT = 'mindy:auth-changed';

export function notifyNativeAuthChanged(): void {
  if (typeof window === 'undefined') return;
  try {
    window.dispatchEvent(new Event(MINDY_AUTH_CHANGED_EVENT));
  } catch { /* ignore */ }
}

export interface StoredPushBinding {
  email: string;
  token: string;
  revokeToken?: string;
}

export interface PushStorageLike {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
}

export interface PushPluginLike {
  checkPermissions(): Promise<{ receive: string }>;
  requestPermissions(): Promise<{ receive: string }>;
  register(): Promise<void>;
}

export interface NativePushLifecycleDeps {
  platform: 'ios' | 'android';
  storage: PushStorageLike | null;
  fetchFn: typeof fetch;
  getHeaders: (email: string) => HeadersInit;
  plugin: PushPluginLike;
}

function normEmail(email: string | null | undefined): string | null {
  if (!email) return null;
  const e = email.toLowerCase().trim();
  return e || null;
}

function bindingKey(email: string, token: string): string {
  return `${email.toLowerCase().trim()}\0${token.trim()}`;
}

export function readStoredPushBinding(storage: PushStorageLike | null): StoredPushBinding | null {
  if (!storage) return null;
  try {
    const raw = storage.getItem(PUSH_REGISTERED_KEY);
    if (!raw) return null;
    if (raw.startsWith('{')) {
      const parsed = JSON.parse(raw) as { email?: unknown; token?: unknown; revokeToken?: unknown };
      const email = typeof parsed.email === 'string' ? normEmail(parsed.email) : null;
      const token = typeof parsed.token === 'string' && parsed.token.trim() ? parsed.token.trim() : null;
      const revokeToken = typeof parsed.revokeToken === 'string' && parsed.revokeToken.trim() ? parsed.revokeToken.trim() : undefined;
      return email && token ? { email, token, ...(revokeToken ? { revokeToken } : {}) } : null;
    }
    // Backward compatibility with legacy "email|token" format.
    const idx = raw.indexOf('|');
    if (idx <= 0 || idx >= raw.length - 1) return null;
    const email = normEmail(raw.slice(0, idx));
    const token = raw.slice(idx + 1).trim();
    return email && token ? { email, token } : null;
  } catch {
    return null;
  }
}

export function writeStoredPushBinding(storage: PushStorageLike | null, binding: StoredPushBinding): void {
  if (!storage) return;
  try {
    const payload: StoredPushBinding = {
      email: binding.email,
      token: binding.token,
      ...(binding.revokeToken ? { revokeToken: binding.revokeToken } : {}),
    };
    storage.setItem(PUSH_REGISTERED_KEY, JSON.stringify(payload));
  } catch { /* storage blocked */ }
}

export function clearStoredPushBinding(storage: PushStorageLike | null): void {
  if (!storage) return;
  try {
    storage.removeItem(PUSH_REGISTERED_KEY);
  } catch { /* storage blocked */ }
}

export function readPendingPushRevocations(storage: PushStorageLike | null): StoredPushBinding[] {
  if (!storage) return [];
  try {
    const raw = storage.getItem(PUSH_PENDING_REVOCATIONS_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    const out: StoredPushBinding[] = [];
    const seen = new Set<string>();
    for (const item of parsed) {
      if (!item || typeof item !== 'object') continue;
      const rec = item as { email?: unknown; token?: unknown; revokeToken?: unknown };
      const email = typeof rec.email === 'string' ? normEmail(rec.email) : null;
      const token = typeof rec.token === 'string' && rec.token.trim() ? rec.token.trim() : null;
      const revokeToken = typeof rec.revokeToken === 'string' && rec.revokeToken.trim() ? rec.revokeToken.trim() : undefined;
      if (!email || !token) continue;
      const k = bindingKey(email, token);
      if (seen.has(k)) continue;
      seen.add(k);
      out.push({ email, token, ...(revokeToken ? { revokeToken } : {}) });
    }
    return out;
  } catch {
    return [];
  }
}

function writePendingPushRevocations(storage: PushStorageLike | null, list: StoredPushBinding[]): void {
  if (!storage) return;
  try {
    if (list.length === 0) storage.removeItem(PUSH_PENDING_REVOCATIONS_KEY);
    else storage.setItem(PUSH_PENDING_REVOCATIONS_KEY, JSON.stringify(list));
  } catch { /* storage blocked */ }
}

export function enqueuePendingPushRevocation(storage: PushStorageLike | null, binding: StoredPushBinding): void {
  if (!storage) return;
  const email = normEmail(binding.email);
  const token = binding.token.trim();
  if (!email || !token) return;
  const current = readPendingPushRevocations(storage);
  const k = bindingKey(email, token);
  const idx = current.findIndex((b) => bindingKey(b.email, b.token) === k);
  const next: StoredPushBinding = {
    email,
    token,
    ...(binding.revokeToken ? { revokeToken: binding.revokeToken } : idx >= 0 && current[idx].revokeToken ? { revokeToken: current[idx].revokeToken } : {}),
  };
  if (idx >= 0) current[idx] = next;
  else current.push(next);
  writePendingPushRevocations(storage, current);
}

export function removePendingPushRevocation(storage: PushStorageLike | null, email: string, token: string): void {
  if (!storage) return;
  const k = bindingKey(email, token);
  const current = readPendingPushRevocations(storage);
  const filtered = current.filter((b) => bindingKey(b.email, b.token) !== k);
  if (filtered.length !== current.length) {
    writePendingPushRevocations(storage, filtered);
  }
}

async function sendDeleteRequest(opts: {
  fetchFn: typeof fetch;
  binding: StoredPushBinding;
  headers: HeadersInit;
}): Promise<boolean> {
  try {
    const res = await opts.fetchFn('/api/app/push-token', {
      method: 'DELETE',
      keepalive: true,
      headers: opts.headers,
      body: JSON.stringify({
        email: opts.binding.email,
        token: opts.binding.token,
        ...(opts.binding.revokeToken ? { revokeToken: opts.binding.revokeToken } : {}),
      }),
    });
    return !!res?.ok;
  } catch {
    return false;
  }
}

/**
 * Retry every durably queued push revocation. Entries carrying a server-minted `revokeToken`
 * succeed even when signed out (zero session credentials required after credential wipe or restart).
 * Entries are removed from storage ONLY after the server confirms 2xx.
 */
export async function flushPendingNativePushRevocations(opts: {
  storage: PushStorageLike | null;
  fetchFn?: typeof fetch;
  getHeaders?: (email: string) => HeadersInit;
  capturedHeadersByEmail?: Map<string, HeadersInit>;
  activeEmail?: string | null;
}): Promise<{ confirmed: number; remaining: number }> {
  const pending = readPendingPushRevocations(opts.storage);
  if (pending.length === 0) return { confirmed: 0, remaining: 0 };
  const fetchFn = opts.fetchFn ?? fetch;
  const active = normEmail(opts.activeEmail);
  let confirmed = 0;

  for (const entry of pending) {
    const captured = opts.capturedHeadersByEmail?.get(entry.email);
    let headers: HeadersInit;
    if (captured) {
      headers = captured;
    } else if (entry.revokeToken) {
      // Device-scoped HMAC revocation proof needs no session headers (safe across sign-out,
      // credential wipe, account switch, and full app restart).
      headers = { 'Content-Type': 'application/json' };
    } else if (opts.getHeaders && (!active || active === entry.email)) {
      headers = opts.getHeaders(entry.email);
    } else {
      continue;
    }

    const ok = await sendDeleteRequest({ fetchFn, binding: entry, headers });
    if (ok) {
      removePendingPushRevocation(opts.storage, entry.email, entry.token);
      confirmed++;
    }
  }

  return { confirmed, remaining: readPendingPushRevocations(opts.storage).length };
}

/**
 * Durable sign-out helper called before local auth tokens are cleared (src/lib/supabase/auth.ts,
 * src/app/app/page.tsx). Enqueues the binding into `mindy_push_pending_revocations` BEFORE clearing
 * `mindy_push_registered`, then sends DELETE /api/app/push-token. If offline or the server returns
 * an error, the pending revocation (with `revokeToken`) remains persisted for retry after restart.
 */
export async function unregisterStoredNativePush(opts: {
  storage: PushStorageLike | null;
  fetchFn?: typeof fetch;
  getHeaders: (email: string) => HeadersInit;
  activeEmail?: string | null;
}): Promise<boolean> {
  const binding = readStoredPushBinding(opts.storage);
  const active = normEmail(opts.activeEmail);
  if (binding) {
    // Write-ahead durable revocation so a failed/offline DELETE survives local credential clearing and restart.
    enqueuePendingPushRevocation(opts.storage, binding);
    // Always clear the active-registration marker so future sign-ins are never suppressed.
    clearStoredPushBinding(opts.storage);
  }
  const captured = new Map<string, HeadersInit>();
  if (binding && (!active || active === binding.email)) {
    captured.set(binding.email, opts.getHeaders(binding.email));
  }
  const { confirmed, remaining } = await flushPendingNativePushRevocations({
    storage: opts.storage,
    fetchFn: opts.fetchFn,
    getHeaders: opts.getHeaders,
    capturedHeadersByEmail: captured,
    activeEmail: opts.activeEmail,
  });
  return confirmed > 0 && remaining === 0;
}

export class NativePushLifecycle {
  private activeEmail: string | null = null;
  private activeHeaders: HeadersInit | null = null;
  private deviceToken: string | null = null;
  private registered: StoredPushBinding | null = null;
  private syncSeq = 0;
  private inFlightRegisters = new Set<Promise<void>>();
  private inFlightFlushes = new Set<Promise<unknown>>();
  private serverRevokeTokens = new Map<string, string>();

  constructor(private readonly deps: NativePushLifecycleDeps) {
    const stored = readStoredPushBinding(deps.storage);
    if (stored) {
      this.registered = stored;
      this.deviceToken = stored.token;
      if (stored.revokeToken) {
        this.serverRevokeTokens.set(bindingKey(stored.email, stored.token), stored.revokeToken);
      }
    }
  }

  /** Retry any pending revocations that previously failed (e.g. offline sign-out or restart). */
  async flushPendingRevocations(): Promise<{ confirmed: number; remaining: number }> {
    const captured = new Map<string, HeadersInit>();
    if (this.activeEmail && this.activeHeaders) {
      captured.set(this.activeEmail, this.activeHeaders);
    }
    const run = flushPendingNativePushRevocations({
      storage: this.deps.storage,
      fetchFn: this.deps.fetchFn,
      getHeaders: this.deps.getHeaders,
      capturedHeadersByEmail: captured,
      activeEmail: this.activeEmail,
    });
    this.inFlightFlushes.add(run);
    try {
      return await run;
    } finally {
      this.inFlightFlushes.delete(run);
    }
  }

  /** Called when Capacitor's `registration` listener delivers the OS device token. */
  async onDeviceToken(rawToken: string): Promise<void> {
    const token = rawToken.trim();
    if (!token) return;
    this.deviceToken = token;
    if (!this.activeEmail) return;
    await this.registerForActive(this.activeEmail, token);
  }

  /**
   * Synchronize push registration with the current authenticated account (or null when signed out).
   * Handles sign-in, sign-out, account switching (A -> B), OS notification opt-out, and flushing
   * durable pending revocations left behind by offline/failed sign-outs after restart.
   */
  async syncAccount(nextRawEmail: string | null): Promise<void> {
    const seq = ++this.syncSeq;
    const nextEmail = normEmail(nextRawEmail);
    const prevEmail = this.activeEmail ?? this.registered?.email ?? null;
    const prevHeaders = this.activeHeaders;

    // 1. Signed out: disable previous account's binding and flush any pending revocations.
    if (!nextEmail) {
      this.activeEmail = null;
      this.activeHeaders = null;
      await this.unregisterPrevious(prevEmail, prevHeaders);
      await this.flushPendingRevocations();
      return;
    }

    // 2. Account switch (A -> B): disable A's binding BEFORE registering B.
    if (prevEmail && prevEmail !== nextEmail) {
      await this.unregisterPrevious(prevEmail, prevHeaders);
      if (seq !== this.syncSeq) return;
    }

    // 3. Flush any pending revocations from earlier sessions BEFORE registering nextEmail.
    await this.flushPendingRevocations();
    if (seq !== this.syncSeq) return;

    // 4. Signed in as nextEmail: capture fresh auth headers while session is active.
    this.activeEmail = nextEmail;
    this.activeHeaders = this.deps.getHeaders(nextEmail);

    // Check notification permissions; if the user opted out in OS settings, unregister & clear marker.
    let perm = await this.deps.plugin.checkPermissions();
    if (seq !== this.syncSeq) return;
    if (perm.receive === 'prompt' || perm.receive === 'prompt-with-rationale') {
      perm = await this.deps.plugin.requestPermissions();
      if (seq !== this.syncSeq) return;
    }
    if (perm.receive !== 'granted') {
      await this.unregisterPrevious(nextEmail, this.activeHeaders);
      return;
    }

    // If we already hold the device token (e.g. account switch or re-sign-in), register immediately.
    if (this.deviceToken) {
      await this.registerForActive(nextEmail, this.deviceToken, seq);
      if (seq !== this.syncSeq) return;
    }
    await this.deps.plugin.register();
  }

  private async unregisterPrevious(email: string | null, capturedHeaders: HeadersInit | null): Promise<void> {
    // Wait for ALL in-flight registration POSTs to finish first so a delayed POST cannot
    // recreate the server-side binding after this DELETE completes.
    while (this.inFlightRegisters.size > 0) {
      await Promise.allSettled([...this.inFlightRegisters]);
    }
    const stored = readStoredPushBinding(this.deps.storage);
    const binding = this.registered ?? stored;
    const targetEmail = email ?? binding?.email ?? null;
    const token = binding?.token ?? this.deviceToken;
    const revokeToken =
      binding?.revokeToken ??
      (targetEmail && token ? this.serverRevokeTokens.get(bindingKey(targetEmail, token)) : undefined);

    if (targetEmail && token) {
      // Write-ahead durable revocation BEFORE clearing the active-registration marker so an
      // offline or failed DELETE is retried across credential clearing and full app restart.
      enqueuePendingPushRevocation(this.deps.storage, {
        email: targetEmail,
        token,
        ...(revokeToken ? { revokeToken } : {}),
      });
    }

    // Always clear the active-registration marker so re-registration is never suppressed.
    clearStoredPushBinding(this.deps.storage);
    this.registered = null;

    if (!targetEmail || !token) return;
    const captured = new Map<string, HeadersInit>();
    if (capturedHeaders) captured.set(targetEmail, capturedHeaders);
    await flushPendingNativePushRevocations({
      storage: this.deps.storage,
      fetchFn: this.deps.fetchFn,
      getHeaders: this.deps.getHeaders,
      capturedHeadersByEmail: captured,
      activeEmail: targetEmail,
    });
  }

  private async registerForActive(email: string, token: string, expectedSeq?: number): Promise<void> {
    // Wait for any in-flight DELETE flush (e.g. triggered by an `online` event) so a delayed
    // DELETE cannot disable a freshly created registration for the same account+token.
    while (this.inFlightFlushes.size > 0) {
      await Promise.allSettled([...this.inFlightFlushes]);
    }
    if (expectedSeq !== undefined && expectedSeq !== this.syncSeq) return;
    if (this.activeEmail !== email) return;
    const stored = readStoredPushBinding(this.deps.storage);
    // Refresh proofless legacy bindings while the session is active so offline sign-out always has a revokeToken.
    if (
      stored &&
      stored.email === email &&
      stored.token === token &&
      stored.revokeToken &&
      this.registered?.email === email &&
      this.registered?.token === token &&
      this.registered?.revokeToken
    ) {
      return;
    }
    const headers = this.deps.getHeaders(email);
    this.activeHeaders = headers;
    const run = (async () => {
      const res = await this.deps.fetchFn('/api/app/push-token', {
        method: 'POST',
        headers,
        body: JSON.stringify({ email, token, platform: this.deps.platform }),
      }).catch(() => null);
      if (!res?.ok) return;
      let revokeToken: string | undefined;
      try {
        const body = (await res.json()) as { revokeToken?: unknown } | null;
        if (typeof body?.revokeToken === 'string' && body.revokeToken.trim()) {
          revokeToken = body.revokeToken.trim();
          this.serverRevokeTokens.set(bindingKey(email, token), revokeToken);
        }
      } catch { /* non-JSON body in legacy mocks */ }
      if (expectedSeq !== undefined && expectedSeq !== this.syncSeq) return;
      if (this.activeEmail !== email) return;
      // Server just re-enabled this (email, token) binding: drop any stale pending revocation for it.
      removePendingPushRevocation(this.deps.storage, email, token);
      this.registered = { email, token, ...(revokeToken ? { revokeToken } : {}) };
      writeStoredPushBinding(this.deps.storage, this.registered);
    })();
    this.inFlightRegisters.add(run);
    try {
      await run;
    } finally {
      this.inFlightRegisters.delete(run);
    }
  }
}
