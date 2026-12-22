import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  parsePromotionArgs,
  planPromotions,
  runPromotion,
  runRollback,
  type LegacyRow,
  type PromotionDb,
} from './promote-legacy-agencies-source';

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

function makeDb(rows: LegacyRow[], opts: { changed?: Set<string>; searches?: Map<string, string[]> } = {}) {
  const calls: { email: string; from: unknown; to: unknown; agencies: string[] }[] = [];
  const db: PromotionDb = {
    readLegacyRows: async () => rows,
    readAgencySearches: async () => opts.searches ?? new Map(),
    setSource: vi.fn(async (email, agencies, from, to) => {
      calls.push({ email, from, to, agencies });
      return opts.changed?.has(email) ? 0 : 1;
    }),
  };
  return { db, calls };
}

const rows = (): LegacyRow[] => [
  { user_email: addr('typed-1'), agencies: TYPED, agencies_source: null },
  { user_email: addr('typed-2'), agencies: ['VA'], agencies_source: null },
  { user_email: addr('derived'), agencies: DERIVED, agencies_source: null },
  { user_email: addr('wants-dod'), agencies: ['DoD', 'DHS'], agencies_source: null },
  { user_email: addr('empty'), agencies: [], agencies_source: null },
];

describe('scripts/promote-legacy-agencies-source', () => {
  let dir: string;
  beforeEach(() => { dir = fs.mkdtempSync(path.join(os.tmpdir(), 'agencies-promo-')); });
  afterEach(() => { fs.rmSync(dir, { recursive: true, force: true }); });

  it('parses --go, --limit and --rollback, and rejects a bad --limit', () => {
    expect(parsePromotionArgs([])).toEqual({ go: false, limit: null, rollback: null });
    expect(parsePromotionArgs(['--go', '--limit', '5'])).toEqual({ go: true, limit: 5, rollback: null });
    expect(parsePromotionArgs(['--rollback', 'm.json'])).toEqual({ go: false, limit: null, rollback: 'm.json' });
    expect(() => parsePromotionArgs(['--limit', '0'])).toThrow(/--limit/);
    expect(() => parsePromotionArgs(['--limit'])).toThrow(/--limit/);
  });

  it('plans only customer-authored lists and counts every other row by reason', async () => {
    const { db } = makeDb(rows());
    const { plan, scanned, byReason } = await planPromotions(db);
    expect(scanned).toBe(5);
    expect(plan.map((p) => p.user_email)).toEqual([addr('typed-1'), addr('typed-2')]);
    expect(byReason).toMatchObject({
      customer_authored: 2,
      no_authorship_evidence: 1,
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
    const manifest = JSON.parse(fs.readFileSync(report.manifestPath!, 'utf8'));
    expect(manifest.rows.map((r: { user_email: string }) => r.user_email)).toEqual([addr('typed-1'), addr('typed-2')]);
  });

  it('a row the customer changed after planning is never overwritten and is reported', async () => {
    const { db } = makeDb(rows(), { changed: new Set([addr('typed-1')]) });
    const report = await runPromotion({ go: true, limit: null, rollback: null }, LOCAL, db, { manifestDir: dir, log: vi.fn() });
    expect(report).toMatchObject({ written: 1, changedSincePlanned: 1 });
  });

  it('--limit caps a canary run', async () => {
    const { db, calls } = makeDb(rows());
    const report = await runPromotion({ go: true, limit: 1, rollback: null }, LOCAL, db, { manifestDir: dir, log: vi.fn() });
    expect(report.planned).toBe(1);
    expect(calls).toHaveLength(1);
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

  it('rollback restores NULL from the manifest, only where the row is still the promoted one', async () => {
    const first = makeDb(rows());
    const report = await runPromotion({ go: true, limit: null, rollback: null }, LOCAL, first.db, { manifestDir: dir, log: vi.fn() });

    const dry = makeDb(rows());
    expect(await runRollback(report.manifestPath!, { go: false, limit: null, rollback: report.manifestPath }, LOCAL, dry.db, { log: vi.fn() }))
      .toEqual({ restored: 0, skipped: 0, mode: 'dry-run' });
    expect(dry.calls).toHaveLength(0);

    const live = makeDb(rows(), { changed: new Set([addr('typed-2')]) });
    const result = await runRollback(report.manifestPath!, { go: true, limit: null, rollback: report.manifestPath }, LOCAL, live.db, { log: vi.fn() });
    expect(result).toEqual({ restored: 1, skipped: 1, mode: 'execute' });
    expect(live.calls.every((c) => c.from === 'user_confirmed' && c.to === null)).toBe(true);
  });
});
