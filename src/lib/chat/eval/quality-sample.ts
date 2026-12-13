/**
 * Daily quality sample of Ask Mindy answers (option A, Eric 2026-12-12): only answers that carry stored tool evidence,
 * whose owner is STILL eligible (evidence-policy.ts: internal, listed test account, or free plan resolved now) and whose
 * turn touched none of the owner's business information. Paid, Team, Enterprise and trial owners are never selected:
 *   1. only rows with `trace.evidence` are read (the chat route stores it for eligible owners only, at write time);
 *   2. every owner is re-checked in code at sample time (`evidenceEligibility`); an owner who is not eligible now (for
 *      example free -> paid since the turn) is EXCLUDED: never scored, never sent to a judge, counted;
 *   3. a turn whose trace shows a business-information tool is excluded the same way;
 *   4. evidence older than EVIDENCE_RETENTION_DAYS is never read;
 *   5. a turn whose trace notes a client workspace or an unresolved scope (`acting_scope:*`) is excluded.
 * No address leaves this module: a sample carries `account_<n>`, never the owner's email.
 * Unknown is never zero: a failed read makes the run incomplete and the alert says so.
 *
 * Cut evidence is never read as complete (evidence-policy.ts stores at most EVIDENCE_MAX_RESULTS results, each cut at
 * EVIDENCE_MAX_CHARS with `… [cut]`): the sample is marked `evidence_truncated`, and a finding that only means "not in
 * the stored evidence" (an invented entity, an unsourced contact or figure, an unsupported absence) is UNKNOWN on a
 * truncated sample, never a hard fail on its own.
 * Verdicts persist one row per sampled message (`qualitySampleRow`): ids, labels, models, counts and flags only, never
 * question, answer or evidence text and never an address. A failed write makes the run incomplete.
 */
import { answerGates, freshnessViolations, type GateViolation } from './answer-gates';
import { judgeRubricSha256 } from './benchmark-judge';
import { businessInfoTouched, evidenceEligibility, EVIDENCE_MAX_RESULTS, EVIDENCE_RETENTION_DAYS, type PlanResolver } from '@/lib/chat/evidence-policy';

export type SessionRow = { id: string; user_email: string | null };
export type MessageRow = { id: string; session_id: string; role: 'user' | 'assistant'; content: string; created_at: string; trace: Record<string, unknown> | null };

export type QueryResult<T> = { data: T[] | null; error: { message: string } | null };
export interface SampleDb {
  /** Assistant messages created since `since` whose trace carries evidence (newest first, one page). */
  evidenceAnswers(since: string): PromiseLike<QueryResult<MessageRow>>;
  /** The owners of these sessions. */
  sessions(ids: string[]): PromiseLike<QueryResult<SessionRow>>;
  /** User messages of these sessions since `since`, to pair each answer with its question. */
  questions(sessionIds: string[], since: string): PromiseLike<QueryResult<MessageRow>>;
}

export type Sample = {
  /** account_<n>: a stable label within one run. Never the address. */
  account: string;
  /** internal | test | free_plan: why the owner is eligible now. */
  basis: string;
  message_id: string;
  question: string;
  answer: string;
  answering_model: string | null;
  finish_reason: string | null;
  evidence: string[] | null;
  /** Tool results the turn produced (trace.tool_executions); more than EVIDENCE_MAX_RESULTS means some were not stored. */
  tool_result_count?: number;
};

/** The marker buildEvidence (evidence-policy.ts) appends to a result it cut at EVIDENCE_MAX_CHARS. */
export const EVIDENCE_CUT_MARKER = '… [cut]';

/** True when the stored evidence is not the whole of what the tools returned: a cut result, or results dropped. */
export function evidenceTruncated(evidence: readonly string[] | null, toolResultCount?: number): boolean {
  if (!evidence) return false;
  if (evidence.some((e) => e.includes(EVIDENCE_CUT_MARKER))) return true;
  return (toolResultCount ?? 0) > EVIDENCE_MAX_RESULTS || evidence.length > EVIDENCE_MAX_RESULTS;
}

export type SampleRead = {
  samples: Sample[];
  complete: boolean;
  /** Rows not used, by reason (paid_plan, plan_unknown, business_info, older_than_retention, ...). Never scored. */
  excluded: Record<string, number>;
  error?: string;
};

const bump = (m: Record<string, number>, k: string) => { m[k] = (m[k] ?? 0) + 1; };

export async function sampleEvidenceAnswers(db: SampleDb, opts: { since: Date; now: Date; limit: number; plan?: PlanResolver; env?: Record<string, string | undefined> }): Promise<SampleRead> {
  const retentionCutoff = opts.now.getTime() - EVIDENCE_RETENTION_DAYS * 86_400_000;
  const since = new Date(Math.max(opts.since.getTime(), retentionCutoff)).toISOString();
  const excluded: Record<string, number> = {};
  const a = await db.evidenceAnswers(since);
  if (a.error) return { samples: [], complete: false, excluded, error: `answers: ${a.error.message.slice(0, 120)}` };
  const answers = (a.data ?? []).filter((r) => {
    if (r.role !== 'assistant' || !Array.isArray((r.trace as { evidence?: unknown } | null)?.evidence)) { bump(excluded, 'no_evidence'); return false; }
    const ts = Date.parse(r.created_at);
    if (!Number.isFinite(ts) || ts < retentionCutoff) { bump(excluded, 'older_than_retention'); return false; }
    if ((r.trace as { private_docs_read?: unknown } | null)?.private_docs_read === true) { bump(excluded, 'business_info'); return false; }
    // Own workspace only: a turn in a client workspace (or an unresolved scope) is the client's business, never sampled.
    const notices = (r.trace as { notices?: unknown } | null)?.notices;
    if (Array.isArray(notices) && notices.some((n) => typeof n === 'string' && n.startsWith('acting_scope:'))) { bump(excluded, 'not_own_workspace'); return false; }
    const tools = (((r.trace as { tool_executions?: Array<{ tool?: string }> }).tool_executions) ?? []).map((x) => String(x.tool ?? ''));
    if (businessInfoTouched({ tools })) { bump(excluded, 'business_info'); return false; }
    return true;
  });
  if (!answers.length) return { samples: [], complete: true, excluded };

  const sessionIds = [...new Set(answers.map((r) => r.session_id))];
  const s = await db.sessions(sessionIds);
  if (s.error) return { samples: [], complete: false, excluded, error: `sessions: ${s.error.message.slice(0, 120)}` };
  const ownerOf = new Map((s.data ?? []).map((r) => [r.id, r.user_email]));

  // Sample-time eligibility, once per owner, through the same policy the write used.
  const verdict = new Map<string, { ok: boolean; basis?: string; reason?: string; label?: string }>();
  let n = 0;
  for (const sid of sessionIds) {
    const email = ownerOf.get(sid);
    const key = typeof email === 'string' ? email.trim().toLowerCase() : `?${sid}`;
    if (verdict.has(key)) continue;
    const el = await evidenceEligibility(email, { plan: opts.plan, env: opts.env });
    verdict.set(key, el.eligible ? { ok: true, basis: el.basis, label: `account_${++n}` } : { ok: false, reason: el.reason });
  }
  const keyOf = (sid: string) => { const e = ownerOf.get(sid); return typeof e === 'string' ? e.trim().toLowerCase() : `?${sid}`; };
  const kept = answers.filter((r) => {
    const v = verdict.get(keyOf(r.session_id));
    if (!v?.ok) { bump(excluded, v?.reason ?? 'no_owner'); return false; }
    return true;
  });
  if (!kept.length) return { samples: [], complete: true, excluded };

  const keptSessions = [...new Set(kept.map((r) => r.session_id))];
  const q = await db.questions(keptSessions, since);
  if (q.error) return { samples: [], complete: false, excluded, error: `questions: ${q.error.message.slice(0, 120)}` };
  const questionsBySession = new Map<string, MessageRow[]>();
  for (const row of q.data ?? []) {
    if (!keptSessions.includes(row.session_id) || row.role !== 'user') continue; // never a row this run did not select
    questionsBySession.set(row.session_id, [...(questionsBySession.get(row.session_id) ?? []), row]);
  }

  const samples: Sample[] = kept
    .sort((x, y) => y.created_at.localeCompare(x.created_at))
    .slice(0, opts.limit)
    .map((row) => {
      const v = verdict.get(keyOf(row.session_id))!;
      const q2 = (questionsBySession.get(row.session_id) ?? []).filter((m) => m.created_at <= row.created_at).sort((x, y) => y.created_at.localeCompare(x.created_at))[0];
      const t = (row.trace ?? {}) as { answer?: { model?: string; finish_reason?: string | null }; model?: string; evidence?: unknown; tool_executions?: unknown };
      return {
        account: v.label!, basis: v.basis!, message_id: row.id, question: q2?.content ?? '', answer: row.content,
        answering_model: t.answer?.model ?? t.model ?? null, finish_reason: t.answer?.finish_reason ?? null,
        evidence: Array.isArray(t.evidence) ? t.evidence.map(String) : null,
        tool_result_count: Array.isArray(t.tool_executions) ? t.tool_executions.length : undefined,
      };
    });
  return { samples, complete: true, excluded };
}

/** Why a judge was not run, as a fixed category. Raised by the judge wiring for OUR refusals; never carries raw text. */
export const JUDGE_REFUSAL = { same_family: 'judge not run: same family as the answering model', not_openrouter: 'judge not run: not an OpenRouter model, data collection cannot be denied' } as const;
export type JudgeRefusal = keyof typeof JUDGE_REFUSAL;
export class JudgeRefusedError extends Error {
  constructor(readonly refusal: JudgeRefusal) { super(JUDGE_REFUSAL[refusal]); this.name = 'JudgeRefusedError'; }
}
const JUDGE_FAILED = 'judge failed';

export type JudgeFn = (a: { answer: string; evidence: string; answeringModel: string | null }) => Promise<{ invented_entities: string[]; model: string }>;

export type Score = {
  account: string;
  message_id: string;
  answering_model: string | null;
  /** Answer-only checks: always run. */
  /** Data-freshness wording the answer contains (the no-data-dates rule). */
  freshness: string[];
  incomplete_answer: boolean;
  /** Evidence-based checks: null = UNKNOWN (no evidence stored for this turn, or the judge failed). */
  gates: GateViolation[] | null;
  invented_entities: string[] | null;
  judge_model: string | null;
  unknown_reason: string | null;
  /** The stored evidence was cut or incomplete: grounded findings against it are unknown, not failures. */
  evidence_truncated: boolean;
  /** Evidence results stored for this turn; null = none stored. */
  evidence_result_count: number | null;
  failed: boolean;
};

/** Gates whose finding means only "not in the stored evidence": on cut evidence the missing part may hold it. */
const ABSENCE_GATES = new Set<GateViolation['gate']>(['unsourced_contact', 'unsupported_absence']);

export async function scoreSample(s: Sample, judge: JudgeFn | null): Promise<Score> {
  const freshness = freshnessViolations(s.answer);
  const incomplete = !s.answer.trim() || s.finish_reason === 'length';
  let gates: GateViolation[] | null = null;
  let invented: string[] | null = null;
  let judgeModel: string | null = null;
  let unknown: string | null = null;
  if (!s.evidence) {
    unknown = 'no evidence stored for this turn';
  } else {
    const evidence = s.evidence.join('\n');
    gates = answerGates(s.answer, evidence).filter((g) => g.gate !== 'freshness_date');
    if (!judge) unknown = 'no judge configured';
    else {
      try {
        const j = await judge({ answer: s.answer, evidence, answeringModel: s.answering_model });
        invented = j.invented_entities;
        judgeModel = j.model;
      } catch (e) {
        // Category only. A judge error carries provider JSON that can echo the prompt (answer text, addresses): never kept.
        unknown = e instanceof JudgeRefusedError ? JUDGE_REFUSAL[e.refusal] : JUDGE_FAILED;
      }
    }
  }
  const truncated = evidenceTruncated(s.evidence, s.tool_result_count);
  // On truncated evidence an absence finding cannot be confirmed: it is unknown, never a hard fail on its own.
  const hardGates = (gates ?? []).filter((g) => !(truncated && ABSENCE_GATES.has(g.gate)));
  const unconfirmed = truncated ? (gates ?? []).length - hardGates.length + (invented?.length ?? 0) : 0;
  if (unconfirmed > 0) {
    const why = `evidence truncated: ${unconfirmed} not-in-evidence finding(s) cannot be confirmed against cut evidence`;
    unknown = unknown ? `${unknown}; ${why}` : why;
  }
  const failed = freshness.length > 0 || incomplete || hardGates.length > 0 || (!truncated && (invented?.length ?? 0) > 0);
  return {
    account: s.account, message_id: s.message_id, answering_model: s.answering_model, freshness, incomplete_answer: incomplete, gates,
    invented_entities: invented, judge_model: judgeModel, unknown_reason: unknown, evidence_truncated: truncated,
    evidence_result_count: s.evidence ? s.evidence.length : null, failed,
  };
}

/** The persisted verdict: exactly these keys. No question, answer, evidence or finding text, and no address. */
export type QualitySampleRow = {
  run_id: string;
  sampled_at: string;
  message_id: string;
  account_label: string;
  evidence_basis: string;
  answering_model: string | null;
  judge_model: string | null;
  judge_rubric_hash: string | null;
  evidence_truncated: boolean;
  evidence_result_count: number | null;
  /** Check id -> number of findings (freshness_date and the answer-gate ids). Counts only, never the finding text. */
  deterministic_flags: Record<string, number>;
  /** null = the judge did not run (unknown), never 0. */
  invented_entities_count: number | null;
  incomplete_answer: boolean;
  failed: boolean;
  unknown_reason: string | null;
};

export function qualitySampleRow(runId: string, sampledAt: string, s: Pick<Sample, 'account' | 'basis'>, score: Score): QualitySampleRow {
  const flags: Record<string, number> = {};
  if (score.freshness.length) flags.freshness_date = score.freshness.length;
  for (const g of score.gates ?? []) bump(flags, g.gate);
  return {
    run_id: runId, sampled_at: sampledAt, message_id: score.message_id, account_label: s.account, evidence_basis: s.basis,
    answering_model: score.answering_model, judge_model: score.judge_model, judge_rubric_hash: score.judge_model ? judgeRubricSha256() : null,
    evidence_truncated: score.evidence_truncated, evidence_result_count: score.evidence_result_count, deterministic_flags: flags,
    invented_entities_count: score.invented_entities ? score.invented_entities.length : null,
    incomplete_answer: score.incomplete_answer, failed: score.failed,
    unknown_reason: persistableUnknownReason(score.unknown_reason),
  };
}

const TRUNCATED_REASON = /^evidence truncated: \d+ not-in-evidence finding\(s\) cannot be confirmed against cut evidence$/;
const FIXED_REASONS = new Set<string>(['no evidence stored for this turn', 'no judge configured', JUDGE_FAILED, ...Object.values(JUDGE_REFUSAL)]);

/** Only fixed categories reach the table: a segment that is not one of them is dropped, never stored as text. */
export function persistableUnknownReason(reason: string | null): string | null {
  if (!reason) return null;
  const kept = reason.split('; ').filter((p) => FIXED_REASONS.has(p) || TRUNCATED_REASON.test(p));
  return kept.length ? kept.join('; ') : 'unclassified';
}

export interface ResultStore {
  /** Upsert by message_id. */
  upsert(rows: QualitySampleRow[]): PromiseLike<{ error: { message: string } | null }>;
}

/** Store the run's verdicts. Returns the rows written, or the error (the run is then incomplete, never clean). */
export async function persistQualitySample(store: ResultStore, rows: QualitySampleRow[]): Promise<{ written: number; error: string | null }> {
  if (!rows.length) return { written: 0, error: null };
  try {
    const r = await store.upsert(rows);
    if (r.error) return { written: 0, error: r.error.message.slice(0, 160) };
  } catch (e) {
    return { written: 0, error: String((e as Error)?.message || e).slice(0, 160) };
  }
  return { written: rows.length, error: null };
}

export type QualityReport = {
  window_from: string;
  complete: boolean;
  read_error: string | null;
  excluded: Record<string, number>;
  sampled: number;
  failed: number;
  unknown: number;
  /** Sampled answers whose stored evidence was cut or incomplete. */
  truncated: number;
  /** Verdict rows stored; null = not written (dry run). */
  persisted: number | null;
  write_error: string | null;
  scores: Score[];
};

export function qualityReport(read: SampleRead, scores: Score[], since: Date): QualityReport {
  return {
    window_from: since.toISOString(),
    complete: read.complete,
    read_error: read.error ?? null,
    excluded: read.excluded,
    sampled: scores.length,
    failed: scores.filter((s) => s.failed).length,
    unknown: scores.filter((s) => s.unknown_reason).length,
    truncated: scores.filter((s) => s.evidence_truncated).length,
    persisted: null,
    write_error: null,
    scores,
  };
}

/** Fold a persistence result into the report: a failed write makes the run incomplete. */
export function withPersistence(r: QualityReport, p: { written: number; error: string | null }): QualityReport {
  return { ...r, persisted: p.error ? 0 : p.written, write_error: p.error, complete: r.complete && !p.error };
}

/** The alert, or null on a fully-read day where every sampled answer passed every check that could run AND none was unknown. */
export function qualityAlert(r: QualityReport): { subject: string; html: string } | null {
  if (r.complete && r.failed === 0 && r.unknown === 0) return null;
  const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;');
  const parts: string[] = [];
  if (!r.complete) {
    const why = [r.read_error, r.write_error ? `verdicts NOT stored: ${r.write_error}` : null].filter(Boolean).join('; ') || 'read failed';
    parts.push(`<p><b>Sample incomplete</b>: ${esc(why)}. Quality is unknown for this day, not clean.</p>`);
  }
  const failed = r.scores.filter((s) => s.failed);
  if (failed.length) {
    parts.push(`<ul>${failed.map((s) => {
      const why = [
        ...s.freshness.map((t) => `freshness: ${t}`),
        ...(s.incomplete_answer ? ['answer empty or cut off'] : []),
        ...(s.gates ?? []).map((g) => `${g.gate}: ${g.text}`),
        ...(s.invented_entities ?? []).map((e) => `invented entity: ${e}`),
      ];
      return `<li>${s.account} · message ${s.message_id} · ${esc(s.answering_model ?? 'model unknown')}: ${esc(why.join('; ').slice(0, 400))}</li>`;
    }).join('')}</ul>`);
  }
  if (r.unknown) parts.push(`<p>${r.unknown} of ${r.sampled} answer(s) could not be grounded (${esc([...new Set(r.scores.map((s) => s.unknown_reason).filter(Boolean))].join('; '))}): unknown, not passed.</p>`);
  const ex = Object.entries(r.excluded).map(([k, v]) => `${k} ${v}`).join(', ');
  parts.push(`<p>Eligible owners only (internal, listed test, free plan; re-checked now). Window from ${r.window_from}. Sampled ${r.sampled}, failed ${r.failed}, unknown ${r.unknown}, evidence truncated ${r.truncated}.${ex ? ` Excluded, never scored: ${esc(ex)}.` : ''}</p>`);
  const subject = r.write_error
    ? 'Ask Mindy quality sample incomplete: verdicts not stored'
    : !r.complete
    ? 'Ask Mindy quality sample incomplete: quality unknown, not clean'
    : `Ask Mindy quality sample: ${r.failed} failed, ${r.unknown} unknown of ${r.sampled}`;
  return { subject, html: parts.join('') };
}
