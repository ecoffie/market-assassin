/**
 * W4-1 review queue / label / export rules (data-loop plan §1.3 item 3). Synthetic addresses only (.invalid and the
 * internal domain). The 7 ineligible cases never reach the queue; a purged message leaves the queue while its label
 * row stays; a note with an email/phone is rejected; reviewer_handle never holds '@'; the export is label-mine's shape.
 */
import { describe, expect, it, vi } from 'vitest';
import { buildExport, buildQueue, checkNote, eligibleItems, reviewerHandle, writeLabel, type LabelRow, type NewLabelRow, type QualityResultRow, type ReviewDb } from './review-queue';
import type { MessageRow, SessionRow } from './quality-sample';
import { BUSINESS_INFO_TOOLS, type PlanResolver } from '@/lib/chat/evidence-policy';
import { validateLabelExport } from '@/lib/evals/label-mine';

const NOW = new Date('2031-03-15T12:00:00Z');
const at = (days: number) => new Date(NOW.getTime() - days * 86_400_000).toISOString();
const uuid = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const EV = ['find_opportunities: {"items":[{"title":"Navy IT support"}]}'];
const trace = (extra: Record<string, unknown> = {}) => ({ evidence: EV, evidence_basis: 'free_plan', tool_executions: [{ tool: 'find_opportunities' }], notices: [], answer: { model: 'claude-opus-5-5', finish_reason: 'stop' }, ...extra });
const ans = (n: number, session: string, days: number, t: Record<string, unknown> | null = trace()): MessageRow =>
  ({ id: uuid(n), session_id: session, role: 'assistant', content: `answer ${n}`, created_at: at(days), trace: t });
const ques = (n: number, session: string, days: number): MessageRow => ({ id: uuid(900 + n), session_id: session, role: 'user', content: `question ${n}`, created_at: at(days), trace: null });

const ENV = { QUALITY_SAMPLE_TEST_ACCOUNTS: 'support-test@getmindy.invalid', ASK_MINDY_REVIEWER_SALT: 'test-salt-0123456789abcdef' };
const PLANS: Record<string, 'free' | 'paid' | 'unknown'> = {
  'free@customer.invalid': 'free',
  'paid@customer.invalid': 'paid',
  'trial@customer.invalid': 'paid', // appPlanResolver: tri-state trial → paid
  'teamseat@customer.invalid': 'paid', // appPlanResolver: pool payer → paid
  'unknown@customer.invalid': 'unknown',
};
const plan: PlanResolver = async (e) => PLANS[e] ?? 'unknown';

class FakeDb implements ReviewDb {
  labelRows: (LabelRow & Partial<NewLabelRow>)[] = [];
  failLabels = false;
  constructor(public messages: MessageRow[], public sessionRows: SessionRow[], public results: QualityResultRow[] = []) {}
  private ok<T>(data: T[]) { return Promise.resolve({ data, error: null }); }
  private evidenceRows(from: string) { return this.messages.filter((m) => m.role === 'assistant' && m.created_at >= from && (m.trace as { evidence?: unknown } | null)?.evidence != null); }
  evidenceAnswers(from: string) { return this.ok(this.evidenceRows(from)); }
  answersByIds(ids: string[], from: string) { return this.ok(this.evidenceRows(from).filter((m) => ids.includes(m.id))); }
  sessions(ids: string[]) { return this.ok(this.sessionRows.filter((s) => ids.includes(s.id))); }
  questions(ids: string[], from: string) { return this.ok(this.messages.filter((m) => m.role === 'user' && ids.includes(m.session_id) && m.created_at >= from)); }
  sampleResults(ids: string[]) { return this.ok(this.results.filter((r) => ids.includes(r.message_id))); }
  labels(q: { messageIds?: string[]; since?: string }) {
    if (this.failLabels) return Promise.resolve({ data: null, error: { message: 'down' } });
    return this.ok(this.labelRows.filter((l) => (!q.messageIds || q.messageIds.includes(l.message_id)) && (!q.since || l.labelled_at >= q.since)));
  }
  insertLabel(row: NewLabelRow) {
    const id = this.labelRows.length + 1;
    this.labelRows.push({ ...row, id, labelled_at: new Date(NOW.getTime() + id * 1000).toISOString(), superseded_by: null });
    return Promise.resolve({ data: { id }, error: null });
  }
  supersede(messageId: string, newId: number) {
    for (const l of this.labelRows) if (l.message_id === messageId && l.superseded_by === null && l.id !== newId) l.superseded_by = newId;
    return Promise.resolve({ error: null });
  }
}

/** One eligible free-plan turn plus each of the 7 ineligible cases. */
function world() {
  const messages = [
    ans(1, 's-free', 1),
    ans(2, 's-paid', 1),
    ans(3, 's-trial', 1),
    ans(4, 's-team', 1),
    ans(5, 's-unknown', 1),
    ans(6, 's-free', 2, trace({ tool_executions: [{ tool: BUSINESS_INFO_TOOLS.vault[0] }] })),
    ans(7, 's-free', 2, trace({ notices: ['acting_scope:client_workspace'] })),
    ans(8, 's-free', 31),
    ans(9, 's-free', 3, trace({ evidence: undefined })), // purged: evidence stripped
    ans(10, 's-free', 2, trace({ private_docs_read: true })),
    ques(1, 's-free', 1.01),
  ];
  const sessions: SessionRow[] = [
    { id: 's-free', user_email: 'free@customer.invalid' },
    { id: 's-paid', user_email: 'paid@customer.invalid' },
    { id: 's-trial', user_email: 'trial@customer.invalid' },
    { id: 's-team', user_email: 'teamseat@customer.invalid' },
    { id: 's-unknown', user_email: 'unknown@customer.invalid' },
  ];
  return new FakeDb(messages, sessions);
}
const opts = { now: NOW, plan, env: ENV };

describe('queue: the 7 ineligible cases never reach it', () => {
  it('only the eligible free-plan own-workspace turn is queued; paid, trial, Team seat, plan_unknown, business-info, client workspace, >30-day and purged are excluded', async () => {
    const q = await buildQueue(world(), { ...opts, limit: 50 });
    expect(q.ok).toBe(true);
    if (!q.ok) return;
    expect(q.items.map((i) => i.message_id)).toEqual([uuid(1)]);
    expect(q.excluded).toMatchObject({ paid_plan: 3, plan_unknown: 1, business_info: 2, not_own_workspace: 1 });
    expect(q.items[0]).toMatchObject({ account: 'account_1', basis: 'free_plan', question: 'question 1', answer: 'answer 1', evidence: EV });
    expect(JSON.stringify(q)).not.toContain('@');
  });

  it('a read error is an error, never an empty queue', async () => {
    const db = world();
    db.evidenceAnswers = () => Promise.resolve({ data: null, error: { message: 'timeout' } });
    expect((await buildQueue(db, { ...opts, limit: 50 })).ok).toBe(false);
  });

  it('labels unreadable → error (never show a possibly-labelled turn as new)', async () => {
    const db = world();
    db.failLabels = true;
    expect((await buildQueue(db, { ...opts, limit: 50 })).ok).toBe(false);
  });
});

describe('queue order and truncation', () => {
  it('failed first, then unknown, then stratified passes, then unscored; labelled items leave; truncation surfaced', async () => {
    const msgs = [1, 2, 3, 4, 5, 6].map((n) => ans(n, 's-free', n * 0.1, trace({ answer: { model: n % 2 ? 'model-a' : 'model-b' }, ...(n === 2 ? { evidence: ['find_opportunities: xyz… [cut]'] } : {}) })));
    const db = new FakeDb(msgs, [{ id: 's-free', user_email: 'free@customer.invalid' }], [
      { message_id: uuid(5), failed: false, unknown_reason: null, evidence_truncated: false, deterministic_flags: {} },
      { message_id: uuid(1), failed: false, unknown_reason: null, evidence_truncated: false, deterministic_flags: {} },
      { message_id: uuid(3), failed: false, unknown_reason: null, evidence_truncated: false, deterministic_flags: {} },
      { message_id: uuid(4), failed: false, unknown_reason: 'no judge configured', evidence_truncated: false, deterministic_flags: {} },
      { message_id: uuid(2), failed: true, unknown_reason: null, evidence_truncated: true, deterministic_flags: { unsupported_absence: 1 } },
    ]);
    await writeLabel(db, 'reviewer@govcongiants.com', { message_id: uuid(5), verdict: 'pass' }, opts);
    const q = await buildQueue(db, { ...opts, limit: 50 });
    if (!q.ok) throw new Error(q.error);
    expect(q.items.map((i) => [i.message_id, i.tier])).toEqual([
      [uuid(2), 'sample_failed'], [uuid(4), 'sample_unknown'], [uuid(1), 'sample_pass'], [uuid(3), 'sample_pass'], [uuid(6), 'unscored'],
    ]);
    expect(q.items[0].evidence_truncated).toBe(true);
    expect(q.labelled).toBe(1);
  });
});

describe('labels', () => {
  it('reviewer_handle is opaque and never contains @; it is stable per reviewer and never the email', async () => {
    const h = reviewerHandle('Reviewer@govcongiants.com', ENV)!;
    expect(h).toMatch(/^reviewer_[0-9a-f]{16}$/);
    expect(h).not.toContain('@');
    expect(reviewerHandle('reviewer@govcongiants.com', ENV)).toBe(h);
    expect(reviewerHandle('other@govcongiants.com', ENV)).not.toBe(h);
    expect(reviewerHandle('x@govcongiants.com', {})).toBeNull();
    expect(reviewerHandle('x@govcongiants.com', { SUPABASE_SERVICE_ROLE_KEY: '0123456789abcdef0123456789abcdef' })).toBeNull();
    expect(reviewerHandle('x@govcongiants.com', { ASK_MINDY_REVIEWER_SALT: '   ' })).toBeNull();
  });

  it('a note with an email or a phone number is rejected and nothing is stored; >500 chars rejected', async () => {
    for (const bad of ['call them at 571-555-0123', 'owner is jane@customer.invalid', 'x'.repeat(501), 'UEI: ABCDEFGHJK12']) {
      const db = world();
      const r = await writeLabel(db, 'reviewer@govcongiants.com', { message_id: uuid(1), verdict: 'fail', earliest_wrong_step: 'grounding_entity', free_text_reason: bad }, opts);
      expect(r).toMatchObject({ ok: false, status: 422 });
      expect(db.labelRows).toHaveLength(0);
    }
    expect(checkNote('named the wrong incumbent for the Navy recompete')).toEqual({ ok: true, note: 'named the wrong incumbent for the Navy recompete' });
  });

  it('stores an opaque handle and server-derived metadata, never an address', async () => {
    const db = world();
    const r = await writeLabel(db, 'reviewer@govcongiants.com', { message_id: uuid(1), verdict: 'fail', earliest_wrong_step: 'grounding_number', failure_class: 'other_unclassified', free_text_reason: 'figure not in evidence' }, opts);
    expect(r).toMatchObject({ ok: true });
    expect(db.labelRows[0]).toMatchObject({ verdict: 'fail', taxonomy_version: 'open_coding_v0', evidence_basis: 'free_plan', answering_model: 'claude-opus-5-5', source: 'organic', evidence_truncated: false });
    expect(JSON.stringify(db.labelRows)).not.toContain('@');
  });

  it('invalid labels are rejected by the taxonomy validator', async () => {
    const db = world();
    expect(await writeLabel(db, 'r@govcongiants.com', { message_id: uuid(1), verdict: 'fail' }, opts)).toMatchObject({ ok: false, status: 422 });
    expect(await writeLabel(db, 'r@govcongiants.com', { message_id: uuid(1), verdict: 'pass', earliest_wrong_step: 'routing' }, opts)).toMatchObject({ ok: false, status: 422 });
    expect(await writeLabel(db, 'r@govcongiants.com', { message_id: uuid(1), verdict: 'fail', earliest_wrong_step: 'routing', failure_class: 'made_up' }, opts)).toMatchObject({ ok: false, status: 422 });
    expect(db.labelRows).toHaveLength(0);
  });

  it('an ineligible message cannot be labelled (paid owner, purged)', async () => {
    const db = world();
    expect(await writeLabel(db, 'r@govcongiants.com', { message_id: uuid(2), verdict: 'pass' }, opts)).toMatchObject({ ok: false, status: 404 });
    expect(await writeLabel(db, 'r@govcongiants.com', { message_id: uuid(9), verdict: 'pass' }, opts)).toMatchObject({ ok: false, status: 404 });
    expect(db.labelRows).toHaveLength(0);
  });

  it('a re-label inserts a new row and supersedes the earlier one', async () => {
    const db = world();
    await writeLabel(db, 'r@govcongiants.com', { message_id: uuid(1), verdict: 'pass' }, opts);
    await writeLabel(db, 'r@govcongiants.com', { message_id: uuid(1), verdict: 'cannot_verify', earliest_wrong_step: 'unknown' }, opts);
    expect(db.labelRows.map((l) => [l.id, l.verdict, l.superseded_by])).toEqual([[1, 'pass', 2], [2, 'cannot_verify', null]]);
  });
});

describe('purge', () => {
  it('purged evidence removes the item from the queue while its label row stays', async () => {
    const db = world();
    await writeLabel(db, 'r@govcongiants.com', { message_id: uuid(1), verdict: 'fail', earliest_wrong_step: 'routing', free_text_reason: 'wrong tool' }, opts);
    // the evidence purge strips trace.evidence
    db.messages = db.messages.map((m) => (m.id === uuid(1) ? { ...m, trace: { ...(m.trace as object), evidence: undefined } } : m));
    const el = await eligibleItems(db, opts);
    expect(el.items.map((i) => i.message_id)).not.toContain(uuid(1));
    const q = await buildQueue(db, { ...opts, limit: 50 });
    expect(q.ok && q.items.map((i) => i.message_id)).toEqual([]);
    expect(db.labelRows).toHaveLength(1);
    const ex = await buildExport(db, opts);
    expect(ex).toMatchObject({ ok: true, rows: [], labels: 1, withheld: 1 });
  });
});

describe('export', () => {
  it("matches label-mine's validateLabelExport, only eligible + unpurged messages, no address", async () => {
    const db = world();
    db.messages.push(ans(11, 's-free', 1.5), ques(11, 's-free', 1.6));
    await writeLabel(db, 'r@govcongiants.com', { message_id: uuid(1), verdict: 'pass' }, opts);
    await writeLabel(db, 'r@govcongiants.com', { message_id: uuid(1), verdict: 'fail', earliest_wrong_step: 'grounding_entity' }, opts);
    await writeLabel(db, 'r@govcongiants.com', { message_id: uuid(11), verdict: 'cannot_verify', earliest_wrong_step: null }, opts);
    // a label whose owner has since become paid is withheld
    db.labelRows.push({ id: 99, message_id: uuid(2), labelled_at: at(0.5), verdict: 'fail', taxonomy_version: 'open_coding_v0', failure_class: null, earliest_wrong_step: 'routing', source: 'organic', superseded_by: null });
    const ex = await buildExport(db, opts);
    if (!ex.ok) throw new Error(ex.error);
    expect(validateLabelExport(ex.rows)).toMatchObject({ ok: true });
    expect(ex.rows.map((r) => r.message_id).sort()).toEqual([uuid(1), uuid(1), uuid(11)]);
    expect(ex.withheld).toBe(1);
    expect(ex.rows.find((r) => r.verdict === 'fail')).toMatchObject({ question: 'question 1', answer: 'answer 1', tools: [{ tool: 'find_opportunities', result_excerpt: '{"items":[{"title":"Navy IT support"}]}' }] });
    expect(JSON.stringify(ex.rows)).not.toContain('@');
  });
});

describe('failure paths: missing table, insert error, supersede failure', () => {
  const MISSING = { message: "Could not find the table 'public.ask_mindy_answer_labels' in the schema cache" };

  it('missing label table: buildQueue, buildExport and writeLabel fail loudly with the real reason, never an empty result', async () => {
    const db = world();
    db.labels = () => Promise.resolve({ data: null, error: MISSING });
    const q = await buildQueue(db, { ...opts, limit: 50 });
    expect(q).toMatchObject({ ok: false });
    expect(!q.ok && q.error).toContain('Could not find the table');
    const ex = await buildExport(db, opts);
    expect(ex).toMatchObject({ ok: false });
    expect(!ex.ok && ex.error).toContain('Could not find the table');
    db.insertLabel = () => Promise.resolve({ data: null, error: MISSING });
    const w = await writeLabel(db, 'r@govcongiants.com', { message_id: uuid(1), verdict: 'pass' }, opts);
    expect(w).toMatchObject({ ok: false, status: 500 });
    expect(!w.ok && w.error).toContain('Could not find the table');
  });

  it('missing quality-sample table: the queue is an error naming it, not a queue without scores', async () => {
    const db = world();
    db.sampleResults = () => Promise.resolve({ data: null, error: { message: "Could not find the table 'public.ask_mindy_quality_sample_results' in the schema cache" } });
    const q = await buildQueue(db, { ...opts, limit: 50 });
    expect(!q.ok && q.error).toMatch(/^quality sample: Could not find the table/);
  });

  it('insert error: 500 "label not stored", nothing is superseded and nothing else is written', async () => {
    const db = world();
    await writeLabel(db, 'r@govcongiants.com', { message_id: uuid(1), verdict: 'pass' }, opts);
    const supersede = vi.spyOn(db, 'supersede');
    db.insertLabel = () => Promise.resolve({ data: null, error: { message: 'duplicate key value' } });
    const w = await writeLabel(db, 'r@govcongiants.com', { message_id: uuid(1), verdict: 'cannot_verify', earliest_wrong_step: 'unknown' }, opts);
    expect(w).toEqual({ ok: false, status: 500, error: 'label not stored: duplicate key value' });
    expect(supersede).not.toHaveBeenCalled();
    expect(db.labelRows.map((l) => [l.id, l.superseded_by])).toEqual([[1, null]]);
  });

  it('insert returning no id is an error, never success', async () => {
    const db = world();
    db.insertLabel = () => Promise.resolve({ data: null, error: null });
    expect(await writeLabel(db, 'r@govcongiants.com', { message_id: uuid(1), verdict: 'pass' }, opts)).toEqual({ ok: false, status: 500, error: 'label not stored: no id returned' });
  });

  it('supersede failure: 500 that says the earlier labels were NOT superseded; a retry then supersedes both older rows', async () => {
    const db = world();
    await writeLabel(db, 'r@govcongiants.com', { message_id: uuid(1), verdict: 'pass' }, opts);
    const real = db.supersede.bind(db);
    db.supersede = () => Promise.resolve({ error: { message: 'connection reset' } });
    const w = await writeLabel(db, 'r@govcongiants.com', { message_id: uuid(1), verdict: 'cannot_verify', earliest_wrong_step: 'unknown' }, opts);
    expect(w).toMatchObject({ ok: false, status: 500 });
    expect(!w.ok && w.error).toBe('label 2 stored, but earlier labels were NOT marked superseded: connection reset');
    expect(db.labelRows.filter((l) => l.superseded_by === null).map((l) => l.id)).toEqual([1, 2]); // both active until a retry
    db.supersede = real;
    const retry = await writeLabel(db, 'r@govcongiants.com', { message_id: uuid(1), verdict: 'cannot_verify', earliest_wrong_step: 'unknown' }, opts);
    expect(retry).toMatchObject({ ok: true, id: 3 });
    expect(db.labelRows.filter((l) => l.superseded_by === null).map((l) => l.id)).toEqual([3]);
  });
});
