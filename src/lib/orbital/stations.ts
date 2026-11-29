/**
 * Orbital stations derived from GitHub, with no new secret (Release Bay, 2026-11-29).
 *
 * Every agent commit ends with a `Claude-Session: https://claude.ai/code/session_…` trailer. A station is the agent whose
 * session id that is. Its state comes from what it actually pushed, never a guess:
 *   working   a commit by that session in the last 30 minutes (on an open PR head or on main)
 *   idle      commits seen, none in the last 30 minutes
 *   (absent)  nothing seen: the board shows "No report", never a fake state
 * Session ids are already public in this repo's commit trailers; the map matches by suffix.
 */

export const WORKING_WINDOW_MS = 30 * 60_000;

/** session-id suffix → Orbital station key (UnifiedSidebar-independent; the scene's ALL_AGENTS keys). */
export const STATION_SESSIONS: Array<{ suffix: string; station: string }> = [
  { suffix: 'NuqwaepqY8qWMfD', station: 'agent1' },
  { suffix: 'pYAxtCYr9AoudZV2B', station: 'agent2' },
  { suffix: 'oH84K5CvVDmh4nGdb', station: 'agent3' },
  { suffix: 'qedgD9Myss8qee4sU', station: 'design' },
  { suffix: 'megHoEvAevt9xb1bj', station: 'reviewerA' },
  { suffix: 'nsKauW87kowzrBnoR', station: 'reviewerB' },
  { suffix: 'qvmHQzcFG57Ryi4uW', station: 'agent4' }, // Release Bay
];

/** The LAST Claude-Session trailer in a commit message, or null. */
export function sessionFromMessage(message: string): string | null {
  const all = [...message.matchAll(/Claude-Session:\s*https:\/\/claude\.ai\/code\/(session_[A-Za-z0-9]+)/g)];
  return all.length ? all[all.length - 1]![1]! : null;
}

export function stationForSession(session: string | null): string | null {
  if (!session) return null;
  return STATION_SESSIONS.find((s) => session.endsWith(s.suffix))?.station ?? null;
}

export interface HeadCommit { pr: number; title: string; session: string | null; committedAt: string }
export interface MainCommit { session: string | null; committedAt: string; subject: string }
export interface DerivedStation { state: 'working' | 'idle'; job: string; updated: string; prs: number[]; source: 'github' }

export function deriveStations(heads: HeadCommit[], mainCommits: MainCommit[], nowMs: number): Record<string, DerivedStation> {
  const acc = new Map<string, { last: number; prs: Array<{ pr: number; title: string; at: number }>; lastSubject: string | null }>();
  const get = (st: string) => { let v = acc.get(st); if (!v) { v = { last: 0, prs: [], lastSubject: null }; acc.set(st, v); } return v; };
  for (const h of heads) {
    const st = stationForSession(h.session);
    const t = Date.parse(h.committedAt);
    if (!st || !Number.isFinite(t)) continue;
    const v = get(st);
    v.prs.push({ pr: h.pr, title: h.title, at: t });
    if (t > v.last) v.last = t;
  }
  for (const c of mainCommits) {
    const st = stationForSession(c.session);
    const t = Date.parse(c.committedAt);
    if (!st || !Number.isFinite(t)) continue;
    const v = get(st);
    if (t > v.last) { v.last = t; v.lastSubject = c.subject; }
  }
  const out: Record<string, DerivedStation> = {};
  for (const [st, v] of acc) {
    const prs = v.prs.sort((a, b) => b.at - a.at);
    const job = prs.length ? `#${prs[0]!.pr} ${prs[0]!.title}${prs.length > 1 ? ` (+${prs.length - 1} more open)` : ''}` : v.lastSubject ? `Shipped: ${v.lastSubject}` : 'Commits seen';
    out[st] = { state: nowMs - v.last <= WORKING_WINDOW_MS ? 'working' : 'idle', job: job.slice(0, 200), updated: new Date(v.last).toISOString(), prs: prs.map((p) => p.pr), source: 'github' };
  }
  return out;
}
