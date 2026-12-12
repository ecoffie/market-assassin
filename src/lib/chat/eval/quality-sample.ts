/**
 * Daily quality sample of Ask Mindy answers: INTERNAL AND TEST ACCOUNTS ONLY (Eric, 2026-12-12: "only internal and
 * test accounts"). A customer answer can never be selected:
 *   1. the session query is filtered to owners on the govcongiants.com domain or on the configured test-account list;
 *   2. every row is re-checked in code (`isInternalAccount`) before anything leaves this module, and a row that fails
 *      the check stops the run (counted as refused, never scored, never sent to a judge).
 * No address leaves this module: a sample carries `account_<n>`, never the owner's email.
 *
 * Scoring (no model call unless a sample carries evidence):
 *   - answer-only: the freshness-date gate (answer-gates.ts) and an empty/cut-off answer check;
 *   - grounded checks (answerGates with evidence + the cross-family judge from #3288) run only when the turn's trace
 *     carries its tool evidence (`trace.evidence`). Stored traces hold no result bodies today, so these read
 *     UNKNOWN, never pass. The decision to keep evidence for internal turns is with Eric.
 * Unknown is never zero: a failed read makes the run incomplete and the alert says so.
 */
import { answerGates, freshnessViolations, type GateViolation } from './answer-gates';

export const INTERNAL_DOMAIN = 'govcongiants.com';

/** Strict owner check: exactly `<local>@govcongiants.com`, or an exact listed test account. Nothing else. */
export function isInternalAccount(email: unknown, testAccounts: readonly string[] = []): boolean {
  if (typeof email !== 'string') return false;
  const e = email.trim().toLowerCase();
  if (!/^[^@\s]+@[^@\s]+$/.test(e)) return false;
  if (testAccounts.map((t) => t.trim().toLowerCase()).filter(Boolean).includes(e)) return true;
  return e.split('@')[1] === INTERNAL_DOMAIN;
}

/** QUALITY_SAMPLE_TEST_ACCOUNTS: comma-separated exact addresses of support test accounts (set by Eric). */
export function testAccountsFromEnv(env: Record<string, string | undefined> = process.env): string[] {
  return (env.QUALITY_SAMPLE_TEST_ACCOUNTS || '').split(',').map((s) => s.trim().toLowerCase()).filter((s) => /^[^@\s]+@[^@\s]+$/.test(s));
}

export type SessionRow = { id: string; user_email: string | null };
export type MessageRow = { id: string; session_id: string; role: 'user' | 'assistant'; content: string; created_at: string; trace: Record<string, unknown> | null };

export type QueryResult<T> = { data: T[] | null; error: { message: string } | null };
export interface SampleDb {
  /** Sessions owned by an internal domain address or one of `testAccounts`, updated since `since`. */
  internalSessions(since: string, testAccounts: string[], limit: number): PromiseLike<QueryResult<SessionRow>>;
  /** Messages of these sessions created since `since` (any order; the sampler orders each session). */
  messages(sessionIds: string[], since: string): PromiseLike<QueryResult<MessageRow>>;
}

export type Sample = {
  /** account_<n>: a stable label within one run. Never the address. */
  account: string;
  message_id: string;
  question: string;
  answer: string;
  answering_model: string | null;
  finish_reason: string | null;
  evidence: string[] | null;
};

export type SampleRead = { samples: Sample[]; complete: boolean; refused: number; error?: string };

/** Up to `limit` recent assistant answers from internal and test accounts, newest first, each paired with its question. */
export async function sampleInternalAnswers(db: SampleDb, opts: { since: Date; limit: number; testAccounts?: string[] }): Promise<SampleRead> {
  const testAccounts = opts.testAccounts ?? [];
  const since = opts.since.toISOString();
  const s = await db.internalSessions(since, testAccounts, 200);
  if (s.error) return { samples: [], complete: false, refused: 0, error: `sessions: ${s.error.message.slice(0, 120)}` };
  // Code guard 1: the query's filter is re-checked; a row that fails it is refused and the run stops.
  const sessions = s.data ?? [];
  const refused = sessions.filter((r) => !isInternalAccount(r.user_email, testAccounts)).length;
  if (refused) return { samples: [], complete: false, refused, error: `${refused} session(s) outside internal/test accounts returned by the query: refused, run stopped` };
  if (!sessions.length) return { samples: [], complete: true, refused: 0 };

  const labels = new Map<string, string>();
  for (const r of sessions) {
    const k = String(r.user_email).trim().toLowerCase();
    if (!labels.has(k)) labels.set(k, `account_${labels.size + 1}`);
  }
  const owner = new Map(sessions.map((r) => [r.id, String(r.user_email).trim().toLowerCase()]));

  const m = await db.messages(sessions.map((r) => r.id), since);
  if (m.error) return { samples: [], complete: false, refused: 0, error: `messages: ${m.error.message.slice(0, 120)}` };
  const bySession = new Map<string, MessageRow[]>();
  for (const row of m.data ?? []) {
    // Code guard 2: a message from a session this run did not select is never used.
    if (!owner.has(row.session_id)) return { samples: [], complete: false, refused: 1, error: 'a message outside the selected internal sessions was returned: refused, run stopped' };
    bySession.set(row.session_id, [...(bySession.get(row.session_id) ?? []), row]);
  }

  const samples: Sample[] = [];
  for (const [sid, rows] of bySession) {
    rows.sort((a, b) => a.created_at.localeCompare(b.created_at));
    rows.forEach((row, i) => {
      if (row.role !== 'assistant') return;
      const q = [...rows.slice(0, i)].reverse().find((r) => r.role === 'user');
      const t = (row.trace ?? {}) as { answer?: { model?: string; finish_reason?: string | null }; model?: string; evidence?: unknown };
      samples.push({
        account: labels.get(owner.get(sid)!)!,
        message_id: row.id,
        question: q?.content ?? '',
        answer: row.content,
        answering_model: t.answer?.model ?? t.model ?? null,
        finish_reason: t.answer?.finish_reason ?? null,
        evidence: Array.isArray(t.evidence) ? t.evidence.map(String) : null,
      });
    });
  }
  samples.sort((a, b) => (a.message_id < b.message_id ? 1 : -1));
  return { samples: samples.slice(0, opts.limit), complete: true, refused: 0 };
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
  refused: number;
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
    refused: read.refused,
    sampled: scores.length,
    failed: scores.filter((s) => s.failed).length,
    unknown: scores.filter((s) => s.unknown_reason).length,
    scores,
  };
}

/** The alert, or null on a fully-read day where every sampled answer passed every check that could run AND none was unknown. */
export function qualityAlert(r: QualityReport): { subject: string; html: string } | null {
  if (r.complete && r.failed === 0 && r.unknown === 0 && r.refused === 0) return null;
  const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;');
  const parts: string[] = [];
  if (!r.complete) parts.push(`<p><b>Sample incomplete</b>: ${esc(r.read_error ?? 'read failed')}. Quality is unknown for this day, not clean.</p>`);
  if (r.refused) parts.push(`<p><b>${r.refused} non-internal row(s) refused</b>: the run stopped before scoring anything.</p>`);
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
  parts.push(`<p>Internal and test accounts only. Window from ${r.window_from}. Sampled ${r.sampled}, failed ${r.failed}, unknown ${r.unknown}.</p>`);
  const subject = !r.complete || r.refused
    ? 'Ask Mindy quality sample incomplete: quality unknown, not clean'
    : `Ask Mindy quality sample: ${r.failed} failed, ${r.unknown} unknown of ${r.sampled}`;
  return { subject, html: parts.join('') };
}
