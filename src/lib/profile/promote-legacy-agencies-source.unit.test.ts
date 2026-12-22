import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  createPromotionDb,
  parsePromotionArgs,
  planPromotions,
  readWrittenRows,
  runPromotion,
  runRollback,
  toPgArrayLiteral,
  type LegacyRow,
  type PromotionDb,
  type PromotionSupabase,
  type SetSourceRequest,
} from '../../../scripts/promote-legacy-agencies-source';

const LOCAL = 'http://localhost:54321';
const PRODUCTION = 'https://project.supabase.co';
const addr = (n: string) => `${n}@example.invalid`;

const TYPED = ['DHS', 'HHS', 'DOJ'];
const DERIVED = [
  'Federal Aviation Administration',
  'U.S. Secret Service',
  'Securities and Exchange Commission',
  'Department of Veterans Affairs',
];

/** A table that enforces the same compare-and-set the real UPDATE does. */
interface TableRow {
  user_email: string;
  agencies: string[];
  agencies_source: string | null;
  updated_at: string;
}

function makeTable(rows: LegacyRow[], stamp?: (sent: string) => string) {
  const keepOthers = new Set<string>();
  const table = new Map<string, TableRow>(
    rows.map((r) => [r.user_email, { user_email: r.user_email, agencies: [...(r.agencies ?? [])], agencies_source: r.agencies_source, updated_at: '2026-01-01T00:00:00.000Z' }]),
  );
  const calls: SetSourceRequest[] = [];
  const sameSet = (a: string[], b: string[]) => a.every((x) => b.includes(x)) && b.every((x) => a.includes(x));
  const db: PromotionDb = {
    readLegacyRows: async () => [...table.values()].filter((r) => r.agencies_source === null).map(({ user_email, agencies, agencies_source }) => ({ user_email, agencies, agencies_source })),
    readAgencySearches: async () => new Map(),
    setSource: vi.fn(async (req: SetSourceRequest) => {
      calls.push(req);
      const row = table.get(req.email);
      const none = { count: 0, updatedAt: null };
      if (!row) return none;
      if (row.agencies_source !== req.from) return none;
      if (req.from === null && keepOthers.has(req.email)) return none;
      if (!sameSet(row.agencies, req.agencies)) return none;
      if (req.expectUpdatedAt !== undefined && row.updated_at !== req.expectUpdatedAt) return none;
      row.agencies_source = req.to;
      row.updated_at = stamp ? stamp(req.updatedAt) : req.updatedAt;
      return { count: 1, updatedAt: row.updated_at };
    }),
  };
  return { db, calls, table, keepOthers };
}

const rows = (): LegacyRow[] => [
  { user_email: addr('typed-1'), agencies: TYPED, agencies_source: null },
  { user_email: addr('typed-2'), agencies: ['VA'], agencies_source: null },
  { user_email: addr('derived'), agencies: DERIVED, agencies_source: null },
  { user_email: addr('wants-dod'), agencies: ['DoD', 'DHS'], agencies_source: null },
  { user_email: addr('empty'), agencies: [], agencies_source: null },
];

function makeDb(r: LegacyRow[], opts: { changed?: Set<string>; searches?: Map<string, string[]> } = {}) {
  const calls: { email: string; from: unknown; to: unknown; agencies: string[] }[] = [];
  const db: PromotionDb = {
    readLegacyRows: async () => r,
    readAgencySearches: async () => opts.searches ?? new Map(),
    setSource: vi.fn(async ({ email, agencies, from, to, updatedAt }: SetSourceRequest) => {
      calls.push({ email, from, to, agencies });
      return opts.changed?.has(email) ? { count: 0, updatedAt: null } : { count: 1, updatedAt: updatedAt };
    }),
  };
  return { db, calls };
}

describe('scripts/promote-legacy-agencies-source', () => {
  let dir: string;
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-12-22T12:00:00.000Z'));
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'agencies-promo-'));
  });
  afterEach(() => {
    vi.useRealTimers();
    fs.rmSync(dir, { recursive: true, force: true });
  });

  describe('parsePromotionArgs (fail closed)', () => {
    it('parses --go, --limit and --rollback in both `--flag value` and `--flag=value` forms', () => {
      expect(parsePromotionArgs([])).toEqual({ go: false, limit: null, rollback: null });
      expect(parsePromotionArgs(['--go', '--limit', '5'])).toEqual({ go: true, limit: 5, rollback: null });
      expect(parsePromotionArgs(['--go', '--limit=5'])).toEqual({ go: true, limit: 5, rollback: null });
      expect(parsePromotionArgs(['--rollback', 'm.json'])).toEqual({ go: false, limit: null, rollback: 'm.json' });
      expect(parsePromotionArgs(['--rollback=tmp/manifest.json', '--go'])).toEqual({ go: true, limit: null, rollback: 'tmp/manifest.json' });
      expect(parsePromotionArgs(['--go', '--rollback', 'tmp/manifest.json'])).toEqual({ go: true, limit: null, rollback: 'tmp/manifest.json' });
    });

    it('rejects a bad or missing --limit', () => {
      expect(() => parsePromotionArgs(['--limit', '0'])).toThrow(/--limit/);
      expect(() => parsePromotionArgs(['--limit=0'])).toThrow(/--limit/);
      expect(() => parsePromotionArgs(['--limit=-3'])).toThrow(/--limit/);
      expect(() => parsePromotionArgs(['--limit=5abc'])).toThrow(/--limit/);
      expect(() => parsePromotionArgs(['--limit=1.5'])).toThrow(/--limit/);
      expect(() => parsePromotionArgs(['--limit='])).toThrow(/--limit/);
      expect(() => parsePromotionArgs(['--limit'])).toThrow(/--limit/);
      expect(() => parsePromotionArgs(['--limit', '--go'])).toThrow(/--limit/);
    });

    it('a mistyped flag throws instead of being silently ignored (a canary must never become a full run)', () => {
      expect(() => parsePromotionArgs(['--go', '--limt', '5'])).toThrow(/Unknown flag --limt/);
      expect(() => parsePromotionArgs(['--go', '--limt=5'])).toThrow(/Unknown flag --limt/);
      expect(() => parsePromotionArgs(['--GO'])).toThrow(/Unknown flag/);
      expect(() => parsePromotionArgs(['--dry-run'])).toThrow(/Unknown flag/);
    });

    it('rejects stray positionals, single-dash tokens, repeated flags and a value on --go', () => {
      expect(() => parsePromotionArgs(['--go', '5'])).toThrow(/Unexpected argument/);
      expect(() => parsePromotionArgs(['-go'])).toThrow(/Unexpected argument/);
      expect(() => parsePromotionArgs(['--limit', '5', '5'])).toThrow(/Unexpected argument/);
      expect(() => parsePromotionArgs(['--go=true'])).toThrow(/takes no value/);
      expect(() => parsePromotionArgs(['--go', '--go'])).toThrow(/twice/);
      expect(() => parsePromotionArgs(['--limit=1', '--limit=2'])).toThrow(/twice/);
      expect(() => parsePromotionArgs(['--rollback'])).toThrow(/--rollback needs a value/);
      expect(() => parsePromotionArgs(['--rollback='])).toThrow(/--rollback needs a value/);
    });

    it('refuses to combine --rollback with --limit (parser and runRollback)', async () => {
      expect(() => parsePromotionArgs(['--rollback', 'm.json', '--limit', '5'])).toThrow(/cannot be combined/);
      expect(() => parsePromotionArgs(['--limit=5', '--rollback=m.json'])).toThrow(/cannot be combined/);
      const { db, calls } = makeTable(rows());
      await expect(
        runRollback('missing.jsonl', { go: true, limit: 5, rollback: 'missing.jsonl' }, LOCAL, db, { log: vi.fn() }),
      ).rejects.toThrow(/cannot be combined/);
      expect(calls).toHaveLength(0);
    });
  });

  describe('toPgArrayLiteral', () => {
    it('double-quotes every element and escapes backslashes and quotes', () => {
      expect(toPgArrayLiteral(['DHS', 'VA'])).toBe('{"DHS","VA"}');
      expect(toPgArrayLiteral([])).toBe('{}');
    });

    it('keeps commas, quotes, backslashes, surrounding spaces and empty strings inside their own element', () => {
      expect(toPgArrayLiteral(['COMMERCE, DEPARTMENT OF'])).toBe('{"COMMERCE, DEPARTMENT OF"}');
      expect(toPgArrayLiteral(['Dept "of" X'])).toBe('{"Dept \\"of\\" X"}');
      expect(toPgArrayLiteral(['a\\b'])).toBe('{"a\\\\b"}');
      expect(toPgArrayLiteral(['a\\"b'])).toBe('{"a\\\\\\"b"}');
      expect(toPgArrayLiteral([' padded ', ''])).toBe('{" padded ",""}');
      expect(toPgArrayLiteral(['{x}', 'NULL', 'a,b'])).toBe('{"{x}","NULL","a,b"}');
    });

    it('round-trips through a Postgres-style array parser', () => {
      const parse = (lit: string): string[] => {
        const out: string[] = [];
        let i = 1;
        while (i < lit.length - 1) {
          expect(lit[i]).toBe('"');
          i++;
          let cur = '';
          while (lit[i] !== '"') {
            if (lit[i] === '\\') i++;
            cur += lit[i++];
          }
          i++;
          out.push(cur);
          if (lit[i] === ',') i++;
        }
        return out;
      };
      const tricky = ['COMMERCE, DEPARTMENT OF', 'He said "hi"', 'back\\slash', ' lead', 'trail ', '', 'a\\"b,c'];
      expect(parse(toPgArrayLiteral(tricky))).toEqual(tricky);
    });
  });

  describe('createPromotionDb (PostgREST query shape)', () => {
    /** A recording query builder: every chained call is logged; awaiting resolves `result`. */
    function fakeClient(results: { data?: unknown; error?: { message: string } | null; count?: number | null }[]) {
      const queries: { method: string; args: unknown[] }[][] = [];
      const client = {
        from: (table: string) => {
          const log: { method: string; args: unknown[] }[] = [{ method: 'from', args: [table] }];
          queries.push(log);
          const result = results.shift() ?? { data: [], error: null, count: null };
          const proxy: unknown = new Proxy({}, {
            get: (_t, prop: string) => {
              if (prop === 'then') return (res: (v: unknown) => void) => res({ error: null, ...result });
              return (...args: unknown[]) => { log.push({ method: prop, args }); return proxy; };
            },
          });
          return proxy;
        },
      } as unknown as PromotionSupabase;
      return { client, queries };
    }

    it('CAS filters carry a safely quoted array literal, even for commas, quotes and backslashes', async () => {
      const agencies = ['COMMERCE, DEPARTMENT OF', 'A "quoted" one', 'back\\slash', ' spaced ', ''];
      const { client, queries } = fakeClient([{ count: 1, data: [{ updated_at: '2026-12-22T00:00:00.123456+00:00' }] }]);
      const res = await createPromotionDb(client).setSource({ email: addr('x'), agencies, from: null, to: 'user_confirmed', updatedAt: '2026-12-22T00:00:00.000Z' });
      expect(res).toEqual({ count: 1, updatedAt: '2026-12-22T00:00:00.123456+00:00' });
      expect(queries[0].find((c) => c.method === 'select')?.args).toEqual(['updated_at']);
      const literal = toPgArrayLiteral(agencies);
      const q = queries[0];
      expect(q.find((c) => c.method === 'contains')?.args).toEqual(['agencies', literal]);
      expect(q.find((c) => c.method === 'containedBy')?.args).toEqual(['agencies', literal]);
      expect(q.find((c) => c.method === 'is')?.args).toEqual(['agencies_source', null]);
      expect(q.some((c) => c.method === 'eq' && c.args[0] === 'updated_at')).toBe(false);
    });

    it('readAgencySearches refuses a page that does not advance instead of looping forever', async () => {
      const stuck = Array.from({ length: 500 }, () => ({ id: 7, user_email: 'a@x.invalid', search_value: 'VA' }));
      const { client } = fakeClient([{ data: stuck }, { data: stuck }]);
      await expect(createPromotionDb(client).readAgencySearches()).rejects.toThrow(/did not advance/);
    });

    it('readAgencySearches pages by keyset on id (no OFFSET) and lowercases the email key', async () => {
      const page1 = Array.from({ length: 500 }, (_, i) => ({ id: i + 1, user_email: 'A@x.invalid', search_value: `s${i}` }));
      const page2 = [{ id: 501, user_email: 'b@x.invalid', search_value: 'VA' }];
      const { client, queries } = fakeClient([{ data: page1 }, { data: page2 }]);
      const map = await createPromotionDb(client).readAgencySearches();
      expect(map.get('a@x.invalid')).toHaveLength(500);
      expect(map.get('b@x.invalid')).toEqual(['VA']);
      expect(queries[0].some((c) => c.method === 'gt')).toBe(false);
      expect(queries[1].find((c) => c.method === 'gt')?.args).toEqual(['id', 500]);
      expect(queries.every((q) => !q.some((c) => c.method === 'range'))).toBe(true);
    });

    it('a promotion write refuses a row whose keep_others is true; a rollback write has no such filter', async () => {
      const { client, queries } = fakeClient([{ count: 1, data: [{ updated_at: 't' }] }, { count: 1, data: [{ updated_at: 't' }] }]);
      const db = createPromotionDb(client);
      await db.setSource({ email: addr('x'), agencies: ['DHS'], from: null, to: 'user_confirmed', updatedAt: 't' });
      await db.setSource({ email: addr('x'), agencies: ['DHS'], from: 'user_confirmed', to: null, updatedAt: 't', expectUpdatedAt: 't' });
      const path = 'aggregated_profile->agency_list_decision->>keep_others';
      expect(queries[0].find((c) => c.method === 'or')?.args).toEqual([`${path}.is.null,${path}.neq.true`]);
      expect(queries[1].some((c) => c.method === 'or')).toBe(false);
    });

    it('readLegacyRows selects aggregated_profile so the planner can see the answer', async () => {
      const { client, queries } = fakeClient([{ data: [] }]);
      await createPromotionDb(client).readLegacyRows();
      expect(String(queries[0].find((c) => c.method === 'select')?.args[0])).toContain('aggregated_profile');
    });

    it('rollback CAS also pins the exact updated_at the backfill wrote', async () => {
      const { client, queries } = fakeClient([{ count: 1, data: [{ updated_at: '2026-12-23T00:00:00.000000+00:00' }] }]);
      await createPromotionDb(client).setSource({
        email: addr('x'), agencies: ['DHS'], from: 'user_confirmed', to: null,
        updatedAt: '2026-12-23T00:00:00.000Z', expectUpdatedAt: '2026-12-22T00:00:00.000Z',
      });
      const eqs = queries[0].filter((c) => c.method === 'eq').map((c) => c.args);
      expect(eqs).toContainEqual(['agencies_source', 'user_confirmed']);
      expect(eqs).toContainEqual(['updated_at', '2026-12-22T00:00:00.000Z']);
    });

    it('a null count is never read as zero or one: setSource throws', async () => {
      const { client } = fakeClient([{ count: null }]);
      await expect(
        createPromotionDb(client).setSource({ email: addr('x'), agencies: ['DHS'], from: null, to: 'user_confirmed', updatedAt: 't' }),
      ).rejects.toThrow(/no count/);
    });

    it('setSource returns the updated_at Postgres returned, and refuses a returned-row count that disagrees with the update count', async () => {
      const ok = fakeClient([{ count: 1, data: [{ updated_at: '2026-12-22T12:00:00.123456+00:00' }] }]);
      expect(await createPromotionDb(ok.client).setSource({ email: addr('x'), agencies: ['DHS'], from: null, to: 'user_confirmed', updatedAt: '2026-12-22T12:00:00.000Z' }))
        .toEqual({ count: 1, updatedAt: '2026-12-22T12:00:00.123456+00:00' });
      const bad = fakeClient([{ count: 1, data: [] }]);
      await expect(
        createPromotionDb(bad.client).setSource({ email: addr('x'), agencies: ['DHS'], from: null, to: 'user_confirmed', updatedAt: 't' }),
      ).rejects.toThrow(/cannot be confirmed/);
    });

    it('a PostgREST error is thrown, not swallowed', async () => {
      const { client } = fakeClient([{ error: { message: 'malformed array literal' }, count: null }]);
      await expect(
        createPromotionDb(client).setSource({ email: addr('x'), agencies: ['DHS'], from: null, to: 'user_confirmed', updatedAt: 't' }),
      ).rejects.toThrow(/malformed array literal/);
    });

    it('readLegacyRows pages by keyset (gt user_email) and drops a repeated email', async () => {
      const page1 = Array.from({ length: 500 }, (_, i) => ({ user_email: `u${String(i).padStart(4, '0')}@x.invalid`, agencies: ['DHS'], agencies_source: null }));
      // The next page repeats the boundary row, as an OFFSET page would after a concurrent insert.
      const page2 = [page1[499], { user_email: 'u9999@x.invalid', agencies: ['VA'], agencies_source: null }];
      const { client, queries } = fakeClient([{ data: page1 }, { data: page2 }]);
      const out = await createPromotionDb(client).readLegacyRows();
      expect(out).toHaveLength(501);
      expect(new Set(out.map((r) => r.user_email)).size).toBe(501);
      expect(queries[0].some((c) => c.method === 'gt')).toBe(false);
      expect(queries[1].find((c) => c.method === 'gt')?.args).toEqual(['user_email', 'u0499@x.invalid']);
      expect(queries.every((q) => !q.some((c) => c.method === 'range'))).toBe(true);
    });

    it('readLegacyRows refuses a page that does not advance instead of looping forever', async () => {
      const stuck = Array.from({ length: 500 }, () => ({ user_email: 'same@x.invalid', agencies: ['DHS'], agencies_source: null }));
      const { client } = fakeClient([{ data: stuck }, { data: stuck }]);
      await expect(createPromotionDb(client).readLegacyRows()).rejects.toThrow(/did not advance/);
    });
  });

  it('plans only customer-authored lists and counts every other row by reason', async () => {
    const { db } = makeDb(rows());
    const { plan, scanned, byReason } = await planPromotions(db);
    expect(scanned).toBe(5);
    expect(plan.map((p) => p.user_email)).toEqual([addr('typed-1'), addr('typed-2')]);
    expect(byReason).toMatchObject({
      customer_authored: 2,
      no_authorship_evidence: 1,
      includes_searched: 0,
      includes_defense: 1,
      empty_list: 1,
    });
  });

  it("a customer's own agency searches are excluded from the evidence", async () => {
    const { db } = makeDb(rows(), { searches: new Map([[addr('typed-2'), ['VA']]]) });
    const { plan } = await planPromotions(db);
    expect(plan.map((p) => p.user_email)).toEqual([addr('typed-1')]);
  });

  it('dry run writes nothing, not even a manifest, on a production host', async () => {
    const { db, calls } = makeDb(rows());
    const log = vi.fn();
    const report = await runPromotion({ go: false, limit: null, rollback: null }, PRODUCTION, db, { manifestDir: dir, log });
    expect(report).toMatchObject({ mode: 'dry-run', planned: 2, written: 0, manifestPath: null });
    expect(calls).toHaveLength(0);
    expect(fs.readdirSync(dir)).toHaveLength(0);
  });

  it('--go writes the manifest first, then compare-and-set updates only agencies_source', async () => {
    const { db, calls } = makeDb(rows());
    const report = await runPromotion({ go: true, limit: null, rollback: null }, LOCAL, db, { manifestDir: dir, log: vi.fn() });
    expect(report).toMatchObject({ mode: 'execute', planned: 2, written: 2, changedSincePlanned: 0 });
    expect(calls.map((c) => [c.email, c.from, c.to])).toEqual([
      [addr('typed-1'), null, 'user_confirmed'],
      [addr('typed-2'), null, 'user_confirmed'],
    ]);
    const lines = fs.readFileSync(report.manifestPath!, 'utf8').trim().split('\n').map((l) => JSON.parse(l));
    expect(lines[0]).toMatchObject({ kind: 'header', version: 2 });
    expect(lines.filter((l) => l.kind === 'planned').map((l) => l.user_email)).toEqual([addr('typed-1'), addr('typed-2')]);
    expect(lines.filter((l) => l.kind === 'written').map((l) => l.user_email)).toEqual([addr('typed-1'), addr('typed-2')]);
  });

  it('a row the customer changed after planning is never overwritten, reported, and NOT recorded as written', async () => {
    const { db } = makeDb(rows(), { changed: new Set([addr('typed-1')]) });
    const report = await runPromotion({ go: true, limit: null, rollback: null }, LOCAL, db, { manifestDir: dir, log: vi.fn() });
    expect(report).toMatchObject({ written: 1, changedSincePlanned: 1 });
    expect(readWrittenRows(report.manifestPath!).written.map((w) => w.user_email)).toEqual([addr('typed-2')]);
  });

  it('a customer who answers "show me others too" is skipped in the plan', async () => {
    const withAnswer: LegacyRow[] = rows().map((r) =>
      r.user_email === addr('typed-1') ? { ...r, aggregated_profile: { agency_list_decision: { keep_others: true } } } : r);
    const { db } = makeDb(withAnswer);
    const { plan, byReason } = await planPromotions(db);
    expect(plan.map((p) => p.user_email)).toEqual([addr('typed-2')]);
    expect(byReason.keeps_others).toBe(1);
  });

  it('an answer given AFTER planning is honoured in the write: the update matches no row, nothing is recorded as written', async () => {
    const t = makeTable(rows());
    const inner = t.db.setSource;
    t.db.setSource = vi.fn(async (req: SetSourceRequest) => {
      if (req.email === addr('typed-1')) t.keepOthers.add(req.email);
      return inner(req);
    });
    const report = await runPromotion({ go: true, limit: null, rollback: null }, LOCAL, t.db, { manifestDir: dir, log: vi.fn() });
    expect(report).toMatchObject({ written: 1, changedSincePlanned: 1 });
    expect(t.table.get(addr('typed-1'))?.agencies_source).toBeNull();
    expect(readWrittenRows(report.manifestPath!).written.map((w) => w.user_email)).toEqual([addr('typed-2')]);
  });

  it('--limit caps a canary run', async () => {
    const { db, calls } = makeDb(rows());
    const report = await runPromotion({ go: true, limit: 1, rollback: null }, LOCAL, db, { manifestDir: dir, log: vi.fn() });
    expect(report.planned).toBe(1);
    expect(calls).toHaveLength(1);
  });

  it('a mid-run failure leaves an exact record of the rows already written', async () => {
    const { db } = makeTable(rows());
    const real = db.setSource;
    let n = 0;
    db.setSource = vi.fn(async (req: SetSourceRequest) => {
      if (++n === 2) throw new Error('connection reset');
      return real(req);
    });
    await expect(
      runPromotion({ go: true, limit: null, rollback: null }, LOCAL, db, { manifestDir: dir, log: vi.fn() }),
    ).rejects.toThrow(/connection reset/);
    const [file] = fs.readdirSync(dir);
    const manifest = readWrittenRows(path.join(dir, file));
    expect(manifest.written.map((w) => w.user_email)).toEqual([addr('typed-1')]);
    expect(manifest.written[0].updated_at).toMatch(/^\d{4}-\d\d-\d\dT/);
  });

  it('rollback refuses a manifest written for a different host', async () => {
    const { db, calls } = makeDb(rows());
    const report = await runPromotion({ go: true, limit: null, rollback: null }, LOCAL, db, { manifestDir: dir, log: vi.fn() });
    const other = makeDb(rows());
    for (const go of [false, true]) {
      await expect(
        runRollback(report.manifestPath!, { go, limit: null, rollback: report.manifestPath }, 'http://127.0.0.1:54399', other.db, { log: vi.fn() }),
      ).rejects.toThrow(/refusing to roll back/);
    }
    expect(other.calls).toHaveLength(0);
    expect(calls).toHaveLength(2);
  });

  describe('rollback only reverts rows this backfill actually wrote', () => {
    const run = async (r: LegacyRow[], tick = { t: Date.parse('2026-12-22T10:00:00.000Z') }) => {
      const t = makeTable(r);
      const now = () => new Date((tick.t += 1000));
      const report = await runPromotion({ go: true, limit: null, rollback: null }, LOCAL, t.db, { manifestDir: dir, log: vi.fn(), now });
      return { ...t, report, now };
    };
    const rollback = (manifest: string, db: PromotionDb, now?: () => Date) =>
      runRollback(manifest, { go: true, limit: null, rollback: manifest }, LOCAL, db, { log: vi.fn(), now });

    it('restores a written row and leaves every other row alone', async () => {
      const { db, table, report, now } = await run(rows());
      expect(table.get(addr('typed-1'))?.agencies_source).toBe('user_confirmed');
      expect(await rollback(report.manifestPath!, db, now)).toEqual({ restored: 2, skipped: 0, mode: 'execute' });
      expect(table.get(addr('typed-1'))?.agencies_source).toBeNull();
      expect(table.get(addr('typed-2'))?.agencies_source).toBeNull();
    });

    it('dry run reports the written count and writes nothing', async () => {
      const { db, calls, report } = await run(rows());
      const before = calls.length;
      expect(await runRollback(report.manifestPath!, { go: false, limit: null, rollback: report.manifestPath }, LOCAL, db, { log: vi.fn() }))
        .toEqual({ restored: 0, skipped: 0, mode: 'dry-run' });
      expect(calls).toHaveLength(before);
    });

    it('a row skipped by the planning CAS (changedSincePlanned) is never reverted, even if the customer later saved user_confirmed with the same list', async () => {
      const t = makeTable(rows());
      // The customer saved between plan and write: the backfill's CAS skips it.
      const inner = t.db.setSource;
      let first = true;
      t.db.setSource = vi.fn(async (req: SetSourceRequest) => {
        if (first && req.email === addr('typed-1')) {
          first = false;
          const row = t.table.get(addr('typed-1'))!;
          row.agencies_source = 'user_confirmed';
          row.updated_at = '2026-12-22T09:59:00.000Z';
        }
        return inner(req);
      });
      const report = await runPromotion({ go: true, limit: null, rollback: null }, LOCAL, t.db, { manifestDir: dir, log: vi.fn() });
      expect(report).toMatchObject({ written: 1, changedSincePlanned: 1 });

      const result = await rollback(report.manifestPath!, t.db);
      expect(result).toEqual({ restored: 1, skipped: 0, mode: 'execute' });
      const customerRow = t.table.get(addr('typed-1'))!;
      expect(customerRow.agencies_source).toBe('user_confirmed');
      expect(customerRow.updated_at).toBe('2026-12-22T09:59:00.000Z');
      expect(t.table.get(addr('typed-2'))?.agencies_source).toBeNull();
    });

    it('a row re-saved by the customer AFTER the backfill (identical list, same provenance) is not reverted', async () => {
      const { db, table, report } = await run(rows());
      const resaved = table.get(addr('typed-1'))!;
      resaved.updated_at = '2026-12-23T08:00:00.000Z';
      const result = await rollback(report.manifestPath!, db);
      expect(result).toEqual({ restored: 1, skipped: 1, mode: 'execute' });
      expect(resaved.agencies_source).toBe('user_confirmed');
      expect(table.get(addr('typed-2'))?.agencies_source).toBeNull();
    });

    it('planned-only lines are never rolled back: a manifest with no written lines reverts nothing', async () => {
      const t = makeTable(rows());
      const failing = vi.fn(async () => { throw new Error('boom'); });
      const realSet = t.db.setSource;
      t.db.setSource = failing;
      await expect(runPromotion({ go: true, limit: null, rollback: null }, LOCAL, t.db, { manifestDir: dir, log: vi.fn() })).rejects.toThrow(/boom/);
      t.db.setSource = realSet;
      // Put the planned rows into 'user_confirmed' as an independent customer save would have.
      for (const e of [addr('typed-1'), addr('typed-2')]) {
        const row = t.table.get(e)!;
        row.agencies_source = 'user_confirmed';
      }
      const [file] = fs.readdirSync(dir);
      const manifest = path.join(dir, file);
      expect(readWrittenRows(manifest).written).toEqual([]);
      expect(await rollback(manifest, t.db)).toEqual({ restored: 0, skipped: 0, mode: 'execute' });
      expect(t.table.get(addr('typed-1'))?.agencies_source).toBe('user_confirmed');
      expect(t.table.get(addr('typed-2'))?.agencies_source).toBe('user_confirmed');
    });

    it('a BEFORE UPDATE trigger that rewrites updated_at cannot break rollback: the manifest records what Postgres stored', async () => {
      const t = makeTable(rows(), (sent) => `${sent.slice(0, -1)}999Z`);
      const report = await runPromotion({ go: true, limit: null, rollback: null }, LOCAL, t.db, { manifestDir: dir, log: vi.fn() });
      const written = readWrittenRows(report.manifestPath!).written;
      expect(written).toHaveLength(2);
      for (const w of written) expect(w.updated_at).toBe(t.table.get(w.user_email)!.updated_at);
      expect(await rollback(report.manifestPath!, t.db)).toEqual({ restored: 2, skipped: 0, mode: 'execute' });
    });

    it('stops when an update succeeds but the stored updated_at is not returned (rollback would be unexact)', async () => {
      const t = makeTable(rows());
      const real = t.db.setSource;
      t.db.setSource = vi.fn(async (req: SetSourceRequest) => ({ ...(await real(req)), updatedAt: null }));
      await expect(
        runPromotion({ go: true, limit: null, rollback: null }, LOCAL, t.db, { manifestDir: dir, log: vi.fn() }),
      ).rejects.toThrow(/stored updated_at was not returned/);
    });

    it('the backfill reports a multi-row match as such, not as a missing updated_at', async () => {
      const t = makeTable(rows());
      t.db.setSource = vi.fn(async () => ({ count: 2, updatedAt: null }));
      await expect(
        runPromotion({ go: true, limit: null, rollback: null }, LOCAL, t.db, { manifestDir: dir, log: vi.fn() }),
      ).rejects.toThrow(/matched 2 rows/);
    });

    it('rollback stops, like the backfill, when one email matches more than one row', async () => {
      const first = await run(rows());
      const multi = makeTable(rows());
      multi.db.setSource = vi.fn(async () => ({ count: 2, updatedAt: null }));
      await expect(rollback(first.report.manifestPath!, multi.db)).rejects.toThrow(/matched 2 rows/);
    });

    it('the manifest path the script writes is gitignored (it holds customer emails in a public repo)', async () => {
      const { db, report } = await run(rows());
      void db;
      const rel = path.join('tmp', path.basename(report.manifestPath!));
      expect(() => execFileSync('git', ['check-ignore', '-q', rel], { cwd: process.cwd() })).not.toThrow();
      expect(() => execFileSync('git', ['check-ignore', '-q', 'tmp/agencies-source-promotion-2026-12-22T00-00-00-000Z.json'], { cwd: process.cwd() })).not.toThrow();
    });

    it('a hand-edited line that lacks written:true or an updated_at is not trusted', () => {
      const file = path.join(dir, 'm.jsonl');
      const header = JSON.stringify({ kind: 'header', version: 2, host: 'localhost', createdAt: 'x' });
      fs.writeFileSync(file, [
        header,
        JSON.stringify({ kind: 'written', written: false, user_email: addr('a'), agencies: ['DHS'], updated_at: 't' }),
        JSON.stringify({ kind: 'planned', user_email: addr('b'), agencies: ['DHS'] }),
      ].join('\n'));
      expect(readWrittenRows(file).written).toEqual([]);
      fs.writeFileSync(file, [header, JSON.stringify({ kind: 'written', written: true, user_email: addr('a'), agencies: ['DHS'] })].join('\n'));
      expect(() => readWrittenRows(file)).toThrow(/malformed written row/);
    });

    it('refuses a manifest that is not the v2 format or has a corrupt line', () => {
      const file = path.join(dir, 'old.json');
      fs.writeFileSync(file, JSON.stringify({ host: 'localhost', rows: [{ user_email: addr('a'), agencies: ['DHS'] }] }));
      expect(() => readWrittenRows(file)).toThrow(/Not a v2 promotion manifest/);
      fs.writeFileSync(file, `${JSON.stringify({ kind: 'header', version: 2, host: 'localhost' })}\n{oops`);
      expect(() => readWrittenRows(file)).toThrow(/not valid JSON/);
    });
  });
});
