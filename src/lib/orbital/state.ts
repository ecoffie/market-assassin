/**
 * Mindy Orbital state (admin-only ops view, /admin/orbital). Pure logic: the shape the client scene reads, the
 * in-production rule, unknown-is-never-zero, and email stripping. Server-side gathering is in ./sources.ts.
 *
 * Rules:
 *   - A missing table or a failed read is `unavailable` with a reason, never 0 or an empty list that reads as zero.
 *   - in_prod is true only when GitHub says the merge commit is an ancestor of (or equal to) the production build SHA;
 *     a failed comparison is null (unknown), never false.
 *   - Agent job text is internal ops text, but anything email-shaped is removed on write AND on read.
 *   - Rows written with the writer token (actor `release-bay-writer`, unchanged) carry source 'channel': the board
 *     labels them "reported via Max (Grok Bot), not verified" (the token is shared by every session in its environment).
 *   - orbital_status is NEVER approval evidence: any admin-auth holder can write it. There is no `approved` field: the
 *     board shows "waiting for Eric's approval in your chat with Max (Grok Bot)" plus the text to paste. Nothing in
 *     the release tooling (scripts/release/*, src/lib/release/*) reads this table; a test enforces that.
 */

import { CHANNEL_LABEL, NON_COMMITTING_STATIONS } from './stations';
import { WRITER_ACTOR } from './writer-token';

export type Unavailable = { unavailable: true; reason: string };
export const unavailable = (reason: string): Unavailable => ({ unavailable: true, reason });
export const isUnavailable = (x: unknown): x is Unavailable => !!x && typeof x === 'object' && (x as Unavailable).unavailable === true;

const EMAIL = /[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+(\.[A-Za-z0-9-]+)*\.[A-Za-z]{2,}/g;
/** Replace anything email-shaped with "[email removed]". */
export function stripEmails(s: string): string {
  return s.replace(EMAIL, '[email removed]');
}

/**
 * Optional display name on an agent status write. Tags, emails and control characters are removed.
 * Empty after that is omitted, so the board keeps its default label (Max (Grok Bot), Max: Reviewer A, …).
 */
export function sanitizeAgentName(v: unknown): string | null {
  if (typeof v !== 'string') return null;
  const cleaned = stripEmails(v.replace(/<[^>]*>/g, ' '))
    .replace(/[\u0000-\u001f\u007f]/g, ' ')
    .replace(/[<>"'`\\]/g, '')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 60);
  if (!/[A-Za-z0-9]/.test(cleaned)) return null;
  return cleaned;
}

const CLAUDE_CHAT = /^https:\/\/claude\.ai\/[A-Za-z0-9._~:/?#\[\]@!$&'()*+,;=%-]*$/;
const GROK_CHAT = /^grokbot:\/\/app\/v1\/agent\?id=[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$/;

/**
 * ORBITAL_RELEASE_CHAT_URL, or null when it is unset or not on the allowlist.
 * `https://claude.ai/<path>` stays valid. A Grok Bot deep link is
 * `grokbot://app/v1/agent?id=<uuid>` with that single query parameter.
 * javascript:, data:, file:, and any other scheme are refused.
 */
export function allowedReleaseChatUrl(raw: string | null | undefined): string | null {
  if (typeof raw !== 'string' || raw.length === 0 || raw.length > 500) return null;
  if (/[\s\u0000-\u001f\u007f\\<>"`]/.test(raw)) return null;
  if (/%00|%0a|%0d|%09/i.test(raw)) return null;
  if (/javascript:|data:|vbscript:|file:/i.test(raw)) return null;
  if (GROK_CHAT.test(raw)) {
    try {
      const u = new URL(raw);
      if (u.protocol !== 'grokbot:' || u.hostname !== 'app' || u.pathname !== '/v1/agent') return null;
      if (u.username || u.password || u.hash) return null;
      const keys = [...u.searchParams.keys()];
      if (keys.length !== 1 || keys[0] !== 'id') return null;
      return raw;
    } catch {
      return null;
    }
  }
  if (!CLAUDE_CHAT.test(raw)) return null;
  try {
    const u = new URL(raw);
    if (u.protocol !== 'https:' || u.hostname !== 'claude.ai') return null;
    if (u.username || u.password) return null;
    return raw;
  } catch {
    return null;
  }
}
function stripDeep<T>(v: T): T {
  if (typeof v === 'string') return stripEmails(v) as unknown as T;
  if (Array.isArray(v)) return v.map(stripDeep) as unknown as T;
  if (v && typeof v === 'object') return Object.fromEntries(Object.entries(v as Record<string, unknown>).map(([k, x]) => [k, stripDeep(x)])) as T;
  return v;
}

// ── status writes (POST /api/admin/orbital/status) ─────────────────────────────────────────────────────────────────
export const AGENT_KEYS = ['agent1', 'agent2', 'agent3', 'agent4', 'design', 'local', 'watcher', 'reviewerA', 'reviewerB'] as const;
export const AGENT_STATES = ['working', 'waiting', 'blocked', 'idle'] as const;
export const ITEM_PHASES = ['queue', 'building', 'checks', 'review', 'eric', 'release', 'live', 'changes'] as const;

export interface StatusRow { key: string; kind: 'agent' | 'item' | 'batch'; state: string | null; job: string | null; data: Record<string, unknown>; updated_at: string; updated_by: string | null }

const str = (v: unknown, max: number): string | null => (typeof v === 'string' && v.trim() ? stripEmails(v.trim()).slice(0, max) : null);

/** Validate and normalise one status write. Never trusts kind/key combinations it does not know. */
export function validateStatusWrite(body: unknown, nowIso: string, actor: string): { ok: true; row: StatusRow } | { ok: false; error: string } {
  if (!body || typeof body !== 'object') return { ok: false, error: 'body must be an object' };
  const b = body as Record<string, unknown>;
  const by = actor.includes('@') ? 'admin' : actor; // never store an email as the writer
  if (b.kind === 'agent') {
    if (!AGENT_KEYS.includes(b.agent as (typeof AGENT_KEYS)[number])) return { ok: false, error: `agent must be one of ${AGENT_KEYS.join(', ')}` };
    if (!AGENT_STATES.includes(b.state as (typeof AGENT_STATES)[number])) return { ok: false, error: `state must be one of ${AGENT_STATES.join(', ')}` };
    const name = sanitizeAgentName(b.name);
    return { ok: true, row: { key: `agent:${b.agent}`, kind: 'agent', state: b.state as string, job: str(b.job, 500), data: name ? { name } : {}, updated_at: nowIso, updated_by: by } };
  }
  if (b.kind === 'item') {
    const id = typeof b.id === 'string' && /^[a-z0-9][a-z0-9._-]{0,63}$/i.test(b.id) ? b.id : null;
    if (!id) return { ok: false, error: 'item id must be 1-64 chars of [a-z0-9._-]' };
    if (!ITEM_PHASES.includes(b.phase as (typeof ITEM_PHASES)[number])) return { ok: false, error: `phase must be one of ${ITEM_PHASES.join(', ')}` };
    const pr = typeof b.pr === 'string' && /^#\d{1,6}$/.test(b.pr) ? b.pr : null;
    const agent = AGENT_KEYS.includes(b.agent as (typeof AGENT_KEYS)[number]) ? (b.agent as string) : null;
    // `approve` means "needs Eric's approval" (show the paste text), never "approved"
    const data = { pr, title: str(b.title, 200), agent, why: str(b.why, 300), say: str(b.say, 300), next: str(b.next, 300), approve: b.approve === true };
    return { ok: true, row: { key: `item:${id}`, kind: 'item', state: b.phase as string, job: str(b.title, 200), data, updated_at: nowIso, updated_by: by } };
  }
  if (b.kind === 'batch') {
    const items = Array.isArray(b.items) ? b.items.slice(0, 30).map((x) => ({ pr: typeof (x as { pr?: unknown })?.pr === 'string' && /^#\d{1,6}$/.test((x as { pr: string }).pr) ? (x as { pr: string }).pr : null, note: str((x as { note?: unknown })?.note, 200) })).filter((x) => x.pr) : [];
    // no `approved`: a writable field must never make the board say "approved" (Reviewer B S1). Always pending.
    return { ok: true, row: { key: 'batch', kind: 'batch', state: 'pending', job: str(b.title, 200), data: { items, say: str(b.say, 300) }, updated_at: nowIso, updated_by: by } };
  }
  if (b.kind === 'delete_item') {
    const id = typeof b.id === 'string' && /^[a-z0-9][a-z0-9._-]{0,63}$/i.test(b.id) ? b.id : null;
    if (!id) return { ok: false, error: 'item id must be 1-64 chars of [a-z0-9._-]' };
    return { ok: true, row: { key: `item:${id}`, kind: 'item', state: null, job: null, data: { delete: true }, updated_at: nowIso, updated_by: by } };
  }
  return { ok: false, error: 'kind must be agent, item, batch or delete_item' };
}

// ── in production ─────────────────────────────────────────────────────────────────────────────────────────────────
/**
 * GitHub compare `<merge>...<prod>`: 'ahead' or 'identical' means prod contains the merge. 'behind' / 'diverged'
 * means it does not. Anything else (error, missing prod SHA) is unknown.
 */
export function inProdFromCompare(status: string | null | undefined): boolean | null {
  if (status === 'ahead' || status === 'identical') return true;
  if (status === 'behind' || status === 'diverged') return false;
  return null;
}

/**
 * in_prod from ONE compare `<prod>...main`: 'identical'/'behind' → prod contains every merge; 'ahead' with the full
 * list of commits main has beyond prod → a merge in that list is not live yet, any other is; anything else (diverged,
 * a truncated list, a failed compare) is unknown.
 */
export function inProdFromProdCompare(status: string | null, notLive: Set<string> | null, mergeSha: string): boolean | null {
  if (status === 'identical' || status === 'behind') return true;
  if (status === 'ahead' && notLive) return !notLive.has(mergeSha);
  return null;
}

/** An open PR's phase from GitHub alone. Unknown verify is said so, never guessed. */
export function openPrPhase(p: OpenPr, mode: 'token' | 'anonymous'): { phase: 'checks' | 'review' | 'queue'; why: string | null } {
  if (p.verify === 'success') return { phase: 'review', why: `verify green; approval is tracked with ${CHANNEL_LABEL}` };
  if (p.verify === 'failure') return { phase: 'checks', why: 'verify failed' };
  if (p.verify === 'pending') return { phase: 'checks', why: 'verify running' };
  if (p.verify === 'missing') return { phase: 'queue', why: 'no verify run yet' };
  return { phase: 'queue', why: mode === 'anonymous' ? 'verify not read (anonymous GitHub mode)' : 'verify unknown' };
}

// ── the assembled state ───────────────────────────────────────────────────────────────────────────────────────────
export interface OpenPr { number: number; title: string; draft: boolean; head_sha: string; verify: 'success' | 'failure' | 'pending' | 'missing' | 'unknown'; updated_at: string }
export interface MergedPr { number: number; title: string; merged_at: string; merge_sha: string; in_prod: boolean | null }
export interface CronSummary { runs: number; failures: number; by_job: Array<{ job: string; failures: number; last_error_at: string }> }
export interface CredHealth { status: string; at: string; http_status: number | null }
/** PRs shipped to main (same counting rules as scripts/ops/process-benchmarks.ts). Each value or unavailable. */
export interface Shipped { today: number | Unavailable; d7: number | Unavailable; d30: number | Unavailable; reverts_30d: number | Unavailable; today_starts_at: string }

/** Midnight in America/New_York for the given instant, as an ISO string with its UTC offset (DST-correct). */
export function nyDayStart(nowMs: number): string {
  const parts = Object.fromEntries(new Intl.DateTimeFormat('en-US', { timeZone: 'America/New_York', year: 'numeric', month: '2-digit', day: '2-digit', timeZoneName: 'longOffset' }).formatToParts(new Date(nowMs)).map((p) => [p.type, p.value]));
  const offset = /GMT([+-]\d{2}:\d{2})/.exec(parts.timeZoneName ?? '')?.[1] ?? '-05:00';
  return `${parts.year}-${parts.month}-${parts.day}T00:00:00${offset}`;
}

export interface Gathered {
  now: string;
  prodSha: string | null;
  open: OpenPr[] | Unavailable;
  merged: MergedPr[] | Unavailable;
  cron: CronSummary | Unavailable;
  credentialHealth: CredHealth | null | Unavailable;
  openIncidents: number | Unavailable;
  alertFires24h: number | Unavailable;
  status: StatusRow[] | Unavailable;
  releaseChatUrl: string | null;
  shipped: Shipped | Unavailable;
  /** How GitHub was read: with a server token (full detail) or anonymously (rate-limited: no per-PR verify). */
  githubMode: 'token' | 'anonymous';
  /** Stations derived from commit trailers (./stations.ts), or unavailable. */
  githubStations?: Record<string, { state: string; job: string; updated: string; prs: number[]; source: 'github' }> | Unavailable;
  /** Open PR number → station, from its head commit's Claude-Session trailer (where it was read). */
  prStation?: Record<number, string>;
}

export interface OrbitalState {
  generated_at: string;
  gh: { ok: boolean; error?: string; checked_at: string; prod_sha: string | null; prod_checked_at: string | null; prod_error?: string; open: OpenPr[]; merged: MergedPr[] };
  agents: Record<string, { name?: string; state: string | null; job: string | null; updated: string; source?: 'github' | 'status' | 'channel' }>;
  items: Array<{ id: string; phase: string; pr: string | null; title: string | null; agent: string | null; station?: string | null; why: string | null; say: string | null; next: string | null; approve: boolean; moved: string; source?: 'github' | 'status' | 'channel' }>;
  /**
   * True only when the writer keeps a batch row in orbital_status (its heartbeat). Until then the board says
   * "Not reported to Orbital yet: approvals are in your chat with Max (Grok Bot)" for Needs you, Desk and the approval plaque, never 0.
   */
  needs_you_reported: boolean;
  batch: { items: Array<{ pr: string; note: string | null }>; approved: false; say: string | null; title: string | null; updated: string } | null;
  events: Array<{ at: string; text: string; type: string }>;
  shipped: Shipped | Unavailable;
  github_mode: 'token' | 'anonymous';
  ops: { cron: CronSummary | Unavailable; credential_health: CredHealth | null | Unavailable; open_incidents: number | Unavailable; alert_fires_24h: number | Unavailable; status_board: 'ok' | Unavailable };
  release_chat_url: string | null;
}

export function buildState(g: Gathered): OrbitalState {
  const ghErr = isUnavailable(g.open) ? g.open.reason : isUnavailable(g.merged) ? g.merged.reason : undefined;
  const open = isUnavailable(g.open) ? [] : g.open;
  const merged = isUnavailable(g.merged) ? [] : g.merged;
  const rows = isUnavailable(g.status) ? [] : g.status;

  const agents: OrbitalState['agents'] = {};
  // GitHub-derived stations first; a status row (POST /api/admin/orbital/status) wins when it is newer.
  if (g.githubStations && !isUnavailable(g.githubStations)) for (const [k, v] of Object.entries(g.githubStations)) agents[k] = { state: v.state, job: v.job, updated: v.updated, source: 'github' };
  for (const r of rows.filter((x) => x.kind === 'agent')) {
    const k = r.key.slice('agent:'.length);
    if (!agents[k] || Date.parse(r.updated_at) >= Date.parse(agents[k]!.updated)) {
      const name = sanitizeAgentName((r.data as { name?: unknown } | null)?.name);
      agents[k] = { ...(name ? { name } : {}), state: r.state, job: r.job, updated: r.updated_at, source: r.updated_by === WRITER_ACTOR ? 'channel' : 'status' };
    }
  }
  // Stations whose work is not commits (reviewers, Watcher, Claude Local, Max): say so when nothing else reported
  // them (status stays unknown), never blank and never an invented state.
  for (const [k, why] of Object.entries(NON_COMMITTING_STATIONS)) if (!agents[k]) agents[k] = { state: null, job: why, updated: g.now, source: 'github' };
  const statusItems: OrbitalState['items'] = rows.filter((x) => x.kind === 'item').map((r) => {
    const d = r.data as Record<string, unknown>;
    return { id: r.key.slice('item:'.length), phase: r.state ?? 'queue', pr: (d.pr as string) ?? null, title: (d.title as string) ?? r.job, agent: (d.agent as string) ?? null, station: (d.agent as string) ?? null, why: r.updated_by === WRITER_ACTOR ? `Reported via ${CHANNEL_LABEL}, not verified. ${(d.why as string) ?? ''}`.trim() : ((d.why as string) ?? null), say: (d.say as string) ?? null, next: (d.next as string) ?? null, approve: d.approve === true, moved: r.updated_at, source: r.updated_by === WRITER_ACTOR ? ('channel' as const) : ('status' as const) };
  });
  // The work queue from GitHub (no writer needed). A status item for the same PR wins. Never invents "approved":
  // GitHub alone cannot know an approval, so a green PR is "review", not "eric".
  const seen = new Set(statusItems.map((i) => i.pr).filter(Boolean));
  const ghItems: OrbitalState['items'] = [];
  for (const p of open) {
    if (seen.has(`#${p.number}`)) continue;
    const { phase, why } = openPrPhase(p, g.githubMode);
    ghItems.push({ id: `pr-${p.number}`, phase, pr: `#${p.number}`, title: p.title, agent: null, station: g.prStation?.[p.number] ?? null, why, say: null, next: null, approve: false, moved: p.updated_at, source: 'github' });
  }
  for (const m of merged) {
    if (seen.has(`#${m.number}`)) continue;
    ghItems.push({ id: `pr-${m.number}`, phase: m.in_prod === true ? 'live' : 'release', pr: `#${m.number}`, title: m.title, agent: null, station: null, why: m.in_prod === null ? 'production containment unknown' : null, say: null, next: null, approve: false, moved: m.merged_at, source: 'github' });
  }
  const items = [...statusItems, ...ghItems];
  const b = rows.find((x) => x.kind === 'batch');
  const needsYouReported = !isUnavailable(g.status) && !!b && Date.parse(g.now) - Date.parse(b.updated_at) <= 24 * 3600_000;
  // approved is ALWAYS false here: orbital_status is never approval evidence (see the header)
  const batch = b ? { items: ((b.data as { items?: Array<{ pr: string; note: string | null }> }).items) ?? [], approved: false as const, say: ((b.data as { say?: string }).say) ?? null, title: b.job, updated: b.updated_at } : null;

  // the event log: what changed in the last 24 h, newest first (merges, production, cron failures)
  const events: OrbitalState['events'] = [];
  for (const m of merged) {
    events.push({ at: m.merged_at, text: `#${m.number} merged · ${m.title}`, type: 'review' });
    if (m.in_prod === true) events.push({ at: m.merged_at, text: `#${m.number} live in production`, type: 'deploy' });
  }
  if (!isUnavailable(g.cron)) for (const j of g.cron.by_job) events.push({ at: j.last_error_at, text: `cron ${j.job}: ${j.failures} failure${j.failures === 1 ? '' : 's'} in 24 h`, type: 'blocked' });
  events.sort((x, y) => y.at.localeCompare(x.at));

  return stripDeep({
    generated_at: g.now,
    gh: { ok: !ghErr, ...(ghErr ? { error: ghErr } : {}), checked_at: g.now, prod_sha: g.prodSha, prod_checked_at: g.prodSha ? g.now : null, ...(g.prodSha ? {} : { prod_error: 'production build SHA unavailable' }), open, merged },
    agents,
    items,
    batch,
    events: events.slice(0, 120),
    shipped: g.shipped,
    needs_you_reported: needsYouReported,
    github_mode: g.githubMode,
    ops: { cron: g.cron, credential_health: g.credentialHealth, open_incidents: g.openIncidents, alert_fires_24h: g.alertFires24h, status_board: isUnavailable(g.status) ? g.status : 'ok' },
    release_chat_url: g.releaseChatUrl,
  });
}
