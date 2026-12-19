/**
 * Ask Mindy human review (data-loop plan W4-1): the queue, the label write and the label export behind
 * /admin/ask-mindy-review. Route files stay thin; every rule lives here.
 *
 * Privacy (plan §1.3 item 3):
 *   - Only a named admin reviews: `reviewerAuth` accepts a Supabase session or a 2FA session (verifyAdminAuth, called
 *     without a password) and refuses any request that carries a password with 403, never comparing its value.
 *   - Eligibility is re-checked LIVE on every read, through the quality sample's own reader (`sampleEvidenceAnswers`):
 *     evidence stored, younger than EVIDENCE_RETENTION_DAYS, no private document read, no business-information tool,
 *     the turn ran in the owner's OWN workspace, and the owner is eligible NOW (evidenceEligibility: internal, listed
 *     test, free plan; paid / trial / Team seat / unknown plan are excluded). A purged message has no evidence, so it
 *     leaves the queue; its label rows are never touched here.
 *   - Owners appear only as `account_<n>` (per response). No address is ever returned or stored.
 *   - `reviewer_handle` is an opaque keyed hash of the reviewer's email (never the email, never contains '@').
 *   - The note is at most 500 characters and is REJECTED when it holds an email address, a phone number or a labelled
 *     UEI (the reviewer re-types it); the 30-day evidence purge nulls it later in any case.
 *   - Labels are validated against the ACTIVE taxonomy read from src/lib/evals/failure-taxonomy.ts, so freezing v1.0
 *     there changes no route file.
 */
import { createHmac } from 'node:crypto';
import type { NextRequest } from 'next/server';
import { verifyAdminAuth } from '@/lib/admin-identity';
import { EVIDENCE_RETENTION_DAYS, type PlanResolver } from '@/lib/chat/evidence-policy';
import { evidenceTruncated, sampleEvidenceAnswers, type MessageRow, type QueryResult, type Sample, type SampleDb } from './quality-sample';
import { ACTIVE_TAXONOMY_VERSION, validateLabel } from '@/lib/evals/failure-taxonomy';
import { LABEL_SOURCES, type LabelExportRow, type LabelSource } from '@/lib/evals/label-mine';
import { scrub } from '@/lib/evals/trace-mine';

const DAY_MS = 86_400_000;
export const NOTE_MAX_CHARS = 500;

// ── auth + reviewer identity ────────────────────────────────────────────────────────────────────────────────────────

export type ReviewerAuth = { ok: true; actorEmail: string } | { ok: false; status: 401 | 403; message: string };

/** True when the request carries a shared password anywhere (header or URL). Presence only: the value is never read. */
export function carriesPassword(req: NextRequest): boolean {
  return req.headers.has('x-admin-password') || req.nextUrl.searchParams.has('password');
}

/**
 * Session or 2FA only. A request that carries a password (x-admin-password or ?password=) is refused with 403 whatever
 * its value, before any auth is attempted: the value is never compared with ADMIN_PASSWORD, so no response can tell a
 * right guess from a wrong one. verifyAdminAuth is called WITHOUT a password, so the shared password is never verified here.
 */
export async function reviewerAuth(req: NextRequest): Promise<ReviewerAuth> {
  if (carriesPassword(req)) {
    return { ok: false, status: 403, message: 'Sign in with your own admin account. The shared admin password cannot review answers.' };
  }
  const a = await verifyAdminAuth(req, null, null);
  if (!a.ok || (a.method !== 'session' && a.method !== '2fa')) return { ok: false, status: 401, message: 'Unauthorized' };
  return { ok: true, actorEmail: a.actorEmail };
}

/**
 * Opaque, stable reviewer handle: HMAC-SHA256 of the lower-cased email keyed with a server secret
 * (ASK_MINDY_REVIEWER_SALT, else the service-role key, which never leaves the server). Null when no key is
 * configured: the caller must then refuse to write rather than store something guessable.
 */
export function reviewerHandle(email: string, env: Record<string, string | undefined> = process.env): string | null {
  const key = env.ASK_MINDY_REVIEWER_SALT || env.SUPABASE_SERVICE_ROLE_KEY;
  if (!key || key.length < 16) return null;
  return `reviewer_${createHmac('sha256', key).update(email.trim().toLowerCase()).digest('hex').slice(0, 16)}`;
}

// ── note check ──────────────────────────────────────────────────────────────────────────────────────────────────────

/** The note, trimmed (null when empty), or why it is refused. Never silently rewritten. */
export function checkNote(note: unknown): { ok: true; note: string | null } | { ok: false; error: string } {
  if (note === undefined || note === null) return { ok: true, note: null };
  if (typeof note !== 'string') return { ok: false, error: 'free_text_reason must be a string' };
  const t = note.trim();
  if (!t) return { ok: true, note: null };
  if (t.length > NOTE_MAX_CHARS) return { ok: false, error: `free_text_reason is at most ${NOTE_MAX_CHARS} characters` };
  if (t.includes('@') || scrub(t) !== t) return { ok: false, error: 'free_text_reason must not contain an email address, phone number or UEI: describe the failure without them' };
  return { ok: true, note: t };
}

// ── data access ─────────────────────────────────────────────────────────────────────────────────────────────────────

export type QualityResultRow = { message_id: string; failed: boolean; unknown_reason: string | null; evidence_truncated: boolean; deterministic_flags: Record<string, number> | null };
export type LabelRow = {
  id: number; message_id: string; labelled_at: string; verdict: 'pass' | 'fail' | 'cannot_verify'; taxonomy_version: string | null;
  failure_class: string | null; earliest_wrong_step: string | null; source: LabelSource; superseded_by: number | null;
};
export type NewLabelRow = Omit<LabelRow, 'id' | 'labelled_at' | 'superseded_by'> & {
  reviewer_handle: string; free_text_reason: string | null; evidence_truncated: boolean; evidence_basis: string;
  answering_model: string | null; harness_version: string | null;
};

export interface ReviewDb extends SampleDb {
  /** Assistant messages with these ids created since `since` whose trace carries evidence. */
  answersByIds(ids: string[], since: string): PromiseLike<QueryResult<MessageRow>>;
  sampleResults(messageIds: string[]): PromiseLike<QueryResult<QualityResultRow>>;
  /** Label rows: for these messages, or (no ids) every label since `since`. */
  labels(q: { messageIds?: string[]; since?: string }): PromiseLike<QueryResult<LabelRow>>;
  insertLabel(row: NewLabelRow): PromiseLike<{ data: { id: number } | null; error: { message: string } | null }>;
  /** Point every current (non-superseded) label of the message, other than `newId`, at `newId`. */
  supersede(messageId: string, newId: number): PromiseLike<{ error: { message: string } | null }>;
}

type Opts = { now: Date; plan?: PlanResolver; env?: Record<string, string | undefined> };

export type EligibleItem = Sample & { evidence_truncated: boolean; harness_version: string | null };

/**
 * The live eligibility pass, shared by queue, label and export: exactly the quality sample's reader over the
 * retention window. `ids` narrows the read to those messages.
 */
export async function eligibleItems(db: ReviewDb, opts: Opts & { ids?: string[] }): Promise<{ items: EligibleItem[]; complete: boolean; excluded: Record<string, number>; error?: string }> {
  const since = new Date(opts.now.getTime() - EVIDENCE_RETENTION_DAYS * DAY_MS);
  const traces = new Map<string, MessageRow['trace']>();
  const view: SampleDb = {
    sessions: (ids) => db.sessions(ids),
    questions: (ids, from) => db.questions(ids, from),
    evidenceAnswers: async (from) => {
      const r = await (opts.ids ? db.answersByIds(opts.ids, from) : db.evidenceAnswers(from));
      for (const m of r.data ?? []) traces.set(m.id, m.trace);
      return r;
    },
  };
  if (opts.ids && !opts.ids.length) return { items: [], complete: true, excluded: {} };
  // No cap: the narrowed read (export) keeps every id it was asked about, and the unnarrowed read (queue) pages the whole
  // retention window (review-db), so an unlabelled answer is never hidden behind a newest-N cut.
  const read = await sampleEvidenceAnswers(view, { since, now: opts.now, limit: Number.POSITIVE_INFINITY, plan: opts.plan, env: opts.env });
  const items = read.samples.map((s) => {
    const h = (traces.get(s.message_id) as { harness?: { type?: unknown } } | null)?.harness?.type;
    return { ...s, evidence_truncated: evidenceTruncated(s.evidence, s.tool_result_count), harness_version: typeof h === 'string' ? h : null };
  });
  return { items, complete: read.complete, excluded: read.excluded, ...(read.error ? { error: read.error } : {}) };
}

// ── queue ───────────────────────────────────────────────────────────────────────────────────────────────────────────

export type QueueTier = 'sample_failed' | 'sample_unknown' | 'sample_pass' | 'unscored';
export type QueueItem = {
  tier: QueueTier;
  account: string;
  basis: string;
  message_id: string;
  question: string;
  answer: string;
  evidence: string[];
  evidence_truncated: boolean;
  evidence_result_count: number;
  tool_result_count: number | null;
  answering_model: string | null;
  quality_sample: { failed: boolean; unknown_reason: string | null; deterministic_flags: Record<string, number> } | null;
};

/** Round-robin across strata (answering model × basis) so one model or basis cannot fill the pass sample. */
function stratified<T>(rows: T[], key: (r: T) => string): T[] {
  const groups = new Map<string, T[]>();
  for (const r of rows) groups.set(key(r), [...(groups.get(key(r)) ?? []), r]);
  const lanes = [...groups.keys()].sort().map((k) => groups.get(k)!);
  const out: T[] = [];
  for (let i = 0; out.length < rows.length; i++) for (const l of lanes) if (l[i]) out.push(l[i]);
  return out;
}

export type QueueResult =
  | { ok: true; items: QueueItem[]; eligible: number; labelled: number; complete: boolean; excluded: Record<string, number>; error?: string }
  | { ok: false; error: string };

/** Unlabelled eligible answers: quality-sample fails, then unknowns, then a stratified sample of passes, then unscored. */
export async function buildQueue(db: ReviewDb, opts: Opts & { limit: number }): Promise<QueueResult> {
  const el = await eligibleItems(db, opts);
  if (!el.complete) return { ok: false, error: el.error ?? 'eligibility read failed' }; // unknown is never an empty queue
  const ids = el.items.map((i) => i.message_id);
  if (!ids.length) return { ok: true, items: [], eligible: 0, labelled: 0, complete: el.complete, excluded: el.excluded };
  const [qs, lb] = await Promise.all([db.sampleResults(ids), db.labels({ messageIds: ids })]);
  if (qs.error) return { ok: false, error: `quality sample: ${qs.error.message.slice(0, 120)}` };
  if (lb.error) return { ok: false, error: `labels: ${lb.error.message.slice(0, 120)}` }; // unknown labels: never show a possibly-labelled item as new
  const labelled = new Set((lb.data ?? []).map((l) => l.message_id));
  const qsBy = new Map((qs.data ?? []).map((r) => [r.message_id, r]));
  const toItem = (s: EligibleItem, tier: QueueTier): QueueItem => {
    const r = qsBy.get(s.message_id);
    return {
      tier, account: s.account, basis: s.basis, message_id: s.message_id, question: s.question, answer: s.answer,
      evidence: s.evidence ?? [], evidence_truncated: s.evidence_truncated || Boolean(r?.evidence_truncated),
      evidence_result_count: (s.evidence ?? []).length, tool_result_count: s.tool_result_count ?? null, answering_model: s.answering_model,
      quality_sample: r ? { failed: r.failed, unknown_reason: r.unknown_reason, deterministic_flags: r.deterministic_flags ?? {} } : null,
    };
  };
  const open = el.items.filter((s) => !labelled.has(s.message_id));
  const tierOf = (s: EligibleItem): QueueTier => {
    const r = qsBy.get(s.message_id);
    if (!r) return 'unscored';
    if (r.failed) return 'sample_failed';
    if (r.unknown_reason) return 'sample_unknown';
    return 'sample_pass';
  };
  const by = (t: QueueTier) => open.filter((s) => tierOf(s) === t);
  const ordered = [
    ...by('sample_failed').map((s) => toItem(s, 'sample_failed')),
    ...by('sample_unknown').map((s) => toItem(s, 'sample_unknown')),
    ...stratified(by('sample_pass'), (s) => `${s.answering_model ?? '?'}|${s.basis}`).map((s) => toItem(s, 'sample_pass')),
    ...stratified(by('unscored'), (s) => `${s.answering_model ?? '?'}|${s.basis}`).map((s) => toItem(s, 'unscored')),
  ];
  return {
    ok: true, items: ordered.slice(0, opts.limit), eligible: el.items.length, labelled: el.items.length - open.length,
    complete: el.complete, excluded: el.excluded, ...(el.error ? { error: el.error } : {}),
  };
}

// ── label write ─────────────────────────────────────────────────────────────────────────────────────────────────────

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export type LabelInput = {
  message_id?: unknown; verdict?: unknown; failure_class?: unknown; earliest_wrong_step?: unknown; free_text_reason?: unknown; source?: unknown;
};
export type LabelWrite = { ok: true; id: number; superseded: boolean } | { ok: false; status: 400 | 404 | 422 | 500 | 503; error: string; errors?: string[] };

const nullable = (v: unknown) => (v === undefined || v === '' ? null : v);

export async function writeLabel(db: ReviewDb, actorEmail: string, body: LabelInput, opts: Opts): Promise<LabelWrite> {
  const handle = reviewerHandle(actorEmail, opts.env ?? process.env);
  if (!handle || handle.includes('@')) return { ok: false, status: 503, error: 'reviewer handle key not configured; nothing stored' };
  const messageId = typeof body.message_id === 'string' ? body.message_id.trim() : '';
  if (!UUID.test(messageId)) return { ok: false, status: 400, error: 'message_id must be a uuid' };
  if (body.verdict !== undefined && typeof body.verdict !== 'string') return { ok: false, status: 422, error: 'verdict must be a string' };
  const label = {
    verdict: typeof body.verdict === 'string' ? body.verdict : '',
    failure_class: nullable(body.failure_class) as string | null,
    earliest_wrong_step: nullable(body.earliest_wrong_step) as string | null,
    taxonomy_version: ACTIVE_TAXONOMY_VERSION as string,
  };
  if ((label.failure_class !== null && typeof label.failure_class !== 'string') || (label.earliest_wrong_step !== null && typeof label.earliest_wrong_step !== 'string')) {
    return { ok: false, status: 422, error: 'failure_class and earliest_wrong_step must be strings or null' };
  }
  const v = validateLabel(label);
  if (!v.ok) return { ok: false, status: 422, error: 'invalid label', errors: v.errors };
  const note = checkNote(body.free_text_reason);
  if (!note.ok) return { ok: false, status: 422, error: note.error };
  const source = body.source === undefined ? 'organic' : body.source;
  if (!(LABEL_SOURCES as readonly unknown[]).includes(source)) return { ok: false, status: 422, error: `source must be one of ${LABEL_SOURCES.join(', ')}` };

  // Re-check eligibility for this one message NOW: a turn that is no longer reviewable cannot be labelled.
  const el = await eligibleItems(db, { ...opts, ids: [messageId] });
  if (!el.complete) return { ok: false, status: 500, error: `eligibility unknown: ${el.error ?? 'read failed'}; nothing stored` };
  const item = el.items.find((i) => i.message_id === messageId);
  if (!item) return { ok: false, status: 404, error: 'message is not reviewable (ineligible, purged or older than the retention window)' };

  const ins = await db.insertLabel({
    message_id: messageId, reviewer_handle: handle, verdict: label.verdict as NewLabelRow['verdict'], taxonomy_version: label.taxonomy_version,
    failure_class: label.failure_class, earliest_wrong_step: label.earliest_wrong_step, free_text_reason: note.note,
    evidence_truncated: item.evidence_truncated, evidence_basis: item.basis, answering_model: item.answering_model,
    harness_version: item.harness_version, source: source as LabelSource,
  });
  if (ins.error || !ins.data) return { ok: false, status: 500, error: `label not stored: ${ins.error?.message.slice(0, 120) ?? 'no id returned'}` };
  const sup = await db.supersede(messageId, ins.data.id);
  if (sup.error) return { ok: false, status: 500, error: `label ${ins.data.id} stored, but earlier labels were NOT marked superseded: ${sup.error.message.slice(0, 120)}` };
  return { ok: true, id: ins.data.id, superseded: true };
}

// ── export (label-mine's LabelExportRow[]) ──────────────────────────────────────────────────────────────────────────

/** `<tool>: <result>` (evidence-policy buildEvidence) back into { tool, result_excerpt }. */
export function evidenceTools(evidence: readonly string[]): { tool: string; result_excerpt: string | null }[] {
  return evidence.map((e) => {
    const i = e.indexOf(': ');
    return i > 0 ? { tool: e.slice(0, i), result_excerpt: e.slice(i + 2) } : { tool: 'unknown', result_excerpt: e };
  });
}

export type ExportResult = { ok: true; rows: LabelExportRow[]; labels: number; withheld: number } | { ok: false; error: string };

/** Every label row whose message is still eligible and unpurged, joined with its question, answer and evidence. */
export async function buildExport(db: ReviewDb, opts: Opts): Promise<ExportResult> {
  const since = new Date(opts.now.getTime() - EVIDENCE_RETENTION_DAYS * DAY_MS).toISOString();
  const lb = await db.labels({ since });
  if (lb.error) return { ok: false, error: `labels: ${lb.error.message.slice(0, 120)}` };
  const labels = lb.data ?? [];
  const ids = [...new Set(labels.map((l) => l.message_id))];
  const el = await eligibleItems(db, { ...opts, ids });
  if (!el.complete) return { ok: false, error: `eligibility unknown: ${el.error ?? 'read failed'}` }; // never export on a partial check
  const byId = new Map(el.items.map((i) => [i.message_id, i]));
  const rows: LabelExportRow[] = [];
  for (const l of labels) {
    const m = byId.get(l.message_id);
    if (!m) continue;
    rows.push({
      message_id: l.message_id, verdict: l.verdict, failure_class: l.failure_class,
      earliest_wrong_step: l.earliest_wrong_step as LabelExportRow['earliest_wrong_step'], taxonomy_version: l.taxonomy_version,
      source: l.source, labelled_at: l.labelled_at, superseded_by: l.superseded_by,
      question: m.question, answer: m.answer, tools: evidenceTools(m.evidence ?? []),
    });
  }
  return { ok: true, rows, labels: labels.length, withheld: labels.length - rows.length };
}
