/**
 * Durable backlog of Stripe subscription-end events whose access decision was DEFERRED (answered 503).
 *
 * When the private advocate registry is unknown the webhook cannot tell a paying customer from a complimentary
 * account, so it keeps access and asks Stripe to redeliver. Stripe stops after about 3 days, so the event itself is not
 * a durable record: each deferral also writes one record here, and the webhook removes it only when a later delivery
 * completes the decision. What is left is exactly the set of cancellations that still need a person or the
 * reconciliation job.
 *
 * Two stores, so one outage cannot lose the record: KV first (cheap, `nx` so a redelivery keeps the first record), then
 * a Supabase `access_grants` row (capability `stripe_cancellation_deferred`, action `deferred`, resolved by a
 * `deferred_resolved` row for the same event id) when KV rejects the write. Records hold Stripe IDs and the event
 * timestamp; the fallback row also carries the customer email because `access_grants.email` is required.
 *
 * Nothing here throws: the webhook must still answer 503, so every failure is returned or logged.
 */
import type { SupabaseClient } from '@supabase/supabase-js';

export const DEFERRED_KV_PREFIX = 'stripe:deferred-cancellation:';
export const DEFERRED_CAPABILITY = 'stripe_cancellation_deferred';
export type DeferredMode = 'live' | 'test';

export interface DeferredCancellation {
  mode: DeferredMode;
  eventId: string;
  subscriptionId: string;
  kind: string;
  /** Stripe `event.created` (unix seconds); redeliveries keep the original. */
  eventCreated: number;
}

export interface DeferredStoreKv {
  set(key: string, value: unknown, opts?: { nx?: boolean }): Promise<unknown>;
  del(key: string): Promise<unknown>;
  scan(cursor: number | string, opts: { match: string; count: number }): Promise<[number | string, string[]]>;
  get(key: string): Promise<unknown>;
}

export type DeferredPersistOutcome = { durable: true; store: 'kv' | 'supabase' } | { durable: false; errors: string[] };

export const deferredKvKey = (mode: DeferredMode, eventId: string) => `${DEFERRED_KV_PREFIX}${mode}:${eventId}`;

const errText = (e: unknown) => (e instanceof Error ? e.message : String(e));

export async function recordDeferredCancellation(
  rec: DeferredCancellation & { email: string },
  deps: { kv: DeferredStoreKv; sb: SupabaseClient | null },
): Promise<DeferredPersistOutcome> {
  const errors: string[] = [];
  try {
    const stored: DeferredCancellation = {
      mode: rec.mode, eventId: rec.eventId, subscriptionId: rec.subscriptionId, kind: rec.kind, eventCreated: rec.eventCreated,
    };
    await deps.kv.set(deferredKvKey(rec.mode, rec.eventId), stored, { nx: true });
    return { durable: true, store: 'kv' };
  } catch (e) {
    errors.push(`kv: ${errText(e)}`);
  }

  if (!deps.sb) {
    errors.push('supabase: not configured');
    return { durable: false, errors };
  }
  try {
    const prior = await deps.sb.from('access_grants').select('id')
      .eq('capability', DEFERRED_CAPABILITY).eq('action', 'deferred').eq('metadata->>mode', rec.mode).eq('metadata->>event_id', rec.eventId).limit(1);
    if (prior.error) throw new Error(prior.error.message);
    if ((prior.data?.length ?? 0) > 0) return { durable: true, store: 'supabase' };
    const { error } = await deps.sb.from('access_grants').insert({
      email: rec.email.toLowerCase(),
      capability: DEFERRED_CAPABILITY,
      action: 'deferred',
      source: 'stripe_webhook',
      actor: 'stripe',
      reason: `${rec.kind} subscription end deferred: private account registry unavailable`,
      metadata: { event_id: rec.eventId, subscription_id: rec.subscriptionId, kind: rec.kind, mode: rec.mode, event_created: rec.eventCreated },
    });
    if (error) throw new Error(error.message);
    return { durable: true, store: 'supabase' };
  } catch (e) {
    errors.push(`supabase: ${errText(e)}`);
    return { durable: false, errors };
  }
}

/** A later delivery completed the decision: drop the record from whichever store holds it. Best effort, never throws. */
export async function resolveDeferredCancellation(
  mode: DeferredMode,
  eventId: string,
  deps: { kv: DeferredStoreKv; sb: SupabaseClient | null },
): Promise<void> {
  try {
    await deps.kv.del(deferredKvKey(mode, eventId));
  } catch (e) {
    console.error('[deferred-cancellations] KV resolve failed (record stays open):', eventId, errText(e));
  }
  if (!deps.sb) return;
  try {
    const open = await deps.sb.from('access_grants').select('email, metadata')
      .eq('capability', DEFERRED_CAPABILITY).eq('action', 'deferred').eq('metadata->>mode', mode).eq('metadata->>event_id', eventId).limit(1);
    if (open.error || !open.data?.length) return;
    const done = await deps.sb.from('access_grants').select('id')
      .eq('capability', DEFERRED_CAPABILITY).eq('action', 'deferred_resolved').eq('metadata->>mode', mode).eq('metadata->>event_id', eventId).limit(1);
    if (!done.error && (done.data?.length ?? 0) > 0) return;
    const row = open.data[0] as { email: string; metadata: Record<string, unknown> | null };
    const { error } = await deps.sb.from('access_grants').insert({
      email: row.email, capability: DEFERRED_CAPABILITY, action: 'deferred_resolved', source: 'stripe_webhook', actor: 'stripe',
      reason: 'deferred cancellation completed on redelivery', metadata: row.metadata,
    });
    if (error) console.error('[deferred-cancellations] fallback resolve failed (record stays open):', eventId, error.message);
  } catch (e) {
    console.error('[deferred-cancellations] fallback resolve failed (record stays open):', eventId, errText(e));
  }
}

export interface OpenDeferredCancellation extends DeferredCancellation {
  store: 'kv' | 'supabase';
}

export type DeferredListResult = { ok: true; open: OpenDeferredCancellation[] } | { ok: false; error: string; open: OpenDeferredCancellation[] };

type FallbackRow = { action: string; metadata: Record<string, unknown> | null };
const FALLBACK_PAGE_SIZE = 1000; // PostgREST's per-response cap
const FALLBACK_MAX_PAGES = 50;

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null;

/**
 * Every unresolved deferral across both stores, deduplicated by (mode, event id). A store that cannot be read makes
 * the result `ok: false` (unknown is never "nothing open"); whatever the other store held is still returned.
 */
export async function listOpenDeferredCancellations(deps: { kv: DeferredStoreKv; sb: SupabaseClient | null }): Promise<DeferredListResult> {
  const byId = new Map<string, OpenDeferredCancellation>();
  const errors: string[] = [];

  try {
    let cursor: number | string = 0;
    do {
      const [next, keys]: [number | string, string[]] = await deps.kv.scan(cursor, { match: `${DEFERRED_KV_PREFIX}*`, count: 200 });
      for (const key of keys) {
        const v = await deps.kv.get(key);
        if (!isRecord(v)) continue;
        const mode: DeferredMode = key.slice(DEFERRED_KV_PREFIX.length).startsWith('test:') ? 'test' : 'live';
        const eventId = String(v.eventId ?? '');
        if (!eventId) continue;
        byId.set(`${mode}:${eventId}`, {
          mode, eventId, subscriptionId: String(v.subscriptionId ?? ''), kind: String(v.kind ?? ''),
          eventCreated: Number(v.eventCreated ?? 0), store: 'kv',
        });
      }
      cursor = next;
    } while (String(cursor) !== '0');
  } catch (e) {
    errors.push(`kv: ${errText(e)}`);
  }

  if (!deps.sb) {
    errors.push('supabase: not configured');
  } else {
    try {
      const data: FallbackRow[] = [];
      for (let page = 0; ; page++) {
        if (page >= FALLBACK_MAX_PAGES) throw new Error(`fallback rows exceed ${FALLBACK_MAX_PAGES * FALLBACK_PAGE_SIZE}; the list is incomplete`);
        const from = page * FALLBACK_PAGE_SIZE;
        const res = await deps.sb.from('access_grants').select('action, metadata')
          .eq('capability', DEFERRED_CAPABILITY).in('action', ['deferred', 'deferred_resolved'])
          .order('id', { ascending: true }).range(from, from + FALLBACK_PAGE_SIZE - 1);
        if (res.error) throw new Error(res.error.message);
        const rows = (res.data ?? []) as FallbackRow[];
        data.push(...rows);
        if (rows.length < FALLBACK_PAGE_SIZE) break;
      }
      const modeOf = (m: Record<string, unknown>): DeferredMode => (m.mode === 'test' ? 'test' : 'live');
      const resolved = new Set<string>();
      for (const row of data) {
        if (row.action === 'deferred_resolved' && row.metadata) resolved.add(`${modeOf(row.metadata)}:${String(row.metadata.event_id)}`);
      }
      for (const row of data) {
        const m = row.metadata;
        if (row.action !== 'deferred' || !m) continue;
        const mode = modeOf(m);
        if (resolved.has(`${mode}:${String(m.event_id)}`)) continue;
        const id = `${mode}:${String(m.event_id)}`;
        if (byId.has(id)) continue;
        byId.set(id, {
          mode, eventId: String(m.event_id), subscriptionId: String(m.subscription_id ?? ''), kind: String(m.kind ?? ''),
          eventCreated: Number(m.event_created ?? 0), store: 'supabase',
        });
      }
    } catch (e) {
      errors.push(`supabase: ${errText(e)}`);
    }
  }

  const open = [...byId.values()].sort((a, b) => a.eventCreated - b.eventCreated);
  return errors.length ? { ok: false, error: errors.join('; '), open } : { ok: true, open };
}
