/**
 * Anonymous map watches — let the 96% keep something.
 *
 * ── THE MEASURED PROBLEM ───────────────────────────────────────────────────
 * Measured on production over 30 days:
 *   · 8,583 distinct users touched the Opportunity Map
 *   · only 329 of them were SIGNED IN — 8,254 (96%) were anonymous
 *   · 41 users have EVER created a saved search (0.5% of monthly map users)
 *   · 87% of all users visit on exactly ONE day and never return
 *
 * The Map already has a perfectly good "Save search" button. It is unreachable
 * for 96% of the traffic: it demands a signed-in session AND a `window.prompt`
 * asking the user to NAME something before they get any value — at the exact
 * moment of intent.
 *
 * Anonymous visitors already carry a STABLE `anon:<uuid>` identity in
 * `user_engagement` (measured: individual anon ids recur across 2–5 distinct
 * days; 147 returned on more than one day). That identity is enough to let them
 * keep a market without an account.
 *
 * ── THE DESIGN ─────────────────────────────────────────────────────────────
 * Reuse `saved_searches` exactly as it is. No migration: `user_email` is plain
 * TEXT with no FK or CHECK, so an `anon:<uuid>` owner stores natively.
 *
 * ⚠️ `saved_searches.alerts_enabled` DEFAULTS TO TRUE. An anon row must set it
 * FALSE explicitly, or the alert cron (`.eq('alerts_enabled', true)`) would try
 * to email an address that is not an address. Alerts turn on only when a real
 * email is attached, which is also the moment the watch becomes a habit loop.
 */
import type { SavedSearchMode } from '@/lib/saved-searches/constants';
import type { SupabaseClient } from '@supabase/supabase-js';
import { validateSavedSearchFilters } from '@/lib/saved-searches/validate-filters';
import { alertActivationPlan, profileHasNaics } from '@/lib/saved-searches/alert-activation';
import type { SavedSearchFilters } from '@/lib/saved-searches/types';

/** `anon:` + a uuid, as emitted by the map's telemetry identity. */
const ANON_RE = /^anon:[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function isAnonId(v: string | null | undefined): boolean {
  return !!v && ANON_RE.test(v.trim());
}

/** Owner key for a watch: a verified email, else a well-formed anon id. */
export function watchOwner(email: string | null, anonId: string | null): string | null {
  const e = email?.trim().toLowerCase();
  if (e && e.includes('@')) return e;
  const a = anonId?.trim().toLowerCase();
  return isAnonId(a) ? a! : null;
}

export interface MapWatchInput {
  owner: string;
  mode?: string;
  filters?: Record<string, unknown>;
  bbox?: Record<string, number> | null;
  /** Caller-supplied label; a readable one is derived when absent. */
  name?: string | null;
}

/**
 * A name the user never had to type.
 *
 * The old flow blocked on `window.prompt` for a name. Naming a thing you have
 * not seen yet is work, and it happened before any value was delivered — so the
 * default is derived from what the user is already looking at, and stays
 * editable afterwards.
 */
export function deriveWatchName(
  filters: Record<string, unknown> | undefined,
  mode: string | undefined,
): string {
  const f = filters ?? {};
  const parts: string[] = [];
  const pick = (k: string) => (typeof f[k] === 'string' && f[k] ? String(f[k]) : null);

  const q = pick('q');
  const naics = pick('naics');
  const agency = pick('agency') ?? pick('subAgency') ?? pick('department');
  const state = pick('state');
  const setAside = pick('setAside');

  if (q) parts.push(q);
  if (naics) parts.push(`NAICS ${naics}`);
  if (agency) parts.push(agency);
  if (setAside && setAside !== 'all') parts.push(setAside);
  if (state && state !== 'all') parts.push(state);

  const label = parts.length > 0 ? parts.join(' · ') : 'Everything on this map';
  const scope = mode && mode !== 'open' ? ` (${mode})` : '';
  return `${label}${scope}`.slice(0, 80);
}

export interface SaveWatchResult {
  ok: boolean;
  id?: string;
  name?: string;
  /** TRUE only when a real email owns the row — anon watches never alert. */
  alertsEnabled: boolean;
  error?: string;
}

/**
 * Persist a watch. Anonymous rows are stored with `alerts_enabled = false`.
 */
export async function saveMapWatch(
  db: SupabaseClient,
  input: MapWatchInput,
): Promise<SaveWatchResult> {
  const anon = isAnonId(input.owner);
  const name = (input.name?.trim() || deriveWatchName(input.filters, input.mode)).slice(0, 80);
  const row = {
    user_email: input.owner,
    name,
    mode: input.mode || 'open',
    filters: input.filters ?? {},
    bbox: input.bbox ?? null,
    // ⚠️ The column DEFAULTS to true. Never let an anon row inherit that.
    alerts_enabled: !anon,
  };
  const { data, error } = await db.from('saved_searches').insert(row).select('id,name').single();
  if (error) return { ok: false, alertsEnabled: false, error: error.message };
  return { ok: true, id: (data as { id: string }).id, name, alertsEnabled: !anon };
}

/**
 * Attach a VERIFIED account to an anonymous watch — the upgrade moment.
 *
 * ⚠️ SECURITY: `verifiedEmail` MUST come from a validated MI session, never from
 * a request body. The first version of this function accepted an arbitrary email
 * and enabled alerts on it, which let any holder of an anon uuid point alert
 * email at a victim's address. That is an email-abuse path, and the fix is that
 * the caller cannot supply the address at all — the server derives it from the
 * signed session.
 *
 * This is still the ONLY path that turns alerts on, so a watch cannot start
 * emailing anyone who did not verify that they own the mailbox. Scoped to the
 * anon id that owns the row, so one visitor cannot claim another's watch.
 */
export interface ClaimResult {
  ok: boolean;
  /** Watches moved onto the account in THIS call. Always with alerts OFF (option A). */
  claimed: number;
  /** Watches whose alerts this call turned on: 0 or 1, and only for an explicit opt-in. */
  alertsOn: number;
  /** The opted-in watch cannot be emailed (Coming Back only), so its alerts stay off. */
  notEmailable: number;
  /** The opted-in watch had Coming Back removed from its alert scope (recompetes are not emailed). */
  comingBackExcluded: number;
  /**
   * The opted-in watch's saved filters cannot be honored by the alert engine (map-only keys, no
   * narrowing filter, a bad value, or a profile-scoped watch with no profile NAICS), so its alerts stay
   * off. It is kept as a bookmark; never broadened to fit.
   */
  filtersNotHonored: number;
  error?: string;
}

/**
 * Move an anonymous identity's watches onto a VERIFIED account.
 *
 * Option A (Eric, 2026-10-10): a claim NEVER turns alerts on. Signing in, a retry or a page load moves
 * the watches with `alerts_enabled: false`. Alerts turn on only for an explicit opt-in that names ONE
 * watch (`enableAlertsFor`, the visitor's "Get alerts" answer), only for a watch this account now owns,
 * and only when the SAME activation rule the signed-in path applies (`alertActivationPlan`) accepts it.
 *
 * F3 (#1870) still holds for that opt-in: alertActivationPlan classifies it with alertableScope, so an
 * emailable watch alerts with recompete=false and a Recompete-only watch stays off. Nothing is broadened.
 */
export async function claimAnonWatch(
  db: SupabaseClient,
  anonId: string,
  verifiedEmail: string,
  opts: { enableAlertsFor?: string | null } = {},
): Promise<ClaimResult> {
  const zero = { claimed: 0, alertsOn: 0, notEmailable: 0, comingBackExcluded: 0, filtersNotHonored: 0 };
  const fail = (error: string, partial: Partial<typeof zero> = {}): ClaimResult =>
    ({ ok: false, ...zero, ...partial, error });
  if (!isAnonId(anonId)) return fail('invalid anon id');
  const e = verifiedEmail.trim().toLowerCase();
  if (!e.includes('@')) return fail('invalid email');
  // Defence in depth: an anon id must never become an "account".
  if (isAnonId(e)) return fail('anon id is not an account');
  const owner = anonId.trim().toLowerCase();

  // 1. Move every anonymous watch, alerts OFF.
  // ⚠️ Never count a RETURNING payload as the write total (`.select()` returns at most 1,000 rows);
  // `{ count: 'exact' }` reports the real number and a NULL count is UNKNOWN, never 0 (Rule #11).
  const { count, error: moveErr } = await db
    .from('saved_searches')
    .update({ user_email: e, alerts_enabled: false, updated_at: new Date().toISOString() }, { count: 'exact' })
    .eq('user_email', owner);
  if (moveErr) return fail(moveErr.message);
  if (count == null) return fail('claim count returned NULL — unknown, not zero');
  const claimed = count;

  // 2. The explicit opt-in — the only way alerts turn on.
  const optIn = typeof opts.enableAlertsFor === 'string' ? opts.enableAlertsFor.trim() : '';
  if (!optIn) return { ok: true, ...zero, claimed };
  const { data: row, error: readErr } = await db
    .from('saved_searches').select('id,mode,filters').eq('id', optIn).eq('user_email', e).maybeSingle();
  if (readErr) return fail(readErr.message, { claimed });
  if (!row) return { ok: true, ...zero, claimed };
  const r = row as { id: string; mode: string | null; filters: Record<string, unknown> | null };
  const plan = alertActivationPlan((r.mode || 'open') as SavedSearchMode, (r.filters || {}) as SavedSearchFilters);
  if (!plan.ok) {
    return plan.refusal.code === 'unsupported_alert_scope'
      ? { ok: true, ...zero, claimed, notEmailable: 1 }
      : { ok: true, ...zero, claimed, filtersNotHonored: 1 };
  }
  // A profile-scoped watch needs profile NAICS; null (read failed) is UNKNOWN → cannot activate.
  if (plan.profileScoped && (await profileHasNaics(db, e)) !== true) {
    return { ok: true, ...zero, claimed, filtersNotHonored: 1 };
  }
  const patch: Record<string, unknown> = { alerts_enabled: true, updated_at: new Date().toISOString() };
  const comingBackExcluded = plan.kind === 'partial' ? 1 : 0;
  if (plan.kind === 'partial') patch.filters = plan.filters;
  const { error: upErr } = await db.from('saved_searches').update(patch).eq('id', r.id).eq('user_email', e);
  if (upErr) return fail(upErr.message, { claimed });
  return { ok: true, ...zero, claimed, alertsOn: 1, comingBackExcluded };
}

/** Most watches one anonymous identity may hold. Bounds unauthenticated writes. */
export const MAX_ANON_WATCHES = 25;

/** Largest accepted serialized filter payload, in bytes. */
export const MAX_FILTER_BYTES = 4096;

export interface PayloadCheck {
  ok: boolean;
  error?: string;
  /** Set when the filters failed the shared validator (same reasons as the signed-in path). */
  code?: 'invalid_filters';
  reason?: string;
  /** Refused filter key NAMES, never values. */
  refusedKeys?: string[];
}

/**
 * Validate an anonymous watch payload before it reaches the database.
 *
 * An unauthenticated endpoint must not accept an unbounded blob: `filters` is
 * stored as jsonb and read back by the alert cron, so an oversized or
 * deeply-nested object is both a storage and a processing cost.
 */
export function checkWatchPayload(
  filters: unknown,
  bbox: unknown,
  name: unknown,
): PayloadCheck {
  if (filters != null && (typeof filters !== 'object' || Array.isArray(filters))) {
    return { ok: false, error: 'filters must be an object' };
  }
  // ONE validator for every watch, anonymous or signed in (P0 release fix, 2026-11-14). This used to check
  // value shapes and NAICS only, so an anonymous watch could store map-only keys (valueRange, office, …) or
  // a whole-market scope, and claiming it at sign-in turned it into an alerting watch the alert engine could
  // not honor. The Map now plans the payload with __watchFilterPlan (translate the two multi-selects, ask
  // before leaving map-only filters out), so a current client never sends a refused key.
  // (2026-10-01: `sapBuyer: true` broke a search for 4 days — value shapes are still checked here.)
  {
    const v = validateSavedSearchFilters(filters ?? {});
    if (!v.ok) return { ok: false, error: v.error, code: 'invalid_filters', reason: v.reason, refusedKeys: v.keys };
  }
  if (bbox != null && (typeof bbox !== 'object' || Array.isArray(bbox))) {
    return { ok: false, error: 'bbox must be an object' };
  }
  if (name != null && typeof name !== 'string') {
    return { ok: false, error: 'name must be a string' };
  }
  if (typeof name === 'string' && name.length > 200) {
    return { ok: false, error: 'name too long' };
  }
  try {
    const size = JSON.stringify({ filters: filters ?? {}, bbox: bbox ?? null }).length;
    if (size > MAX_FILTER_BYTES) return { ok: false, error: 'payload too large' };
  } catch {
    return { ok: false, error: 'payload not serializable' };
  }
  return { ok: true };
}

/** How many watches this anonymous identity already holds. */
export async function countAnonWatches(
  db: SupabaseClient,
  anonId: string,
): Promise<number | null> {
  const { count, error } = await db
    .from('saved_searches')
    .select('id', { count: 'exact', head: true })
    .eq('user_email', anonId.trim().toLowerCase());
  // A null/errored count is UNKNOWN. Callers must treat it as "cannot verify the
  // cap" and refuse, never as zero.
  if (error || count == null) return null;
  return count;
}
