/**
 * Orbital approval alerts: tell Eric when something needs his OK, so he knows to click over to Max (Grok Bot).
 *
 * Driven ONLY by a fresh Max (Grok Bot) batch row with items:
 *   - "fresh" is the state route's `needs_you_reported` (Max (Grok Bot)'s batch row was written in the last 24 h);
 *   - unreported or stale = null: no gold, no toast, no tab-title prefix, no notification. The board keeps
 *     saying "Not reported", never 0;
 *   - a heartbeat batch with no items = 0: nothing lights up.
 * Approval itself always happens with Max (Grok Bot). Nothing here approves, and orbital_status is never approval evidence.
 * Plain JS (imported by orbital-scene.js) so the unit tests exercise the exact code the page runs.
 */

/** Approvals waiting, or null when not reported / stale. `state` is the raw /api/admin/orbital/state body. */
export function waitingFrom(state) {
  if (!state || state.needs_you_reported !== true) return null;
  const b = state.batch;
  if (!b || !Array.isArray(b.items)) return null;
  // an item whose PR has merged (live or on its way) is no longer waiting on Eric: it shows as Live in the list, but
  // never counts in Needs you, the tab title or "N waiting" (Eric saw "Needs you 15" with 14 already Live)
  const merged = new Set((state.gh && Array.isArray(state.gh.merged) ? state.gh.merged : []).map((m) => Number(m && m.number)));
  return b.items.filter((it) => !merged.has(prNumber(it && it.pr))).length;
}
const prNumber = (v) => { const m = String(v ?? '').match(/(\d{3,6})/); return m ? Number(m[1]) : NaN; };

/**
 * Should this snapshot alert (toast + optional notification)? Only when the count INCREASES while the page is open.
 * The first snapshot after load only records (`primed` false). An unreported snapshot (null) keeps the last known count,
 * so a feed blip and reconnect at the same count never re-alerts.
 */
export function nextAlert(prev, n, primed) {
  if (n == null) return { alert: false, prev };
  return { alert: !!primed && n > 0 && n > (prev ?? 0), prev: n };
}

/** Browser tab title: "(N) " prefix while approvals are waiting, so it shows from another tab. */
export function titleFor(base, n) {
  return typeof n === 'number' && n > 0 ? `(${n}) Needs you \u00b7 ${base}` : base;
}

const clip = (s, max) => (s.length > max ? s.slice(0, max - 1) + '…' : s);

/** First waiting item's say-text: the batch's approval words, else the first item's PR and note. */
export function firstSay(batch) {
  if (!batch) return '';
  if (batch.say) return String(batch.say);
  const f = Array.isArray(batch.items) ? batch.items[0] : null;
  if (!f) return '';
  return [f.pr, f.title || f.note].filter(Boolean).join(' ');
}

/** The approval plaque under Eric's gate. */
export function plaqueText(n, batch) {
  if (n == null) return 'Not reported to Orbital yet';
  if (n === 0) return 'None reported waiting';
  const say = firstSay(batch);
  return `${n} waiting · approve with Max (Grok Bot)` + (say ? ` · “${clip(say, 60)}”` : '');
}

/** The Max (Grok Bot) station's label. */
export function bayLabel(n) {
  return typeof n === 'number' && n > 0 ? `Max (Grok Bot) · ${n} waiting for Eric` : 'Max (Grok Bot)';
}

/** Toast and notification text. */
export function alertText(n, batch) {
  const say = firstSay(batch);
  return `${n} waiting for your approval with Max (Grok Bot)` + (say ? ` · ${clip(say, 90)}` : '');
}

export const BAY_GOLD = 0xffc04d;
export const BAY_GREEN = 0x4be3a0;
/**
 * Emissive intensity for the Max (Grok Bot) launch-light rings, or null when off (count 0 or unreported).
 * A slow pulse (about 5 s a cycle), or a steady glow under Reduce motion.
 */
export function bayGlow(n, reduced, t) {
  if (!(typeof n === 'number' && n > 0)) return null;
  if (reduced) return 1.2;
  return 0.6 + 0.9 * (0.5 + 0.5 * Math.sin(t * 1.25));
}

const ALERTS_KEY = 'orbital-alerts';
function storeGet(store) { try { return store ? store.getItem(ALERTS_KEY) : null; } catch (e) { return null; } }

/** Whether to show the "Enable alerts" button: the browser has notifications and Eric has not blocked them. */
export function alertsOffer(N) {
  if (!N) return 'unsupported';
  if (N.permission === 'denied') return 'blocked';
  return N.permission === 'granted' ? 'granted' : 'default';
}

/** True once Eric clicked "Enable alerts" and the browser granted permission. */
export function alertsEnabled(N, store) {
  return !!N && N.permission === 'granted' && storeGet(store) === '1';
}

/** Called ONLY from the "Enable alerts" click. Never prompts on its own. */
export async function enableAlerts(N, store) {
  if (!N) return false;
  const p = N.permission === 'granted' ? 'granted' : await N.requestPermission();
  if (p !== 'granted') return false;
  try { store && store.setItem(ALERTS_KEY, '1'); } catch (e) {}
  return true;
}

/** A browser notification, only if alerts were enabled by Eric's click. Returns whether one was shown. */
export function notify(N, store, body) {
  if (!alertsEnabled(N, store)) return false;
  try { new N('Mindy Orbital', { body, tag: 'orbital-needs-you' }); return true; } catch (e) { return false; }
}

/**
 * A permission prompt on Eric's Mac: the executor (agent key "local", Claude Local) posts state "waiting" with a job
 * starting "ERIC:" just before a step that will prompt, and "working"/"idle" once it runs. A request older than
 * MAC_STALE_MS is stale: shown as unknown, never kept as a live alert.
 */
export const MAC_STALE_MS = 60 * 60e3;
const isEricAsk = (a) => !!a && a.state === 'waiting' && typeof a.job === 'string' && /^ERIC:/.test(a.job.trim());

/** 'pending' | 'stale' | 'none' for the Mac executor's row. */
export function macApproval(agents, nowMs) {
  const a = agents && agents.local;
  if (!isEricAsk(a)) return 'none';
  const t = Date.parse(a.updated || '');
  if (!isFinite(t) || nowMs - t > MAC_STALE_MS) return 'stale';
  return 'pending';
}

/**
 * Everything waiting on Eric: the fresh Max (Grok Bot) batch (null when unreported/stale) plus a pending Mac prompt.
 * Unknown is never zero: with no batch report and no Mac prompt the total stays null ("Not reported").
 */
export function needsTotal(state, nowMs) {
  return combineNeeds(waitingFrom(state), macApproval(state && state.agents, nowMs));
}

/** The one rule for the total: batch count (null = unreported) plus 1 for a pending Mac prompt; null when neither. */
export function combineNeeds(batch, mac) {
  const m = mac === 'pending' ? 1 : 0;
  if (batch == null) return m ? m : null;
  return batch + m;
}

/** The Mac prompt's line for the toast / notification, or null. */
export function macAlertText(agents) {
  const a = agents && agents.local;
  return isEricAsk(a) ? a.job.trim().replace(/^ERIC:\s*/, '') : null;
}
