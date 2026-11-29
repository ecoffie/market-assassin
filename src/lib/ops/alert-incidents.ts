/**
 * Ops alert policy: every paging alert opens an incident that ends in a fix (Eric, 2026-11-29; design in
 * tasks/ops-alert-policy-2026-11-29.md). Built on ops_incidents — the cron watchdog's incident table — with source
 * 'ops-alert', and on the same atomic store primitives (insertIfAbsent / compareAndSet).
 *
 *   raiseAlert(condition)   the check found a problem. Opens the incident keyed by condition, or updates the open one
 *                           (observations++, never a second incident). Posts ONLY when severity is 'page' and the
 *                           incident opened, reopened, or materially changed (signature). Unchanged = silent; it is
 *                           in the daily digest instead.
 *   recoverAlert(key)       the check passed. Closes the open incident (resolution 'fix_pr' when a fix PR is linked,
 *                           else 'self_recovered') and posts ONE "recovered" message if it had paged.
 *
 * Severity: 'page' = Slack now · 'digest' = daily digest only (known conditions such as the DoD ~90-day publication
 * lag never page) · 'log' = recorded only. Every condition carries `todo` — what to do — and an owner workstream.
 * Repeat offenders: 3+ openings in 7 days with no fix PR = "needs a permanent fix", shown in every digest until a fix
 * PR is linked (scripts/ops/incident.ts fix <key> <pr-url>).
 *
 * One incident per condition: a cron job that raises here and ALSO fails its run puts OPS_INCIDENT_MARKER at the
 * start of its reportCronOutcome note; the dispatcher watchdog then leaves that failure to this incident instead of
 * opening a second `failing:<job>` one.
 */
import type { IncidentStore } from '@/lib/cron/watchdog-incidents';

/** An incident could not be recorded or its post claimed: the caller must fall back to a plain alert, no marker. */
export class IncidentWriteError extends Error {}

export const OPS_SOURCE = 'ops-alert';
export const OPS_INCIDENT_MARKER = '[ops-incident]';
export const REPEAT_WINDOW_DAYS = 7;
export const REPEAT_THRESHOLD = 3;
const FIRED_AT_KEEP = 20;

export type Severity = 'page' | 'digest' | 'log';

export interface AlertCondition {
  /** Stable condition key, e.g. 'credential:SAM_API_KEY'. The incident key is `ops:<key>`. */
  key: string;
  /** Alert type, e.g. 'credential_rejected'. */
  type: string;
  /** Owner workstream, e.g. 'data-core', 'platform', 'ask-mindy'. */
  owner: string;
  severity: Severity;
  /** What is wrong, one line. */
  title: string;
  /** What to do — required: an alert that cannot say what to do is not ready to page. */
  todo: string;
  detail?: string;
  /** Material identity; a change while open re-notifies. Defaults to the title. Never put counters or ages here. */
  signature?: string;
}

/** ops_incidents row as this module reads/writes it (base columns + the 20261129 lifecycle columns). */
export interface OpsIncidentRow {
  incident_key: string;
  source: string;
  kind: string;
  job_name: string | null;
  status: 'open' | 'acknowledged' | 'resolved';
  signature: string | null;
  processing_counts: Record<string, number>;
  notified_counts: Record<string, number>;
  suppression_counts: Record<string, number>;
  last_detail: string | null;
  opened_at: string;
  last_seen_at: string;
  resolved_at: string | null;
  observations: number;
  last_notified_at: string | null;
  last_notified_event: string | null;
  notify_pending: string | null;
  notify_attempts: number;
  version: number;
  alert_type?: string | null;
  severity?: Severity | null;
  owner_workstream?: string | null;
  todo?: string | null;
  acknowledged_at?: string | null;
  fix_pr?: string | null;
  resolution?: 'fix_pr' | 'self_recovered' | null;
  fired_at?: string[] | null;
}

export type SendFn = (msg: { subject: string; html: string; alertKey: string; incidentKey: string }) => Promise<{ ok: boolean }>;

export interface OpsDeps {
  store: IncidentStore;
  send: SendFn;
  now: Date;
}

export type RaiseEvent = 'opened' | 'reopened' | 'changed' | 'seen';
export interface RaiseResult { event: RaiseEvent; notified: boolean; needsPermanentFix: boolean; incidentKey: string }

export const incidentKey = (key: string) => `ops:${key}`;

// The shared store is typed for the watchdog row; this module's rows are a superset of it.
type AnyStore = {
  list(source: string): Promise<OpsIncidentRow[]>;
  insertIfAbsent(row: OpsIncidentRow): Promise<boolean>;
  compareAndSet(key: string, expectedVersion: number, patch: Partial<OpsIncidentRow>): Promise<boolean>;
};
const asStore = (s: IncidentStore) => s as unknown as AnyStore;

export function openingsInWindow(row: Pick<OpsIncidentRow, 'fired_at'>, now: Date, days = REPEAT_WINDOW_DAYS): number {
  const since = now.getTime() - days * 86_400_000;
  return (row.fired_at ?? []).filter((t) => Date.parse(t) >= since).length;
}

export function needsPermanentFix(row: Pick<OpsIncidentRow, 'fired_at' | 'fix_pr'>, now: Date): boolean {
  return !row.fix_pr && openingsInWindow(row, now) >= REPEAT_THRESHOLD;
}

const esc = (t: string) => t.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

function renderRaise(c: AlertCondition, event: Exclude<RaiseEvent, 'seen'>, row: OpsIncidentRow, now: Date): { subject: string; html: string } {
  const label = event === 'opened' ? 'New' : event === 'reopened' ? 'Back again' : 'Changed';
  const repeat = needsPermanentFix(row, now);
  const lines = [
    `<b>What's wrong:</b> ${esc(c.title)}`,
    ...(c.detail ? [esc(c.detail)] : []),
    `<b>What to do:</b> ${esc(c.todo)}`,
    `<b>Owner:</b> ${esc(c.owner)} · <b>Incident:</b> <code>${esc(row.incident_key)}</code>`,
    ...(repeat ? [`<b>Needs a permanent fix:</b> opened ${openingsInWindow(row, now)} times in ${REPEAT_WINDOW_DAYS} days. Link the fix PR: <code>npx tsx scripts/ops/incident.ts fix ${esc(row.incident_key)} &lt;pr-url&gt;</code>`] : []),
  ];
  return { subject: `${label}: ${c.title}`, html: lines.map((l) => `<p>${l}</p>`).join('') };
}

async function notify(deps: OpsDeps, row: OpsIncidentRow, msg: { subject: string; html: string }, event: string, alertKey: string): Promise<boolean> {
  const store = asStore(deps.store);
  // Claim the post first (notify_pending), so an overlapping run cannot post the same event; then post; then confirm.
  const claimed = await store.compareAndSet(row.incident_key, row.version, { notify_pending: event, notify_attempts: row.notify_attempts + 1, version: row.version + 1 });
  if (!claimed) throw new IncidentWriteError(`incident ${row.incident_key}: could not claim the ${event} notification`);
  let ok = false;
  try { ok = (await deps.send({ ...msg, alertKey, incidentKey: row.incident_key })).ok; } catch { ok = false; }
  if (ok) {
    await store.compareAndSet(row.incident_key, row.version + 1, {
      notify_pending: null, notify_attempts: 0, last_notified_at: deps.now.toISOString(), last_notified_event: event, version: row.version + 2,
    });
  }
  return ok;
}

/**
 * Raises the condition. THROWS IncidentWriteError when the incident could not be recorded (write rejected, store
 * missing columns before the lifecycle migration, or a lost write that a fresh re-read does not explain). Callers must
 * then fall back to a plain alert WITHOUT the watchdog marker — a failed incident write must never silence an alert.
 */
export async function raiseAlert(c: AlertCondition, deps: OpsDeps): Promise<RaiseResult> {
  if (!c.todo || c.todo.trim().length < 5) throw new Error(`alert ${c.key}: a paging condition must say what to do (todo)`);
  const store = asStore(deps.store);
  const key = incidentKey(c.key);
  const nowIso = deps.now.toISOString();
  const sig = c.signature ?? c.title;
  const meta = { alert_type: c.type, severity: c.severity, owner_workstream: c.owner, todo: c.todo, last_detail: c.title };

  let event: RaiseEvent | null = null;
  let row: OpsIncidentRow | null = null;
  // Two attempts: a write lost to a concurrent run (another observation, an ack/fix bump) is retried once against a
  // fresh read. A second loss is not explained by concurrency and throws.
  for (let attempt = 0; attempt < 2 && !row; attempt++) {
    const prev = (await store.list(OPS_SOURCE)).find((r) => r.incident_key === key) ?? null;
    if (!prev) {
      const fresh: OpsIncidentRow = {
        incident_key: key, source: OPS_SOURCE, kind: c.type, job_name: null, status: 'open', signature: sig,
        processing_counts: {}, notified_counts: {}, suppression_counts: {}, opened_at: nowIso, last_seen_at: nowIso,
        resolved_at: null, observations: 1, last_notified_at: null, last_notified_event: null, notify_pending: null,
        notify_attempts: 0, version: 0, acknowledged_at: null, fix_pr: null, resolution: null, fired_at: [nowIso], ...meta,
      };
      if (await store.insertIfAbsent(fresh)) { row = fresh; event = 'opened'; }
    } else if (prev.status === 'resolved') {
      // Reopened: the previous fix (if any) did not hold, so fix_pr is cleared and the repeat count applies again.
      const patch: Partial<OpsIncidentRow> = {
        ...meta, status: 'open', signature: sig, opened_at: nowIso, last_seen_at: nowIso, resolved_at: null, resolution: null,
        acknowledged_at: null, fix_pr: null, observations: 1, fired_at: [...(prev.fired_at ?? []), nowIso].slice(-FIRED_AT_KEEP),
        version: prev.version + 1,
      };
      if (await store.compareAndSet(key, prev.version, patch)) { row = { ...prev, ...patch } as OpsIncidentRow; event = 'reopened'; }
    } else {
      const patch: Partial<OpsIncidentRow> = { ...meta, signature: sig, last_seen_at: nowIso, observations: prev.observations + 1, version: prev.version + 1 };
      if (await store.compareAndSet(key, prev.version, patch)) { row = { ...prev, ...patch } as OpsIncidentRow; event = sig !== prev.signature ? 'changed' : 'seen'; }
    }
  }
  if (!row || !event) throw new IncidentWriteError(`incident ${key}: write not recorded after a re-read (store rejected it or the lifecycle migration is not applied)`);

  const repeat = needsPermanentFix(row, deps.now);
  // A post that was claimed but never confirmed (Slack failed) is retried on the next observation.
  const pending = event === 'seen' && row.notify_pending ? (row.notify_pending as Exclude<RaiseEvent, 'seen'>) : null;
  const toSend = event !== 'seen' ? event : pending;
  let notified = false;
  if (toSend && c.severity === 'page') notified = await notify(deps, row, renderRaise(c, toSend, row, deps.now), toSend, c.key);
  return { event, notified, needsPermanentFix: repeat, incidentKey: key };
}

export type RecoverResult = { recovered: boolean; notified: boolean; resolution: 'fix_pr' | 'self_recovered' | null };

export async function recoverAlert(conditionKey: string, deps: OpsDeps, prevRows?: OpsIncidentRow[]): Promise<RecoverResult> {
  const store = asStore(deps.store);
  const key = incidentKey(conditionKey);
  const prev = (prevRows ?? (await store.list(OPS_SOURCE))).find((r) => r.incident_key === key) ?? null;
  if (!prev || prev.status === 'resolved') return { recovered: false, notified: false, resolution: null };
  const nowIso = deps.now.toISOString();
  const resolution = prev.fix_pr ? 'fix_pr' : 'self_recovered';
  const patch: Partial<OpsIncidentRow> = { status: 'resolved', resolved_at: nowIso, last_seen_at: nowIso, resolution, notify_pending: null, version: prev.version + 1 };
  if (!(await store.compareAndSet(key, prev.version, patch))) return { recovered: false, notified: false, resolution: null };
  const row = { ...prev, ...patch } as OpsIncidentRow;
  let notified = false;
  // Only an incident that paged in THIS episode gets a recovery message (not a page from an earlier opening).
  if (prev.severity === 'page' && prev.last_notified_at && prev.last_notified_at >= prev.opened_at) {
    const hours = Math.max(0, Math.round((deps.now.getTime() - Date.parse(prev.opened_at)) / 3_600_000));
    // The incident is closed either way; a lost recovery-post claim only means no recovered message this time.
    notified = await notify(deps, row, {
      subject: `Recovered: ${prev.last_detail ?? conditionKey}`,
      html: `<p>The check passes again after ${hours}h. Resolution: ${resolution === 'fix_pr' ? `fix PR ${esc(prev.fix_pr ?? '')}` : 'self-recovered (no fix PR linked)'}.</p>`
        + `<p><b>Incident:</b> <code>${esc(key)}</code> closed.</p>`,
    }, 'recovered', conditionKey).catch(() => false);
  }
  return { recovered: true, notified, resolution };
}

/** For checks over a list (credentials, URLs): close every open incident under `prefix` whose key is not failing now. */
export async function recoverAbsent(prefix: string, failingKeys: Set<string>, deps: OpsDeps): Promise<string[]> {
  const rows = await asStore(deps.store).list(OPS_SOURCE);
  const closed: string[] = [];
  for (const r of rows) {
    if (r.status === 'resolved' || !r.incident_key.startsWith(incidentKey(prefix))) continue;
    const cond = r.incident_key.slice('ops:'.length);
    if (failingKeys.has(cond)) continue;
    if ((await recoverAlert(cond, deps, rows)).recovered) closed.push(cond);
  }
  return closed;
}

// ── Digest ────────────────────────────────────────────────────────────────────────────────────────────────────────

export interface FireRow { alert_key: string | null; ok: boolean; sent_at: string }

const ageText = (fromIso: string, now: Date) => {
  const h = Math.max(0, Math.round((now.getTime() - Date.parse(fromIso)) / 3_600_000));
  return h < 48 ? `${h}h` : `${Math.round(h / 24)}d`;
};

/**
 * The once-daily digest (all incident sources: ops alerts and the cron watchdog), plus the weekly summary on request.
 * Returns null when there is nothing to say on a non-weekly day (no open incident, no repeat offender, no recovery).
 */
export function renderDigest(rows: OpsIncidentRow[], fires: FireRow[], now: Date, weekly: boolean): { subject: string; html: string } | null {
  const open = rows.filter((r) => r.status !== 'resolved')
    .sort((a, b) => (a.severity === 'page' ? 0 : 1) - (b.severity === 'page' ? 0 : 1) || a.opened_at.localeCompare(b.opened_at));
  const repeat = rows.filter((r) => needsPermanentFix(r, now));
  const dayAgo = now.getTime() - 86_400_000;
  const recovered = rows.filter((r) => r.status === 'resolved' && r.resolved_at && Date.parse(r.resolved_at) >= dayAgo);
  if (!weekly && !open.length && !repeat.length && !recovered.length) return null;

  const line = (r: OpsIncidentRow) => {
    const tags = [r.owner_workstream ?? r.source, r.severity ?? 'page', r.status === 'acknowledged' ? 'acknowledged' : null].filter(Boolean).join(' · ');
    return `• <b>${esc(r.last_detail ?? r.incident_key)}</b> (${esc(tags)}) open ${ageText(r.opened_at, now)}, seen ${r.observations}×`
      + (r.todo ? `<br>  → ${esc(r.todo)}` : '') + (r.fix_pr ? `<br>  fix: ${esc(r.fix_pr)}` : '');
  };
  const parts: string[] = [];
  parts.push(`<p><b>Open incidents (${open.length})</b></p>` + (open.length ? `<p>${open.map(line).join('<br>')}</p>` : '<p>None.</p>'));
  if (repeat.length) {
    parts.push(`<p><b>Needs a permanent fix (${repeat.length})</b>: fired ${REPEAT_THRESHOLD}+ times in ${REPEAT_WINDOW_DAYS} days, no fix PR linked.</p><p>`
      + repeat.map((r) => `• ${esc(r.last_detail ?? r.incident_key)} (owner ${esc(r.owner_workstream ?? 'unassigned')}, ${openingsInWindow(r, now)}× in ${REPEAT_WINDOW_DAYS}d) <code>${esc(r.incident_key)}</code>`).join('<br>') + '</p>');
  }
  if (recovered.length) {
    parts.push(`<p><b>Recovered in the last 24h (${recovered.length})</b></p><p>`
      + recovered.map((r) => `• ${esc(r.last_detail ?? r.incident_key)} (${r.resolution === 'fix_pr' ? 'fix PR' : 'self-recovered'})`).join('<br>') + '</p>');
  }
  if (weekly) parts.push(renderWeekly(rows, fires, now));
  const subject = weekly
    ? `Ops weekly: ${open.length} open, ${repeat.length} need a permanent fix`
    : `Ops digest: ${open.length} open incident(s)${repeat.length ? `, ${repeat.length} need a permanent fix` : ''}`;
  return { subject, html: parts.join('') };
}

export function renderWeekly(rows: OpsIncidentRow[], fires: FireRow[], now: Date): string {
  const since = now.getTime() - 7 * 86_400_000;
  const inWeek = (t: string | null | undefined) => !!t && Date.parse(t) >= since;
  const weekFires = fires.filter((f) => inWeek(f.sent_at));
  const sent = weekFires.filter((f) => f.ok).length;
  const failed = weekFires.length - sent;
  const byKey = new Map<string, number>();
  for (const f of weekFires) if (f.ok) byKey.set(f.alert_key ?? '(no key)', (byKey.get(f.alert_key ?? '(no key)') ?? 0) + 1);
  const top = [...byKey.entries()].sort((a, b) => b[1] - a[1]).slice(0, 5);
  const opened = rows.filter((r) => inWeek(r.opened_at)).length;
  const closed = rows.filter((r) => r.status === 'resolved' && inWeek(r.resolved_at));
  const mttrH = closed.length
    ? Math.round(closed.reduce((n, r) => n + (Date.parse(r.resolved_at!) - Date.parse(r.opened_at)), 0) / closed.length / 3_600_000)
    : null;
  const fixed = closed.filter((r) => r.resolution === 'fix_pr');
  return `<p><b>Last 7 days</b></p><p>`
    + `• Alerts sent: ${sent}${failed ? ` (${failed} failed to deliver)` : ''}<br>`
    + (top.length ? `• Most frequent: ${top.map(([k, n]) => `${esc(k)} ×${n}`).join(', ')}<br>` : '')
    + `• Incidents opened: ${opened} · closed: ${closed.length}<br>`
    + `• Mean time to resolve: ${mttrH == null ? 'n/a (none closed)' : `${mttrH}h`}<br>`
    + `• Closed by a fix PR: ${fixed.length}${fixed.length ? ` (${fixed.map((r) => esc(r.last_detail ?? r.incident_key)).join(', ')})` : ''}`
    + `</p>`;
}
