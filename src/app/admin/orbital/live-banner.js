/**
 * Orbital "went live" banner: which merges to announce, and what the banner says.
 *
 * A PR is announced AT MOST ONCE per page, and only when BOTH hold:
 *   - it merged after this page's first snapshot (merged_at > page start), so an old merge is never news;
 *   - on this snapshot its merge is in production (in_prod === true) and it was not on the previous snapshot.
 * A PR that drops out of the 24 h merged window and comes back, or whose in_prod flips from unknown (a failed compare)
 * to true, is NOT a new transition by itself. That re-admission is what announced #2705 hours after it went live.
 *
 * "Merged · going live…" (amber) is announced once when a fresh merge is seen with in_prod === false.
 * The board does not know about failed live checks or rollbacks, so it never shows a red banner it cannot back.
 * Plain JS (imported by orbital-scene.js) so the unit tests exercise the exact code the page runs.
 */

export function newSeen() {
  return { primed: false, liveNow: new Set(), announcedLive: new Set(), announcedMerged: new Set() };
}

/** Compare a merged-PR snapshot with what this page has seen. Mutates `seen`; returns the events to announce. */
export function diffMerged(seen, merged, pageStartMs) {
  const list = Array.isArray(merged) ? merged : [];
  const events = [];
  for (const m of list) {
    const n = m && m.number;
    if (typeof n !== 'number') continue;
    if (!seen.primed) { // the first snapshot only records, whatever it holds
      seen.announcedMerged.add(n);
      if (m.in_prod === true) seen.announcedLive.add(n);
      continue;
    }
    const fresh = Date.parse(m.merged_at || '') > pageStartMs;
    if (!fresh) continue;
    if (m.in_prod === true) {
      if (!seen.liveNow.has(n) && !seen.announcedLive.has(n)) events.push({ kind: 'live', number: n, title: String(m.title || '') });
      seen.announcedLive.add(n); seen.announcedMerged.add(n);
    } else if (m.in_prod === false && !seen.announcedMerged.has(n)) {
      events.push({ kind: 'merged', number: n, title: String(m.title || '') });
      seen.announcedMerged.add(n);
    }
  }
  seen.liveNow = new Set(list.filter((m) => m && m.in_prod === true).map((m) => m.number));
  seen.primed = true;
  return events;
}

const clip = (s, max) => (s.length > max ? s.slice(0, max - 1).trimEnd() + '…' : s);

/** "4:36 PM" in the viewer's time zone (or `timeZone` for tests). */
export function clock(date, timeZone) {
  return date.toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit', ...(timeZone ? { timeZone } : {}) });
}

/** Banner content for one event. */
export function bannerFor(ev, date, timeZone) {
  const what = `#${ev.number} ${clip(ev.title.trim(), 60)}`.trim();
  const at = clock(date, timeZone);
  return ev.kind === 'live'
    ? { tone: 'live', line1: `\u{1F680} Live · ${what}`, line2: `live on getmindy.ai · ${at}`, href: `https://github.com/ecoffie/market-assassin/pull/${ev.number}` }
    : { tone: 'merged', line1: `Merged · going live… · ${what}`, line2: `waiting for production · ${at}`, href: `https://github.com/ecoffie/market-assassin/pull/${ev.number}` };
}

export const BANNER_MS = 8000;

/** One banner at a time; the rest wait in order. */
export function makeQueue(show, hide, setTimer) {
  const q = [];
  let busy = false;
  const next = () => {
    if (busy || !q.length) return;
    busy = true;
    show(q.shift());
    setTimer(() => { hide(); busy = false; next(); }, BANNER_MS);
  };
  return { push(b) { q.push(b); next(); }, get size() { return q.length + (busy ? 1 : 0); } };
}

/** Tooltip for the shipped-today count: the server's definition, stated. */
export const SHIPPED_TODAY_DEF = 'PRs merged into main today (ET): since midnight America/New_York, from GitHub search. Merge commits and squash landings both count; other branches do not.';
