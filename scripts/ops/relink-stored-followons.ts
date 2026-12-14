/**
 * Re-link stored follow-on links (#3153, #3171): recompute every stored link with the current finder and report what
 * would change. DRY RUN is the default and writes NOTHING to the database. The write path exists only behind the apply
 * flag, needs a plan file a dry run produced, and is not part of any dry run.
 *
 *   # dry run (read-only on the database; calls the public USAspending API)
 *   npx tsx --env-file=.env.local scripts/ops/relink-stored-followons.ts
 *   npx tsx --env-file=.env.local scripts/ops/relink-stored-followons.ts --unlinked-limit 500 --sample 30 [--out <file>]
 *
 *   # dry run from a snapshot of the rows (no database access at all)
 *   npx tsx scripts/ops/relink-stored-followons.ts --snapshot <rows.json>
 *
 *   # write: ONLY after Eric's approval of a reviewed dry-run plan (this script's PR is HIGH: bulk writes)
 *   npx tsx --env-file=.env.local scripts/ops/relink-stored-followons.ts --apply --plan <plan.json> --expect-writes <N> --approved-by <name>
 *
 * Dry run: reads every stored link (`predecessor_piid` set) and its parent row, runs `findFollowOnAnyWinner` (the finder
 * the sync uses) on each parent, and prints per-row old vs new link with the reason, and counts of kept / changed /
 * removed / newly linked. "Newly linked" is measured on a seeded sample of expired parents that have no stored link
 * (`--unlinked-limit`, default 500, 0 = not examined) and is never extrapolated to the population.
 *
 * Output: counts and a sample of changed rows (contract ids, agency, reason code; no vendor names) on stdout. The full
 * per-row plan goes OUTSIDE the repository (~/.mindy-private/) with a .meta.json holding git sha and sha256. Post
 * counts and the sample only; keep the plan private.
 *
 * Apply: re-checks the plan's sha256 and age, refuses unless --expect-writes equals the plan's write count, saves the
 * old link values to a rollback file first, then upserts the new follow-on rows and clears old link fields with a
 * compare-and-set. It never deletes a row. Unknown is never zero: a failed lookup leaves the row alone.
 */
import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import { createHash } from 'node:crypto';
import { execSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import { findFollowOnAnyWinner } from '../../src/lib/recompete/find-followon-any';
import {
  applyWriteSet, countOverwrites, LINK_SELECT, norm, PARENT_SELECT, PLAN_FORMAT, planRelink, planRefusal, publicRow, rollbackLines, seededSample, uniqueRunName, writeSetOf,
  type Finder, type RelinkParent, type RelinkPlan, type RelinkWriter, type StoredLink,
} from '../../src/lib/recompete/followon-relink';
import { CAPTURED_FOLLOW_ON_SOURCES } from '../../src/lib/recompete/unverified-follow-on';
import type { CapturedFollowOn } from '../../src/lib/recompete/find-followon';

const PAGE = 999;

interface Snapshot { links: StoredLink[]; parents: RelinkParent[]; unlinked?: RelinkParent[]; unlinked_population?: number | null }

function parseArgs(argv: string[]) {
  const KNOWN_BOOL = new Set(['--dry-run', '--apply']);
  const KNOWN_VAL = new Set(['--snapshot', '--unlinked-limit', '--sample', '--seed', '--concurrency', '--limit-links', '--out', '--plan', '--expect-writes', '--approved-by']);
  const vals = new Map<string, string>();
  const bools = new Set<string>();
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (KNOWN_BOOL.has(a)) { bools.add(a); continue; }
    if (KNOWN_VAL.has(a)) {
      const v = argv[i + 1];
      if (v === undefined || v.startsWith('--')) fail(`${a} needs a value`);
      vals.set(a, v); i++; continue;
    }
    fail(`unknown argument ${a}`);
  }
  const int = (k: string, dflt: number, min: number, max: number) => {
    const raw = vals.get(k);
    if (raw === undefined) return dflt;
    const n = Number(raw);
    if (!Number.isInteger(n) || n < min || n > max) fail(`${k} must be a whole number ${min}..${max} (got "${raw}")`);
    return n;
  };
  const apply = bools.has('--apply');
  if (apply && bools.has('--dry-run')) fail('--dry-run and --apply are mutually exclusive');
  return {
    apply,
    snapshot: vals.get('--snapshot'),
    unlinkedLimit: int('--unlinked-limit', 500, 0, 5000),
    sample: int('--sample', 30, 1, 500),
    seed: vals.get('--seed') ?? 'relink-followons-v1',
    concurrency: int('--concurrency', 3, 1, 8),
    limitLinks: int('--limit-links', 0, 0, 100000),
    out: vals.get('--out') ?? join(homedir(), '.mindy-private', `${uniqueRunName(new Date().toISOString(), apply)}.json`),
    plan: vals.get('--plan'),
    expectWrites: vals.has('--expect-writes') ? int('--expect-writes', 0, 0, 1_000_000) : undefined,
    approvedBy: vals.get('--approved-by'),
  };
}
function fail(msg: string): never { console.error(msg); process.exit(2); }

function gitSha(): string | null {
  try { return execSync('git rev-parse HEAD', { stdio: ['ignore', 'pipe', 'ignore'] }).toString().trim(); } catch { return null; }
}
const sha256 = (s: string) => createHash('sha256').update(s).digest('hex');
function writePrivate(path: string, body: string) { mkdirSync(dirname(path), { recursive: true }); writeFileSync(path, body); }

/* eslint-disable @typescript-eslint/no-explicit-any */
function dbClient(): SupabaseClient {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL, key = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!url || !key) fail('NEXT_PUBLIC_SUPABASE_URL / SUPABASE_SERVICE_ROLE_KEY missing: run with --env-file=.env.local, or pass --snapshot <file> to run without a database');
  return createClient(url!, key!, { auth: { persistSession: false } });
}

async function pagedSelect<T>(build: (from: number, to: number) => PromiseLike<{ data: any[] | null; error: { message: string } | null }>, label: string): Promise<T[]> {
  const out: T[] = [];
  for (let from = 0; ; from += PAGE) {
    const { data, error } = await build(from, from + PAGE - 1);
    if (error || !Array.isArray(data)) throw new Error(`${label}: read failed: ${error?.message ?? 'no data'}`);
    out.push(...(data as T[]));
    if (data.length < PAGE) return out;
  }
}

async function loadFromDatabase(db: SupabaseClient, a: ReturnType<typeof parseArgs>): Promise<Snapshot> {
  const head = await db.from('recompete_opportunities').select('contract_id', { count: 'exact', head: true }).not('predecessor_piid', 'is', null);
  if (head.error || typeof head.count !== 'number') throw new Error(`link count failed: ${head.error?.message ?? 'no count'}`);
  let links = await pagedSelect<StoredLink>((f, t) => db.from('recompete_opportunities').select(LINK_SELECT).not('predecessor_piid', 'is', null).order('contract_id').range(f, t), 'links');
  if (links.length !== head.count) throw new Error(`partial read: ${links.length} links read, ${head.count} counted. Refusing to plan on a partial population.`);
  if (a.limitLinks) links = seededSample(links, a.limitLinks, a.seed, (l) => l.contract_id);

  const wanted = [...new Set(links.map((l) => l.predecessor_piid).filter((p): p is string => !!p))];
  const parents: RelinkParent[] = [];
  for (let i = 0; i < wanted.length; i += 150) {
    const { data, error } = await db.from('recompete_opportunities').select(PARENT_SELECT).in('piid', wanted.slice(i, i + 150));
    if (error || !Array.isArray(data)) throw new Error(`parent read failed: ${error?.message ?? 'no data'}`);
    parents.push(...(data as unknown as RelinkParent[]));
  }

  const snap: Snapshot = { links, parents };
  if (a.unlinkedLimit > 0) {
    const today = new Date().toISOString().slice(0, 10);
    const allLinkedKeys = new Set((await pagedSelect<{ predecessor_piid: string }>((f, t) => db.from('recompete_opportunities').select('predecessor_piid').not('predecessor_piid', 'is', null).order('contract_id').range(f, t), 'linked parents')).map((r) => norm(r.predecessor_piid)));
    const ids = await pagedSelect<{ contract_id: string; piid: string | null }>((f, t) => db.from('recompete_opportunities').select('contract_id, piid')
      .is('predecessor_piid', null).lt('period_of_performance_current_end', today)
      .or(`data_source.is.null,data_source.not.in.(${CAPTURED_FOLLOW_ON_SOURCES.join(',')})`).order('contract_id').range(f, t), 'unlinked ids');
    const population = ids.filter((r) => r.piid && !allLinkedKeys.has(norm(r.piid)));
    snap.unlinked_population = population.length;
    const picked = seededSample(population, a.unlinkedLimit, a.seed, (r) => r.contract_id);
    const unlinked: RelinkParent[] = [];
    for (let i = 0; i < picked.length; i += 50) {
      const { data, error } = await db.from('recompete_opportunities').select(PARENT_SELECT).in('contract_id', picked.slice(i, i + 50).map((r) => r.contract_id));
      if (error || !Array.isArray(data)) throw new Error(`unlinked parent read failed: ${error?.message ?? 'no data'}`);
      unlinked.push(...(data as unknown as RelinkParent[]));
    }
    if (unlinked.length !== picked.length) throw new Error(`unlinked sample read ${unlinked.length} of ${picked.length} rows`);
    snap.unlinked = unlinked;
  }
  return snap;
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
let lookups = 0;
const finder: Finder = async (parent) => {
  if (++lookups % 100 === 0) console.error(`  ... ${lookups} lookups done`);
  let last = await findFollowOnAnyWinner(parent, { signal: AbortSignal.timeout(45_000) });
  // A pool too large to read whole fails the same way every time; only a transient failure is worth a retry.
  const transient = (r: typeof last) => r.status === 'failed' && !/incomplete candidate pool/.test(r.error);
  for (let attempt = 1; attempt < 3 && transient(last); attempt++) {
    await sleep(1_500 * attempt);
    last = await findFollowOnAnyWinner(parent, { signal: AbortSignal.timeout(45_000) });
  }
  return last;
};

function printReport(plan: RelinkPlan, a: ReturnType<typeof parseArgs>) {
  const c = plan.counts;
  const show = (v: number | null) => (v === null ? 'not examined' : String(v));
  console.log(`\nSTORED LINKS: ${c.links_total}`);
  console.log(`  kept ${c.kept} · changed ${c.changed} · removed ${c.removed} · unresolved (parent not in table, or its award is owned by a link left as stored) ${c.unresolved} · lookup failed (left alone) ${c.lookup_failed}`);
  console.log(`  distinct new follow-on awards (changed + newly linked): ${c.new_links_distinct}`);
  console.log(`UNLINKED EXPIRED PARENTS (seeded sample, not extrapolated): population ${show(c.unlinked_population)} · examined ${show(c.unlinked_examined)}`);
  console.log(`  newly linked ${show(c.newly_linked)} · still unlinked ${show(c.still_unlinked)} · lookup failed ${show(c.unlinked_lookup_failed)}`);
  console.log('\nBY data_source:');
  for (const [s, x] of Object.entries(plan.by_data_source).sort()) console.log(`  ${s}: links ${x.links} · kept ${x.kept} · changed ${x.changed} · removed ${x.removed} · unresolved ${x.unresolved} · lookup failed ${x.lookup_failed}`);
  const v = plan.new_link_validation;
  console.log(`\nNEW LINKS vs the stored-link checks (${v.proposed} proposed: changed + newly linked): suspect ${v.suspect} · unchecked ${v.unchecked} · consistent ${v.consistent}`);
  console.log(`  fails: ${Object.entries(v.fails).map(([k, n]) => `${k} ${n}`).join(' · ')}`);
  console.log(`  strict reading (no bridge allowance): ${v.starts_over_30d_before_parent_end} start more than 30 days before the parent's end`);
  console.log('\nREASONS:');
  for (const [k, v] of Object.entries(plan.reason_codes).sort()) console.log(`  ${k}: ${v}`);
  const changed = plan.rows.filter((r) => r.action === 'changed');
  const sample = seededSample(changed, a.sample, a.seed, (r) => r.contract_id ?? r.parent_piid);
  console.log(`\nSAMPLE OF ${sample.length} CHANGED ROWS (of ${changed.length}; seed ${a.seed}):`);
  console.log(JSON.stringify(sample.map(publicRow), null, 1));
}

async function dryRun(a: ReturnType<typeof parseArgs>) {
  const snap: Snapshot = a.snapshot ? JSON.parse(readFileSync(a.snapshot, 'utf8')) : await loadFromDatabase(dbClient(), a);
  if (!Array.isArray(snap.links) || !Array.isArray(snap.parents)) fail('snapshot needs { links: [], parents: [] }');
  const unlinked = a.unlinkedLimit > 0 ? snap.unlinked : undefined;
  console.log(`DRY RUN (no database writes): ${snap.links.length} stored links, ${snap.parents.length} parent rows${unlinked ? `, ${unlinked.length} unlinked parents sampled of ${snap.unlinked_population ?? '?'}` : ''}. Calling USAspending...`);
  const nowIso = new Date().toISOString();
  const plan = await planRelink({ links: snap.links, parents: snap.parents, unlinked, unlinkedPopulation: snap.unlinked_population ?? null, find: finder, nowIso, concurrency: a.concurrency });
  printReport(plan, a);
  const body = JSON.stringify({ format: PLAN_FORMAT, at: nowIso, seed: a.seed, source: a.snapshot ? 'snapshot' : 'database', limit_links: a.limitLinks, counts: plan.counts, by_data_source: plan.by_data_source, reason_codes: plan.reason_codes, new_link_validation: plan.new_link_validation, rows: plan.rows }, null, 1) + '\n';
  writePrivate(a.out, body);
  const ws = writeSetOf(plan);
  // Read-only: how many upserts would replace a row that already exists. Not examined without a database (never 0).
  const overwrites = a.snapshot ? null : await countOverwrites(ws, supabaseWriter(dbClient()));
  writePrivate(`${a.out}.meta.json`, JSON.stringify({ script: 'scripts/ops/relink-stored-followons.ts', format: PLAN_FORMAT, git_sha: gitSha(), output: a.out, output_sha256: sha256(body), source: a.snapshot ? 'snapshot' : 'database', limit_links: a.limitLinks, existing_rows_overwritten: overwrites, write_set: { upserts: ws.upserts.length, clears: ws.clears.length, held_back_suspect: ws.held_back_suspect, held_back_owned: ws.held_back_owned, total: ws.upserts.length + ws.clears.length } }, null, 1) + '\n');
  console.log(`\nwrote ${a.out} (+ .meta.json). An apply of this plan would make ${ws.upserts.length} upserts and ${ws.clears.length} link clears (${ws.held_back_suspect} proposed links held back as suspect or unvalidated, ${ws.held_back_owned} because their award is owned by a link left as stored). ${overwrites === null ? 'Upserts that would overwrite an existing row: not examined (no database).' : `${overwrites} of the ${ws.upserts.length} upserts would overwrite a row that already exists (saved to the rollback file before any write).`} ${a.snapshot || a.limitLinks ? 'This plan can NOT drive an apply (snapshot or limited sample). ' : ''}NOTHING was written to the database.`);
}

function supabaseWriter(db: SupabaseClient): RelinkWriter {
  return {
    async upsertFollowOn(row: CapturedFollowOn) {
      const { error } = await db.from('recompete_opportunities').upsert(row, { onConflict: 'contract_id' });
      if (error) throw new Error(`upsert ${row.contract_id}: ${error.message}`);
    },
    async clearLink(contractId: string, expectedPredecessor: string) {
      const { count, error } = await db.from('recompete_opportunities').update({ predecessor_piid: null, followon_captured_at: null }, { count: 'exact' }).eq('contract_id', contractId).eq('predecessor_piid', expectedPredecessor);
      if (error) throw new Error(`clear ${contractId}: ${error.message}`);
      if (typeof count !== 'number') throw new Error(`clear ${contractId}: the affected-row count was unavailable`);
      return count === 1;
    },
    async readRows(contractIds: string[], columns: string[]) {
      const { data, error } = await db.from('recompete_opportunities').select(columns.join(',')).in('contract_id', contractIds);
      if (error || !Array.isArray(data)) throw new Error(`rollback read failed: ${error?.message ?? 'no data'}`);
      return data as unknown as Array<Record<string, unknown>>;
    },
  };
}

async function apply(a: ReturnType<typeof parseArgs>) {
  if (!a.plan) fail('apply needs --plan <plan.json> from a dry run');
  if (a.expectWrites === undefined) fail('apply needs --expect-writes <N>, the total of upserts + clears the dry run reported');
  if (!a.approvedBy) fail('apply needs --approved-by <name>');
  const metaPath = `${a.plan}.meta.json`;
  if (!existsSync(a.plan!) || !existsSync(metaPath)) fail('plan file or its .meta.json is missing');
  const body = readFileSync(a.plan!, 'utf8');
  const meta = JSON.parse(readFileSync(metaPath, 'utf8')) as { output_sha256?: string; format?: string; source?: string; limit_links?: number; existing_rows_overwritten?: number | null; write_set?: { upserts?: number; clears?: number; total?: number } };
  if (meta.output_sha256 !== sha256(body)) fail('plan file does not match its recorded sha256: it was edited after the dry run');
  let plan: { at?: unknown; rows?: RelinkPlan['rows']; format?: unknown; source?: unknown; limit_links?: unknown };
  try { plan = JSON.parse(body); } catch { fail('plan file is not valid JSON'); }
  const refusal = planRefusal(plan!, Date.now());
  if (refusal) fail(refusal);
  if (meta.format !== PLAN_FORMAT || meta.source !== 'database' || meta.limit_links !== 0) fail('the plan\'s .meta.json does not say it was built from the full live table in the current format: re-run the dry run');
  const ws = writeSetOf({ rows: plan!.rows! });
  const total = ws.upserts.length + ws.clears.length;
  const recorded = meta.write_set;
  if (recorded?.upserts !== ws.upserts.length || recorded?.clears !== ws.clears.length || recorded?.total !== total) {
    fail(`the plan's recorded write_set (${recorded?.upserts} upserts, ${recorded?.clears} clears) does not match the one recomputed from its rows (${ws.upserts.length} upserts, ${ws.clears.length} clears)`);
  }
  if (total !== a.expectWrites) fail(`--expect-writes ${a.expectWrites} does not match the plan (${total} writes: ${ws.upserts.length} upserts + ${ws.clears.length} clears)`);

  const rollback = `${a.out}.rollback.jsonl`;
  if (existsSync(rollback) || existsSync(`${a.out}.result.json`)) fail(`${rollback} or its .result.json already exists: use a new --out (an earlier apply's rollback is never overwritten)`);
  const db = dbClient();
  const writer = supabaseWriter(db);
  const saved = await rollbackLines(ws, writer);
  if (typeof meta.existing_rows_overwritten === 'number' && meta.existing_rows_overwritten !== saved.overwritten) {
    fail(`the dry run counted ${meta.existing_rows_overwritten} upserts overwriting an existing row; the table now has ${saved.overwritten}. The table changed since the plan: re-run the dry run`);
  }
  writePrivate(rollback, saved.lines.length ? saved.lines.join('\n') + '\n' : '');
  console.log(`APPLY by ${a.approvedBy}: ${ws.upserts.length} upserts (${saved.overwritten} overwrite an existing row, ${ws.upserts.length - saved.overwritten} create one), ${ws.clears.length} link clears. Old values (cleared links, overwritten rows) saved to ${rollback}. Rows are never deleted.`);
  const result = await applyWriteSet(ws, writer);
  writePrivate(`${a.out}.result.json`, JSON.stringify({ approved_by: a.approvedBy, git_sha: gitSha(), plan_sha256: meta.output_sha256, upserts_overwriting_existing_row: saved.overwritten, ...result, at: new Date().toISOString() }, null, 1) + '\n');
  console.log(`done: upserted ${result.upserted}, cleared ${result.cleared}, clear skipped (row changed since the plan) ${result.clear_skipped}. Verify against the live table; a runner "ok" is not proof.`);
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  await (args.apply ? apply(args) : dryRun(args));
}
main().catch((e) => { console.error(e instanceof Error ? e.message : e); process.exit(1); });
