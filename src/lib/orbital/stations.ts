/**
 * Orbital stations derived from GitHub, with no new secret (Release Bay, 2026-11-29).
 *
 * Every agent commit ends with a `Claude-Session: https://claude.ai/code/session_…` trailer. A station is the agent whose
 * session id that is. Its state comes from what it actually pushed, never a guess:
 *   working   a commit by that session in the last 30 minutes (on an open PR head or on main)
 *   idle      commits seen, none in the last 30 minutes
 *   (absent)  nothing seen: the board shows "No report", never a fake state
 * Session ids are already public in this repo's commit trailers; the map matches the full id.
 */

export const WORKING_WINDOW_MS = 30 * 60_000;

/** Full session id → Orbital station key (the scene's ALL_AGENTS keys). Matched on the FULL id. */
export const STATION_SESSIONS: Array<{ session: string; station: string }> = [
  { session: 'session_01Ca6bgnNu3nwaepqY8qWMfD', station: 'agent1' },
  { session: 'session_01Ca6bgpYAxtCYr9AoudZV2B', station: 'agent2' },
  { session: 'session_01Ca6bgoH84K5CvVDmh4nGdb', station: 'agent3' },
  { session: 'session_01Ca6bgqedgD9Myss8qee4sU', station: 'design' },
  { session: 'session_01Ca6bgmegHoEvAevt9xb1bj', station: 'reviewerA' },
  { session: 'session_01Ca6bgnsKauW87kowzrBnoR', station: 'reviewerB' },
  { session: 'session_01Ca6bgps1YYWPpY6xsT5xKF', station: 'watcher' },
  { session: 'session_01Ca6bgpxBqSDXF2pzSYteyU', station: 'agent4' }, // Release Bay (moved 2026-12-03; was session_01Ca6bgqvmHQzcFG57Ryi4uW)
  { session: 'session_01Ca6bgnN7AvPkPDS8wzaeac', station: 'local' },   // Claude Local
];

/**
 * Display names. Keys stay the scene's station ids (ships, slots, and motion are unchanged).
 * Max occupies the reviewer ships and the bay. The one remaining support ship is MRR.
 * datacore is the Data Core builder (agent3): a second spare ship would be a new spacecraft.
 */
export const STATION_LABELS: Record<string, string> = {
  agent1: 'Ask Mindy',
  agent2: 'Mindy App',
  agent3: 'Data Core',
  design: 'Design & Output',
  local: 'Claude Local',
  watcher: 'MRR',
  reviewerA: 'Max (Grok Bot)',
  reviewerB: 'Max (Grok Bot)',
  agent4: 'Max (Grok Bot)',
  /** Codex posts its verdict on the review dock. The dock key stays `review`. */
  review: 'Codex',
};

/** Shown only when STATION_LABELS has no owner for that key. Do not invent a name. */
export const GENERIC_STATION_LABELS: Record<string, string> = {
  agent1: 'Agent 1',
  agent2: 'Agent 2',
  agent3: 'Agent 3',
  local: 'Claude Local',
  watcher: 'Watcher',
  reviewerA: 'Reviewer A',
  reviewerB: 'Reviewer B',
  agent4: 'Release Bay',
  review: 'Review Dock',
};

/** Known owner or workstream from the station map. An unmapped key keeps its generic label. */
export function stationDisplayName(id: string): string {
  return STATION_LABELS[id] || GENERIC_STATION_LABELS[id] || id;
}
export const STATION_CHIPS: Record<string, string> = {
  agent1: 'Ask', agent2: 'App', agent3: 'Data', design: 'D&O', local: 'Local', watcher: 'MRR', reviewerA: 'Max', reviewerB: 'Max', agent4: 'Max',
};

/** User-facing name of the release channel. The station key stays `agent4`. The stored writer actor does not change. */
export const CHANNEL_LABEL = 'Max (Grok Bot)';

/** Stations whose work does not show up as commits: until the writer reports them, the board says so. */
export const NOT_ON_GITHUB = `Work not visible on GitHub \u2014 reported by ${CHANNEL_LABEL}`;
export const NON_COMMITTING_STATIONS: Record<string, string> = {
  reviewerA: NOT_ON_GITHUB,
  reviewerB: NOT_ON_GITHUB,
  watcher: NOT_ON_GITHUB,
  local: NOT_ON_GITHUB,
  agent4: NOT_ON_GITHUB,
};

/** Reviewer stations show only status rows. Max posts those with the writer token; commit trailers are not their HUD. */
export const STATUS_ONLY_STATIONS = new Set(['reviewerA', 'reviewerB']);

/** The LAST Claude-Session trailer in a commit message, or null. */
export function sessionFromMessage(message: string): string | null {
  const all = [...message.matchAll(/Claude-Session:\s*https:\/\/claude\.ai\/code\/(session_[A-Za-z0-9]+)/g)];
  return all.length ? all[all.length - 1]![1]! : null;
}

export function stationForSession(session: string | null): string | null {
  if (!session) return null;
  return STATION_SESSIONS.find((s) => s.session === session)?.station ?? null;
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
