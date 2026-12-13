/**
 * review-db: every `.in(...)` list is sent in chunks of at most 100 ids, every read pages to the end (PostgREST returns
 * at most 1,000 rows per response, silently), and `supersede` only ever points an OLDER row at a NEWER one.
 * The fake client enforces the 1,000-row cap and a URL-length budget exactly as the gateway would.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

const h = vi.hoisted(() => ({ client: null as unknown }));
vi.mock('@/lib/supabase/server-clients', () => ({ getWriteClient: () => h.client }));

import { IN_CHUNK, MAX_PAGES, PAGE, chunk, supabaseReviewDb } from './review-db';
import { buildExport, buildQueue } from './review-queue';

type Row = Record<string, unknown>;
const URL_BUDGET = 8 * 1024; // the smallest GET URL limit between a browser-less client and PostgREST

class FakeClient {
  tables: Record<string, Row[]> = {};
  requests: { table: string; in: Record<string, string[]>; range: [number, number] | null; order: string[]; lt: Record<string, unknown> }[] = [];
  updates: { table: string; values: Row; filters: string[] }[] = [];
  failTable: string | null = null;
  failMessage = 'boom';
  from(table: string) { return new Query(this, table); }
}

class Query implements PromiseLike<{ data: Row[] | null; error: { message: string } | null }> {
  private ins: Record<string, string[]> = {};
  private eqs: [string, unknown][] = [];
  private gtes: [string, string][] = [];
  private lts: [string, number][] = [];
  private isNulls: string[] = [];
  private orders: [string, boolean][] = [];
  private lim = Infinity;
  private rng: [number, number] | null = null;
  private patch: Row | null = null;
  private inserted: Row | null = null;
  private filters: string[] = [];
  constructor(private c: FakeClient, private table: string) {}
  select() { return this; }
  update(v: Row) { this.patch = v; return this; }
  insert(v: Row) { this.inserted = v; return this; }
  single() { return this; }
  not() { return this; }
  in(col: string, vals: string[]) { this.ins[col] = vals; return this; }
  eq(col: string, v: unknown) { this.eqs.push([col, v]); this.filters.push(`eq:${col}`); return this; }
  gte(col: string, v: string) { this.gtes.push([col, v]); return this; }
  lt(col: string, v: number) { this.lts.push([col, v]); this.filters.push(`lt:${col}:${v}`); return this; }
  neq(col: string) { this.filters.push(`neq:${col}`); return this; }
  is(col: string) { this.isNulls.push(col); return this; }
  order(col: string, o: { ascending: boolean }) { this.orders.push([col, o.ascending]); return this; }
  limit(n: number) { this.lim = n; return this; }
  range(a: number, b: number) { this.rng = [a, b]; return this; }
  then<A, B>(ok?: ((v: { data: Row[] | null; error: { message: string } | null }) => A | PromiseLike<A>) | null, bad?: ((e: unknown) => B | PromiseLike<B>) | null) {
    return Promise.resolve(this.run()).then(ok, bad);
  }
  private run(): { data: Row[] | null; error: { message: string } | null } {
    const url = Object.entries(this.ins).map(([k, v]) => `${k}=in.(${v.join(',')})`).join('&');
    if (url.length > URL_BUDGET) return { data: null, error: { message: `URI too long (${url.length})` } };
    this.c.requests.push({ table: this.table, in: this.ins, range: this.rng, order: this.orders.map(([k]) => k), lt: Object.fromEntries(this.lts) });
    if (this.c.failTable === this.table) return { data: null, error: { message: this.c.failMessage } };
    if (this.inserted) {
      const t = (this.c.tables[this.table] ??= []);
      const id = t.length + 1;
      t.push({ ...this.inserted, id });
      return { data: { id } as unknown as Row[], error: null };
    }
    let rows = (this.c.tables[this.table] ?? []).slice();
    if (this.patch) {
      const hit = rows.filter((r) => this.matches(r));
      this.c.updates.push({ table: this.table, values: this.patch, filters: this.filters });
      for (const r of hit) Object.assign(r, this.patch);
      return { data: null, error: null };
    }
    rows = rows.filter((r) => this.matches(r));
    for (const [col, asc] of [...this.orders].reverse()) rows.sort((x, y) => (asc ? 1 : -1) * (x[col] === y[col] ? 0 : (x[col] as string | number) < (y[col] as string | number) ? -1 : 1));
    const from = this.rng?.[0] ?? 0;
    const to = this.rng ? this.rng[1] + 1 : Infinity;
    return { data: rows.slice(from, Math.min(to, from + PAGE, this.lim === Infinity ? Infinity : from + this.lim)), error: null };
  }
  private matches(r: Row) {
    return Object.entries(this.ins).every(([k, v]) => v.includes(r[k] as string))
      && this.eqs.every(([k, v]) => r[k] === v)
      && this.gtes.every(([k, v]) => (r[k] as string) >= v)
      && this.lts.every(([k, v]) => (r[k] as number) < v)
      && this.isNulls.every((k) => r[k] === null);
  }
}

const uuid = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const NOW = new Date('2031-03-15T12:00:00Z');
const iso = (secs: number) => new Date(NOW.getTime() - 3_600_000 + secs * 1000).toISOString();
let c: FakeClient;
beforeEach(() => { c = new FakeClient(); h.client = c; });

describe('chunk', () => {
  it('splits into batches of at most 100', () => {
    const xs = Array.from({ length: 250 }, (_, i) => i);
    expect(chunk(xs).map((x) => x.length)).toEqual([100, 100, 50]);
    expect(chunk([])).toEqual([]);
    expect(IN_CHUNK).toBe(100);
  });
});

describe('chunked .in(...) lists, past 100 ids, nothing dropped', () => {
  it('sessions, answersByIds, sampleResults, questions and labels each send ≤100 ids per request and return every row', async () => {
    const N = 1234;
    const ids = Array.from({ length: N }, (_, i) => uuid(i + 1));
    c.tables.mindy_chat_sessions = ids.map((id) => ({ id, user_email: `u${id}@x.invalid` }));
    c.tables.mindy_chat_messages = [
      ...ids.map((id, i) => ({ id, session_id: id, role: 'assistant', content: 'a', created_at: iso(i), trace: { evidence: [] } })),
      ...ids.map((id, i) => ({ id: uuid(10_000 + i), session_id: id, role: 'user', content: 'q', created_at: iso(i), trace: null })),
    ];
    c.tables.ask_mindy_quality_sample_results = ids.map((id) => ({ message_id: id, failed: false }));
    c.tables.ask_mindy_answer_labels = ids.map((id, i) => ({ id: i + 1, message_id: id, labelled_at: iso(i), superseded_by: null }));
    const db = supabaseReviewDb();
    const since = iso(-1000);

    const [s, a, q, r, l] = await Promise.all([
      db.sessions(ids), db.answersByIds(ids, since), db.questions(ids, since), db.sampleResults(ids), db.labels({ messageIds: ids }),
    ]);
    for (const res of [s, a, q, r, l]) expect(res.error).toBeNull();
    expect(s.data).toHaveLength(N);
    expect(a.data).toHaveLength(N);
    expect(q.data).toHaveLength(N);
    expect(r.data).toHaveLength(N);
    expect(l.data).toHaveLength(N);
    const widest = Math.max(...c.requests.flatMap((x) => Object.values(x.in).map((v) => v.length)));
    expect(widest).toBeLessThanOrEqual(100);
    expect(c.requests.length).toBeGreaterThanOrEqual(Math.ceil(N / 100) * 5);
  });

  it('exactly the same ids (no duplicates, no gaps) come back across chunk edges', async () => {
    const ids = Array.from({ length: 201 }, (_, i) => uuid(i + 1));
    c.tables.mindy_chat_sessions = ids.map((id) => ({ id, user_email: 'e' }));
    const r = await supabaseReviewDb().sessions(ids);
    expect((r.data ?? []).map((x) => x.id).sort()).toEqual([...ids].sort());
  });

  it('an error on any chunk is an error, never a partial result', async () => {
    const ids = Array.from({ length: 250 }, (_, i) => uuid(i + 1));
    c.failTable = 'mindy_chat_sessions';
    const r = await supabaseReviewDb().sessions(ids);
    expect(r.data).toBeNull();
    expect(r.error?.message).toBe('boom');
  });
});

describe('a failed chunk reports a real reason, never an empty one', () => {
  it('an empty PostgREST message becomes "read failed (no reason given)" on every read', async () => {
    const ids = Array.from({ length: 250 }, (_, i) => uuid(i + 1));
    const db = supabaseReviewDb();
    const reads: [string, () => PromiseLike<{ data: unknown[] | null; error: { message: string } | null }>][] = [
      ['mindy_chat_sessions', () => db.sessions(ids)],
      ['mindy_chat_messages', () => db.questions(ids, iso(0))],
      ['mindy_chat_messages', () => db.answersByIds(ids, iso(0))],
      ['mindy_chat_messages', () => db.evidenceAnswers(iso(0))],
      ['ask_mindy_quality_sample_results', () => db.sampleResults(ids)],
      ['ask_mindy_answer_labels', () => db.labels({ messageIds: ids })],
      ['ask_mindy_answer_labels', () => db.labels({ since: iso(0) })],
    ];
    for (const [table, read] of reads) {
      c.failTable = table; c.failMessage = '';
      const r = await read();
      expect(r.data).toBeNull();
      expect(r.error?.message).toBe('read failed (no reason given)');
    }
  });

  it('a real message is kept as is, from the first failing chunk', async () => {
    c.failTable = 'mindy_chat_sessions'; c.failMessage = 'URI too long';
    expect((await supabaseReviewDb().sessions(Array.from({ length: 250 }, (_, i) => uuid(i + 1)))).error?.message).toBe('URI too long');
    expect(c.requests).toHaveLength(1); // stops at the first failing chunk
  });

  it('a thrown error (fetch failed) becomes its message; a throw with no message gets the fallback', async () => {
    const db = supabaseReviewDb();
    vi.spyOn(c, 'from').mockImplementation(() => { throw new Error('fetch failed'); });
    expect(await db.sessions([uuid(1)])).toEqual({ data: null, error: { message: 'fetch failed' } });
    expect(await db.evidenceAnswers(iso(0))).toEqual({ data: null, error: { message: 'fetch failed' } });
    vi.spyOn(c, 'from').mockImplementation(() => { throw new Error(''); });
    expect((await db.labels({})).error?.message).toBe('read failed (no reason given)');
  });

  it('insertLabel and supersede errors are readable too', async () => {
    const db = supabaseReviewDb();
    c.failTable = 'ask_mindy_answer_labels'; c.failMessage = '';
    expect((await db.supersede('m', 5)).error?.message).toBe('read failed (no reason given)');
    expect((await db.insertLabel({} as never)).error?.message).toBe('read failed (no reason given)');
    c.failMessage = 'permission denied';
    expect((await db.insertLabel({} as never)).error?.message).toBe('permission denied');
    c.failTable = null;
    expect(await db.insertLabel({ message_id: 'm' } as never)).toEqual({ data: { id: 1 }, error: null });
  });
});

describe('no silent 1,000-row truncation', () => {
  it('labels past 1,000 rows are all returned, oldest first, with the id as tie-break', async () => {
    c.tables.ask_mindy_answer_labels = Array.from({ length: 2500 }, (_, i) => ({ id: i + 1, message_id: uuid(i + 1), labelled_at: iso(Math.floor(i / 5)), superseded_by: null }));
    const r = await supabaseReviewDb().labels({ since: iso(-100) });
    expect(r.error).toBeNull();
    expect(r.data).toHaveLength(2500);
    expect(new Set(r.data!.map((x) => x.id)).size).toBe(2500);
    expect(r.data!.map((x) => x.id)).toEqual(Array.from({ length: 2500 }, (_, i) => i + 1));
    const paged = c.requests.filter((x) => x.table === 'ask_mindy_answer_labels');
    expect(paged.map((x) => x.range)).toEqual([[0, 999], [1000, 1999], [2000, 2999]]);
    expect(paged[0].order).toEqual(['labelled_at', 'id']);
  });

  it('exactly 1,000 rows costs one more (empty) page, so a full page is never mistaken for the end', async () => {
    c.tables.ask_mindy_answer_labels = Array.from({ length: 1000 }, (_, i) => ({ id: i + 1, message_id: uuid(i + 1), labelled_at: iso(i), superseded_by: null }));
    const r = await supabaseReviewDb().labels({ since: iso(-100) });
    expect(r.data).toHaveLength(1000);
    expect(c.requests).toHaveLength(2);
  });

  it('questions past 1,000 rows for the sessions in one chunk are all returned', async () => {
    c.tables.mindy_chat_messages = Array.from({ length: 1500 }, (_, i) => ({ id: uuid(i + 1), session_id: uuid(1), role: 'user', content: 'q', created_at: iso(i), trace: null }));
    const r = await supabaseReviewDb().questions([uuid(1)], iso(-100));
    expect(r.data).toHaveLength(1500);
    expect(r.data![0].created_at >= r.data![1499].created_at).toBe(true);
  });

  it('a read that would exceed the page ceiling is an error, not a truncation', async () => {
    c.tables.ask_mindy_answer_labels = Array.from({ length: (MAX_PAGES + 1) * PAGE }, (_, i) => ({ id: i + 1, message_id: uuid(1), labelled_at: iso(0), superseded_by: null }));
    const r = await supabaseReviewDb().labels({});
    expect(r.data).toBeNull();
    expect(r.error?.message).toMatch(/partial read/);
  });
});

describe('queue and export stay correct past 1,000 labels and 100 ids', () => {
  const EV = ['find_opportunities: {"items":[]}'];
  function world(n: number) {
    const ids = Array.from({ length: n }, (_, i) => uuid(i + 1));
    c.tables.mindy_chat_sessions = ids.map((id) => ({ id: `s-${id}`, user_email: 'support-test@getmindy.invalid' }));
    c.tables.mindy_chat_messages = [
      ...ids.map((id, i) => ({ id, session_id: `s-${id}`, role: 'assistant', content: `answer ${i}`, created_at: iso(i), trace: { evidence: EV, tool_executions: [{ tool: 'find_opportunities' }], notices: [] } })),
      ...ids.map((id, i) => ({ id: uuid(50_000 + i), session_id: `s-${id}`, role: 'user', content: `question ${i}`, created_at: iso(i - 1), trace: null })),
    ];
    c.tables.ask_mindy_quality_sample_results = [];
    return ids;
  }
  const env = { QUALITY_SAMPLE_TEST_ACCOUNTS: 'support-test@getmindy.invalid', ASK_MINDY_REVIEWER_SALT: 'test-salt-0123456789abcdef' };
  const plan = async () => 'free' as const;

  it('buildQueue: 1,500 eligible answers with the newest 1,000 labelled still show the 500 older unlabelled ones', async () => {
    const ids = world(1500); // created_at rises with the id: the newest 1,000 are ids 501..1500
    c.tables.ask_mindy_answer_labels = ids.slice(500).map((id, i) => ({ id: i + 1, message_id: id, labelled_at: iso(i), superseded_by: null }));
    const q = await buildQueue(supabaseReviewDb(), { now: NOW, limit: 600, plan, env });
    expect(q.ok).toBe(true);
    if (!q.ok) return;
    expect(q.complete).toBe(true);
    expect(q.eligible).toBe(1500);
    expect(q.labelled).toBe(1000);
    expect(q.items).toHaveLength(500);
    expect(q.items.map((i) => i.message_id).sort()).toEqual(ids.slice(0, 500).sort());
    expect(q.items.every((i) => i.question.startsWith('question'))).toBe(true);
    // the window was paged, not cut: two pages of answers
    const pages = c.requests.filter((x) => x.table === 'mindy_chat_messages' && Object.keys(x.in).length === 0).map((x) => x.range);
    expect(pages).toEqual([[0, 999], [1000, 1999]]);
  });

  it('buildQueue: a window past the page ceiling is an error naming the cause, never a partial queue marked complete', async () => {
    world(3);
    const real = c.tables.mindy_chat_messages[0];
    c.tables.mindy_chat_messages = Array.from({ length: (MAX_PAGES + 1) * PAGE }, (_, i) => ({ ...real, id: uuid(100_000 + i) }));
    const q = await buildQueue(supabaseReviewDb(), { now: NOW, limit: 10, plan, env });
    expect(q.ok).toBe(false);
    expect(!q.ok && q.error).toMatch(/^answers: more than 100000 rows; refusing to return a partial read/);
  });

  it('buildExport: every label past row 1,000 is exported with its question, none withheld', async () => {
    const ids = world(1300);
    c.tables.ask_mindy_answer_labels = ids.map((id, i) => ({ id: i + 1, message_id: id, labelled_at: iso(i), verdict: 'pass', taxonomy_version: 'v0', failure_class: null, earliest_wrong_step: null, source: 'organic', superseded_by: null }));
    const r = await buildExport(supabaseReviewDb(), { now: NOW, plan, env });
    expect(r.ok).toBe(true);
    if (r.ok) {
      expect(r.labels).toBe(1300);
      expect(r.rows).toHaveLength(1300);
      expect(r.withheld).toBe(0);
      expect(r.rows.every((x) => x.question.startsWith('question'))).toBe(true);
    }
  });
});

describe('supersede ordering', () => {
  it('only rows with a LOWER id than the new label are superseded (lt, never neq), and only active ones', async () => {
    c.tables.ask_mindy_answer_labels = [
      { id: 9, message_id: 'm', superseded_by: null },
      { id: 10, message_id: 'm', superseded_by: null },
      { id: 11, message_id: 'm', superseded_by: null },
      { id: 12, message_id: 'm', superseded_by: 7 },
      { id: 13, message_id: 'other', superseded_by: null },
    ];
    const r = await supabaseReviewDb().supersede('m', 11);
    expect(r.error).toBeNull();
    const by = (id: number) => c.tables.ask_mindy_answer_labels.find((x) => x.id === id)!.superseded_by;
    expect([by(9), by(10), by(11), by(12), by(13)]).toEqual([11, 11, null, 7, null]);
    expect(c.updates[0].filters).toContain('lt:id:11');
    expect(c.updates[0].filters.some((f) => f.startsWith('neq'))).toBe(false);
  });

  it('two concurrent saves can never supersede each other: exactly one active label remains', async () => {
    c.tables.ask_mindy_answer_labels = [
      { id: 10, message_id: 'm', superseded_by: null },
      { id: 11, message_id: 'm', superseded_by: null },
    ];
    const db = supabaseReviewDb();
    await Promise.all([db.supersede('m', 10), db.supersede('m', 11)]);
    const active = c.tables.ask_mindy_answer_labels.filter((x) => x.superseded_by === null);
    expect(active.map((x) => x.id)).toEqual([11]);
    expect(c.tables.ask_mindy_answer_labels.find((x) => x.id === 10)!.superseded_by).toBe(11);
  });
});
