/**
 * Daily quality sample of Ask Mindy answers (option A, Eric 2026-12-12): only answers that carry stored tool evidence,
 * whose owner is STILL eligible (evidence-policy.ts: internal, listed test account, or free plan resolved now) and whose
 * turn touched none of the owner's business information. Paid, Team, Enterprise and trial owners are never selected:
 *   1. only rows with `trace.evidence` are read (the chat route stores it for eligible owners only, at write time);
 *   2. every owner is re-checked in code at sample time (`evidenceEligibility`); an owner who is not eligible now (for
 *      example free -> paid since the turn) is EXCLUDED: never scored, never sent to a judge, counted;
 *   3. a turn whose trace shows a business-information tool is excluded the same way;
 *   4. evidence older than EVIDENCE_RETENTION_DAYS is never read.
 * No address leaves this module: a sample carries `account_<n>`, never the owner's email.
 * Unknown is never zero: a failed read makes the run incomplete and the alert says so.
 */
import { answerGates, freshnessViolations, type GateViolation } from './answer-gates';
import { businessInfoTouched, evidenceEligibility, EVIDENCE_RETENTION_DAYS, type PlanResolver } from '@/lib/chat/evidence-policy';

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
};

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
      const t = (row.trace ?? {}) as { answer?: { model?: string; finish_reason?: string | null }; model?: string; evidence?: unknown };
      return {
        account: v.label!, basis: v.basis!, message_id: row.id, question: q2?.content ?? '', answer: row.content,
        answering_model: t.answer?.model ?? t.model ?? null, finish_reason: t.answer?.finish_reason ?? null,
        evidence: Array.isArray(t.evidence) ? t.evidence.map(String) : null,
      };
    });
  return { samples, complete: true, excluded };
}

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
  failed: boolean;
};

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
        unknown = `judge failed: ${String((e as Error)?.message || e).slice(0, 120)}`;
      }
    }
  }
  const failed = freshness.length > 0 || incomplete || (gates?.length ?? 0) > 0 || (invented?.length ?? 0) > 0;
  return { account: s.account, message_id: s.message_id, answering_model: s.answering_model, freshness, incomplete_answer: incomplete, gates, invented_entities: invented, judge_model: judgeModel, unknown_reason: unknown, failed };
}

export type QualityReport = {
  window_from: string;
  complete: boolean;
  read_error: string | null;
  excluded: Record<string, number>;
  sampled: number;
  failed: number;
  unknown: number;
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
    scores,
  };
}

/** The alert, or null on a fully-read day where every sampled answer passed every check that could run AND none was unknown. */
export function qualityAlert(r: QualityReport): { subject: string; html: string } | null {
  if (r.complete && r.failed === 0 && r.unknown === 0) return null;
  const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;');
  const parts: string[] = [];
  if (!r.complete) parts.push(`<p><b>Sample incomplete</b>: ${esc(r.read_error ?? 'read failed')}. Quality is unknown for this day, not clean.</p>`);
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
  parts.push(`<p>Eligible owners only (internal, listed test, free plan; re-checked now). Window from ${r.window_from}. Sampled ${r.sampled}, failed ${r.failed}, unknown ${r.unknown}.${ex ? ` Excluded, never scored: ${esc(ex)}.` : ''}</p>`);
  const subject = !r.complete
    ? 'Ask Mindy quality sample incomplete: quality unknown, not clean'
    : `Ask Mindy quality sample: ${r.failed} failed, ${r.unknown} unknown of ${r.sampled}`;
  return { subject, html: parts.join('') };
}
