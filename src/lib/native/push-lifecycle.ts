/**
 * Account-bound native push registration lifecycle (Reviewer B on #1916).
 *
 * Binds Capacitor push token registration to the active authenticated account:
 *  - On sign-in: registers the device token with POST /api/app/push-token for that email.
 *  - On sign-out or permission opt-out: clears the cached registration marker AND calls
 *    DELETE /api/app/push-token for the previous account (using captured auth headers if
 *    localStorage tokens were already cleared) so a signed-out/shared device never keeps
 *    receiving the former account's notifications.
 *  - On account switch (A -> B): clears the marker, unregisters A, then registers B.
 *  - The cached marker is always cleared on sign-out/opt-out/switch so re-registration
 *    for the same or a new account is never suppressed.
 */

export const PUSH_REGISTERED_KEY = 'mindy_push_registered';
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

export function readStoredPushBinding(storage: PushStorageLike | null): StoredPushBinding | null {
  if (!storage) return null;
  try {
    const raw = storage.getItem(PUSH_REGISTERED_KEY);
    if (!raw) return null;
    if (raw.startsWith('{')) {
      const parsed = JSON.parse(raw) as { email?: unknown; token?: unknown };
      const email = typeof parsed.email === 'string' ? normEmail(parsed.email) : null;
      const token = typeof parsed.token === 'string' && parsed.token.trim() ? parsed.token.trim() : null;
      return email && token ? { email, token } : null;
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
    storage.setItem(PUSH_REGISTERED_KEY, JSON.stringify({ email: binding.email, token: binding.token }));
  } catch { /* storage blocked */ }
}

export function clearStoredPushBinding(storage: PushStorageLike | null): void {
  if (!storage) return;
  try {
    storage.removeItem(PUSH_REGISTERED_KEY);
  } catch { /* storage blocked */ }
}

/**
 * Best-effort sign-out helper called before local auth tokens are cleared (src/lib/supabase/auth.ts).
 * Clears the cached marker immediately so re-sign-in can never be suppressed, and sends DELETE /api/app/push-token.
 */
export async function unregisterStoredNativePush(opts: {
  storage: PushStorageLike | null;
  fetchFn?: typeof fetch;
  getHeaders: (email: string) => HeadersInit;
  activeEmail?: string | null;
}): Promise<boolean> {
  const binding = readStoredPushBinding(opts.storage);
  clearStoredPushBinding(opts.storage);
  if (!binding) return false;
  const targetEmail = binding.email;
  const active = normEmail(opts.activeEmail);
  // Only use current headers if they belong to the bound account (or no active email override was given).
  if (active && active !== targetEmail) return false;
  const fetchFn = opts.fetchFn ?? fetch;
  try {
    const res = await fetchFn('/api/app/push-token', {
      method: 'DELETE',
      keepalive: true,
      headers: opts.getHeaders(targetEmail),
      body: JSON.stringify({ email: targetEmail, token: binding.token }),
    });
    return !!res?.ok;
  } catch {
    return false;
  }
}

export class NativePushLifecycle {
  private activeEmail: string | null = null;
  private activeHeaders: HeadersInit | null = null;
  private deviceToken: string | null = null;
  private registered: StoredPushBinding | null = null;
  private syncSeq = 0;
  private inFlightRegister: Promise<void> | null = null;

  constructor(private readonly deps: NativePushLifecycleDeps) {
    const stored = readStoredPushBinding(deps.storage);
    if (stored) {
      this.registered = stored;
      this.deviceToken = stored.token;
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
   * Handles sign-in, sign-out, account switching (A -> B), and OS-level notification opt-out.
   */
  async syncAccount(nextRawEmail: string | null): Promise<void> {
    const seq = ++this.syncSeq;
    const nextEmail = normEmail(nextRawEmail);
    const prevEmail = this.activeEmail ?? this.registered?.email ?? null;
    const prevHeaders = this.activeHeaders;

    // 1. Signed out: disable previous account's binding and clear the cached marker.
    if (!nextEmail) {
      this.activeEmail = null;
      this.activeHeaders = null;
      await this.unregisterPrevious(prevEmail, prevHeaders);
      return;
    }

    // 2. Account switch (A -> B): disable A's binding and clear the cached marker BEFORE registering B.
    if (prevEmail && prevEmail !== nextEmail) {
      await this.unregisterPrevious(prevEmail, prevHeaders);
      if (seq !== this.syncSeq) return;
    }

    // 3. Signed in as nextEmail: capture fresh auth headers while session is active.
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
    // Wait for any in-flight registration POST to finish first so a delayed POST cannot
    // recreate the server-side binding after this DELETE completes.
    if (this.inFlightRegister) {
      await this.inFlightRegister.catch(() => {});
    }
    const stored = readStoredPushBinding(this.deps.storage);
    const binding = this.registered ?? stored;
    const targetEmail = email ?? binding?.email ?? null;
    const token = binding?.token ?? this.deviceToken;

    // Always clear the cached marker first so re-registration can never be suppressed.
    clearStoredPushBinding(this.deps.storage);
    this.registered = null;

    if (!targetEmail || !token) return;
    const headers = capturedHeaders ?? this.deps.getHeaders(targetEmail);
    try {
      await this.deps.fetchFn('/api/app/push-token', {
        method: 'DELETE',
        keepalive: true,
        headers,
        body: JSON.stringify({ email: targetEmail, token }),
      });
    } catch {
      /* best effort; marker is already cleared */
    }
  }

  private async registerForActive(email: string, token: string, expectedSeq?: number): Promise<void> {
    if (expectedSeq !== undefined && expectedSeq !== this.syncSeq) return;
    if (this.activeEmail !== email) return;
    const stored = readStoredPushBinding(this.deps.storage);
    if (stored && stored.email === email && stored.token === token && this.registered?.email === email && this.registered?.token === token) {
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
      if (expectedSeq !== undefined && expectedSeq !== this.syncSeq) return;
      if (this.activeEmail !== email) return;
      if (res?.ok) {
        this.registered = { email, token };
        writeStoredPushBinding(this.deps.storage, this.registered);
      }
    })();
    this.inFlightRegister = run;
    try {
      await run;
    } finally {
      if (this.inFlightRegister === run) this.inFlightRegister = null;
    }
  }
}
