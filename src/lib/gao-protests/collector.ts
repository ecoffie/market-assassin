/**
 * Daily collector for newly published GAO bid protest decisions — one polite request per run.
 *
 * gao.gov asks crawlers to wait 420 s between requests (robots.txt Crawl-delay) and a cron route may run
 * for at most 300 s, so a run makes AT MOST ONE request to gao.gov and keeps its place in a state row:
 *   1. robots.txt, re-read every 24 h, before anything else. If it cannot be read (other than a 404,
 *      which RFC 9309 treats as "no rules") the collector fetches nothing: it fails closed.
 *   2. the decisions feed, once per FEED_INTERVAL. New items (source_url not already stored) join a queue.
 *   3. one queued decision page per run, stored in gao_protest_decisions.
 * Every request first checks the robots rules and the time since the previous request.
 *
 * Clocks are kept apart (as the GAO reports collector does): last_poll = a run happened; last_successful_check
 * = the feed was read and parsed; last_data_advance = a new decision was stored. A quiet feed advances the
 * check, never the data. Unknown is never zero: a failed read is recorded as an error, not as "no decisions".
 */
import type { DecisionRecord } from './dataset';
import { parseRobots, MIN_CRAWL_DELAY_S } from './robots';
import { buildCollectedRecord, parseProtestFeed, PROTEST_FEED_URL, GAO_ORIGIN, type FeedItem, normalizedBNumber } from './feed';

export const COLLECTOR_USER_AGENT = 'Mindy-Institute (hello@getmindy.ai)';
export const ROBOTS_URL = `${GAO_ORIGIN}/robots.txt`;
export const ROBOTS_MAX_AGE_MS = 24 * 3600_000;
export const FEED_INTERVAL_MS = 24 * 3600_000;
export const MAX_QUEUE = 200;
export const MAX_PAGE_ATTEMPTS = 3;

export interface QueuedItem extends FeedItem { attempts: number }

export interface CollectorState {
  robots_text: string | null;       // last readable rules, retained for pacing even after a failed refresh
  robots_status: number | null;     // HTTP status of the last robots read
  robots_fetched_at: string | null;
  last_request_at: string | null;   // any request to gao.gov
  last_feed_at: string | null;      // last feed request (success or not)
  last_poll: string | null;
  last_successful_check: string | null;
  last_data_advance: string | null;
  last_error: string | null;
  queue: QueuedItem[];
  dropped: Array<{ url: string; reason: string; at: string }>;
}

export const EMPTY_STATE: CollectorState = {
  robots_text: null, robots_status: null, robots_fetched_at: null, last_request_at: null, last_feed_at: null,
  last_poll: null, last_successful_check: null, last_data_advance: null, last_error: null, queue: [], dropped: [],
};

export interface CollectorStore {
  /** Of `bNumbers` (normalized), the ones already stored in gao_protest_decisions (dataset seed or an earlier run).
   *  Dedupe is on the B-number, never the URL (a URL format change must not double-insert). */
  existingBNumbers(bNumbers: string[]): Promise<Set<string>>;
  upsertDecision(record: DecisionRecord): Promise<void>;
}

export type StepAction = 'wait' | 'robots' | 'feed' | 'page' | 'idle' | 'blocked';
export interface StepResult {
  action: StepAction;
  outcome: 'success' | 'error' | 'skipped';
  detail: string;
  state: CollectorState;
  stored?: string;     // source_url of a decision stored this run
}

const pathOf = (url: string) => { const u = new URL(url); return u.pathname + u.search; };

/** robots policy from state, or null when it must be (re)read first. A 404 means no rules (RFC 9309). */
function policyFrom(state: CollectorState, now: number) {
  const fresh = state.robots_fetched_at && now - Date.parse(state.robots_fetched_at) < ROBOTS_MAX_AGE_MS;
  if (!fresh) return null;
  if (state.robots_status === 404) return parseRobots('', COLLECTOR_USER_AGENT);
  if (!state.robots_status || state.robots_status < 200 || state.robots_status >= 300) return 'unreadable' as const;
  return state.robots_text === null ? 'unreadable' as const : parseRobots(state.robots_text, COLLECTOR_USER_AGENT);
}

/** Decide what this run may do, without making a request. */
export function planStep(state: CollectorState, now: number): { action: StepAction; detail: string } {
  const policy = policyFrom(state, now);
  const delayS = policy && policy !== 'unreadable' ? policy.crawlDelaySeconds
    : state.robots_text === null ? MIN_CRAWL_DELAY_S : parseRobots(state.robots_text, COLLECTOR_USER_AGENT).crawlDelaySeconds;
  if (state.last_request_at && now - Date.parse(state.last_request_at) < delayS * 1000) {
    return { action: 'wait', detail: `crawl delay ${delayS}s not yet elapsed since ${state.last_request_at}` };
  }
  if (policy === null) return { action: 'robots', detail: 'robots.txt missing or older than 24h' };
  if (policy === 'unreadable') return { action: 'blocked', detail: `robots.txt unreadable (HTTP ${state.robots_status}); fetching nothing until the next read` };
  const feedDue = !state.last_feed_at || now - Date.parse(state.last_feed_at) >= FEED_INTERVAL_MS;
  if (feedDue) {
    return policy.isAllowed(pathOf(PROTEST_FEED_URL))
      ? { action: 'feed', detail: 'feed due' }
      : { action: 'blocked', detail: `robots.txt disallows ${pathOf(PROTEST_FEED_URL)}` };
  }
  if (state.queue.length) return { action: 'page', detail: `${state.queue.length} decision page(s) queued` };
  return { action: 'idle', detail: 'feed read within 24h and queue empty' };
}

/** Run one step: at most one request to gao.gov. Returns the new state; the caller persists it. */
export async function runCollectorStep(
  prev: CollectorState,
  deps: { fetch: typeof fetch; store: CollectorStore; now: Date; signal?: AbortSignal },
): Promise<StepResult> {
  const nowIso = deps.now.toISOString();
  const nowMs = deps.now.getTime();
  const state: CollectorState = { ...prev, queue: [...prev.queue], dropped: prev.dropped.slice(-99), last_poll: nowIso };
  const plan = planStep(state, nowMs);
  const headers = { 'User-Agent': COLLECTOR_USER_AGENT };
  // Never follow a redirect: a followed hop is a second request that skips the crawl delay and the robots check
  // for its target. A 3xx (or an opaque redirect) is a failure: robots fails closed, a page is retried later.
  const init: RequestInit = { headers, redirect: 'manual', signal: deps.signal ?? AbortSignal.timeout(45_000) };
  const redirected = (res: Response) => res.type === 'opaqueredirect' || (res.status >= 300 && res.status < 400);

  if (plan.action === 'wait' || plan.action === 'idle') return { action: plan.action, outcome: 'skipped', detail: plan.detail, state };
  if (plan.action === 'blocked') { state.last_error = plan.detail; return { action: 'blocked', outcome: 'error', detail: plan.detail, state }; }

  state.last_request_at = nowIso;

  if (plan.action === 'robots') {
    try {
      const res = await deps.fetch(ROBOTS_URL, init);
      state.robots_status = redirected(res) ? null : res.status;
      state.robots_fetched_at = nowIso;
      if (res.ok && !redirected(res)) state.robots_text = await res.text();
      if (res.status === 404) state.robots_text = null;
      if (redirected(res)) {
        state.last_error = `robots.txt redirected (HTTP ${res.status}); not followed, failing closed`;
        return { action: 'robots', outcome: 'error', detail: state.last_error, state };
      }
      if (res.ok || res.status === 404) { state.last_error = null; return { action: 'robots', outcome: 'success', detail: `robots.txt HTTP ${res.status}`, state }; }
      state.last_error = `robots.txt HTTP ${res.status}: failing closed`;
      return { action: 'robots', outcome: 'error', detail: state.last_error, state };
    } catch (e) {
      state.robots_status = null; state.robots_fetched_at = nowIso;
      state.last_error = `robots.txt fetch failed: ${e instanceof Error ? e.message : String(e)}`;
      return { action: 'robots', outcome: 'error', detail: state.last_error, state };
    }
  }

  if (plan.action === 'feed') {
    state.last_feed_at = nowIso;
    try {
      const res = await deps.fetch(PROTEST_FEED_URL, init);
      if (redirected(res)) { state.last_error = `feed redirected (HTTP ${res.status}); not followed`; return { action: 'feed', outcome: 'error', detail: state.last_error, state }; }
      if (!res.ok) { state.last_error = `feed HTTP ${res.status}`; return { action: 'feed', outcome: 'error', detail: state.last_error, state }; }
      const { items, skipped } = parseProtestFeed(await res.text());
      if (items.length === 0) {
        // A feed with no readable decision items is a format or availability problem, not "no decisions".
        state.last_error = `feed parsed 0 decision items (${skipped} skipped)`;
        return { action: 'feed', outcome: 'error', detail: state.last_error, state };
      }
      const keys = (item: FeedItem) => (item.bNumbers ?? [item.bNumber]).map(normalizedBNumber);
      const stored = await deps.store.existingBNumbers([...new Set(items.flatMap(keys))]);
      const queued = new Set(state.queue.flatMap(keys));
      const seen = new Set<string>();
      const fresh = items.filter((item) => {
        const numbers = keys(item);
        if (numbers.some((key) => stored.has(key) || queued.has(key) || seen.has(key))) return false;
        for (const key of numbers) seen.add(key);
        return true;
      });
      const room = Math.max(0, MAX_QUEUE - state.queue.length);
      state.queue.push(...fresh.slice(0, room).map((i) => ({ ...i, attempts: 0 })));
      state.last_successful_check = nowIso;
      state.last_error = null;
      const over = fresh.length - Math.min(fresh.length, room);
      return {
        action: 'feed', outcome: 'success', state,
        detail: `feed: ${items.length} items, ${fresh.length} new, ${skipped} skipped${over ? `, ${over} not queued (queue full)` : ''}`,
      };
    } catch (e) {
      state.last_error = `feed fetch failed: ${e instanceof Error ? e.message : String(e)}`;
      return { action: 'feed', outcome: 'error', detail: state.last_error, state };
    }
  }

  // page
  const item = { ...state.queue[0] };
  const policy = policyFrom(state, nowMs);
  if (!policy || policy === 'unreadable' || !policy.isAllowed(pathOf(item.url))) {
    state.queue.shift();
    state.dropped.push({ url: item.url, reason: 'disallowed by robots.txt', at: nowIso });
    state.last_request_at = prev.last_request_at; // no request was made
    return { action: 'page', outcome: 'error', detail: `robots.txt disallows ${pathOf(item.url)}; dropped`, state };
  }
  const fail = (reason: string): StepResult => {
    item.attempts++;
    state.queue.shift();
    if (item.attempts >= MAX_PAGE_ATTEMPTS) state.dropped.push({ url: item.url, reason, at: nowIso });
    else state.queue.push(item); // retry later, behind the rest
    state.last_error = `${item.url}: ${reason}`;
    return { action: 'page', outcome: 'error', detail: state.last_error, state };
  };
  try {
    const res = await deps.fetch(item.url, init);
    if (redirected(res)) return fail(`redirected (HTTP ${res.status}); not followed`);
    if (!res.ok) return fail(`HTTP ${res.status}`);
    const record = buildCollectedRecord(item, await res.text(), nowIso.slice(0, 10));
    if (!record) return fail('feed item had no readable published date');
    await deps.store.upsertDecision(record);
    state.queue.shift();
    state.last_data_advance = nowIso;
    state.last_error = null;
    return { action: 'page', outcome: 'success', detail: `stored ${item.bNumber} (${record.text_status})`, state, stored: item.url };
  } catch (e) {
    return fail(`fetch or store failed: ${e instanceof Error ? e.message : String(e)}`);
  }
}
