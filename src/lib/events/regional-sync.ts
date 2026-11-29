/**
 * Regional events feed — read one source and plan the write (2026-11-29). Design: #2532 §2.
 *
 * `readRegionalSource` fetches a source's feed for [today, horizon] through an INJECTED fetch (tests never touch the
 * network) and parses it. `planRegionalSync` turns the parsed events + the rows already stored for that source into
 * an exact write plan. `nextSourceHealth` updates the source's internal operations fields.
 *
 * Rules:
 *   - Upsert by (source_id, external_id). A returning event clears removed_at.
 *   - removed_at is set ONLY for a stored, not-yet-removed event whose date falls INSIDE the window that was read and
 *     that the feed no longer lists. An event that aged out of the window (date < today) or lies beyond it was simply
 *     not asked for — it is never marked removed.
 *   - A failed read writes NO event changes (the stored events stay; the source is reported "not currently
 *     confirmed" after 3 consecutive failures). Unknown is never "no events".
 *   - A static_page source has no feed: nothing is read or written for it.
 */
import { feedRequestUrl, inWindow, parseECenterDirect, parseICal, parseTribeEvents, tribeNextPage, type AdapterResult, type RegionalFeedEvent, type RegionalSource } from './regional-adapters';

export const REGIONAL_WINDOW_DAYS = 120;
export const REGIONAL_STALE_AFTER_FAILURES = 3;
const MAX_TRIBE_PAGES = 5;
const USER_AGENT = 'Mindy regional events reader (organizer calendar feed)';

export type FetchLike = (url: string, init?: { headers?: Record<string, string>; signal?: AbortSignal }) => Promise<{ ok: boolean; status: number; json(): Promise<unknown>; text(): Promise<string> }>;

export type ReadOutcome =
  | { ok: true; result: AdapterResult; requests: number }
  | { ok: false; error: string; requests: number }
  | { ok: 'skipped'; reason: 'static_page' };

export async function readRegionalSource(source: RegionalSource, opts: { fetchImpl: FetchLike; today: string; horizon: string; timeoutMs?: number }): Promise<ReadOutcome> {
  const url = feedRequestUrl(source, opts.today, opts.horizon);
  if (!url) return { ok: 'skipped', reason: 'static_page' };
  const get = async (u: string) => {
    const ctl = new AbortController();
    const t = setTimeout(() => ctl.abort(), opts.timeoutMs ?? 20_000);
    try {
      const res = await opts.fetchImpl(u, { headers: { 'User-Agent': USER_AGENT, Accept: 'application/json, text/calendar, */*' }, signal: ctl.signal });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      return res;
    } finally { clearTimeout(t); }
  };
  let requests = 0;
  try {
    let result: AdapterResult;
    if (source.adapter === 'ecenterdirect') {
      requests += 1;
      result = parseECenterDirect(source, await (await get(url)).json());
    } else if (source.adapter === 'tribe_rest') {
      result = { events: [], dropped_no_date: 0, excluded: 0 };
      let next: string | null = url;
      while (next && requests < MAX_TRIBE_PAGES) {
        requests += 1;
        const json = await (await get(next)).json();
        const page = parseTribeEvents(source, json);
        result.events.push(...page.events);
        result.dropped_no_date += page.dropped_no_date;
        result.excluded += page.excluded;
        next = tribeNextPage(json);
      }
      if (next) throw new Error(`feed has more than ${MAX_TRIBE_PAGES} pages; refusing a partial read`);
    } else {
      requests += 1;
      result = parseICal(source, await (await get(url)).text());
    }
    const dedup = new Map(result.events.map((e) => [e.external_id, e]));
    return { ok: true, requests, result: { ...result, events: inWindow([...dedup.values()], opts.today, opts.horizon) } };
  } catch (e) {
    return { ok: false, requests, error: e instanceof Error ? (e.name === 'AbortError' ? 'timeout' : e.message) : String(e) };
  }
}

export interface StoredRegionalEvent {
  external_id: string;
  title: string;
  event_date: string;
  event_end_date: string | null;
  url: string;
  location: string | null;
  removed_at: string | null;
}

export interface RegionalSyncPlan {
  upserts: Array<RegionalFeedEvent & { source_id: string; last_seen_at: string; removed_at: null }>;
  /** external_ids to stamp removed_at = now. */
  removals: string[];
  counts: { new: number; changed: number; unchanged: number; returned: number; removed: number };
}

const same = (a: StoredRegionalEvent, b: RegionalFeedEvent) =>
  a.title === b.title && a.event_date === b.event_date && (a.event_end_date ?? null) === (b.event_end_date ?? null)
  && a.url === b.url && (a.location ?? null) === (b.location ?? null);

export function planRegionalSync(input: { sourceId: string; stored: StoredRegionalEvent[]; fetched: RegionalFeedEvent[]; today: string; horizon: string; nowIso: string }): RegionalSyncPlan {
  const byId = new Map(input.stored.map((s) => [s.external_id, s]));
  const seen = new Set<string>();
  const counts = { new: 0, changed: 0, unchanged: 0, returned: 0, removed: 0 };
  const upserts: RegionalSyncPlan['upserts'] = [];
  for (const f of input.fetched) {
    seen.add(f.external_id);
    const s = byId.get(f.external_id);
    if (!s) counts.new += 1;
    else if (s.removed_at) counts.returned += 1;
    else if (same(s, f)) counts.unchanged += 1;
    else counts.changed += 1;
    // Unchanged rows are still upserted: last_seen_at is the "the feed still lists it" clock.
    upserts.push({ ...f, source_id: input.sourceId, last_seen_at: input.nowIso, removed_at: null });
  }
  const removals = input.stored
    .filter((s) => !s.removed_at && !seen.has(s.external_id)
      && (s.event_end_date || s.event_date) >= input.today && s.event_date <= input.horizon)
    .map((s) => s.external_id);
  counts.removed = removals.length;
  return { upserts, removals, counts };
}

export interface SourceHealth { last_ok_at: string | null; last_error: string | null; last_event_count: number | null; consecutive_failures: number }

export function nextSourceHealth(prev: SourceHealth, outcome: ReadOutcome, nowIso: string): SourceHealth {
  if (outcome.ok === 'skipped') return prev;
  if (outcome.ok) return { last_ok_at: nowIso, last_error: null, last_event_count: outcome.result.events.length, consecutive_failures: 0 };
  return { ...prev, last_error: outcome.error.slice(0, 500), consecutive_failures: prev.consecutive_failures + 1 };
}

/** covered / stale / not_covered for the requested states, from the registry (design §3). */
export function regionalFeedCoverage(states: string[], sources: Array<{ state: string; enabled: boolean; adapter: string; consecutive_failures: number }>): { covered: string[]; stale: string[]; not_covered: string[] } {
  const out = { covered: [] as string[], stale: [] as string[], not_covered: [] as string[] };
  for (const st of [...new Set(states.map((s) => s.toUpperCase()))]) {
    const mine = sources.filter((s) => s.state === st && s.enabled);
    if (!mine.length) out.not_covered.push(st);
    else if (mine.some((s) => s.adapter === 'static_page' || s.consecutive_failures < REGIONAL_STALE_AFTER_FAILURES)) out.covered.push(st);
    else out.stale.push(st);
  }
  return out;
}
