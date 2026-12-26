/**
 * Re-link stored follow-on links (#3153, #3171): recompute every stored link with the current finder and report what
 * would change. READ-ONLY: this script has no write path and nothing in it can modify the database.
 *
 *   # dry run (read-only on the database; calls the public USAspending API)
 *   npx tsx --env-file=.env.local scripts/ops/relink-stored-followons.ts
 *   npx tsx --env-file=.env.local scripts/ops/relink-stored-followons.ts --unlinked-limit 500 --sample 30 [--out <file>]
 *
 *   # dry run from a snapshot of the rows (no database access at all)
 *   npx tsx scripts/ops/relink-stored-followons.ts --snapshot <rows.json>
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
 * Unknown is never zero: a failed lookup leaves the row alone.
 */
import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import { createHash } from 'node:crypto';
import { execSync } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import { findFollowOnAnyWinner } from '../../src/lib/recompete/find-followon-any';
import {
  LINK_SELECT, norm, PARENT_SELECT, planRelink, publicRow, seededSample,
  type Finder, type RelinkParent, type RelinkPlan, type StoredLink,
} from '../../src/lib/recompete/followon-relink';
import { CAPTURED_FOLLOW_ON_SOURCES } from '../../src/lib/recompete/unverified-follow-on';

const PAGE = 999;

interface Snapshot { links: StoredLink[]; parents: RelinkParent[]; unlinked?: RelinkParent[]; unlinked_population?: number | null }

function parseArgs(argv: string[]) {
  const KNOWN_BOOL = new Set(['--dry-run']);
  const KNOWN_VAL = new Set(['--snapshot', '--unlinked-limit', '--sample', '--seed', '--concurrency', '--limit-links', '--out']);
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
  return {
    snapshot: vals.get('--snapshot'),
    unlinkedLimit: int('--unlinked-limit', 500, 0, 5000),
    sample: int('--sample', 30, 1, 500),
    seed: vals.get('--seed') ?? 'relink-followons-v1',
    concurrency: int('--concurrency', 3, 1, 8),
    limitLinks: int('--limit-links', 0, 0, 100000),
    out: vals.get('--out') ?? join(homedir(), '.mindy-private', `followon-relink-${new Date().toISOString().slice(0, 10)}.json`),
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
  console.log(`  kept ${c.kept} · changed ${c.changed} · removed ${c.removed} · unresolved (parent not in table) ${c.unresolved} · lookup failed (left alone) ${c.lookup_failed}`);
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
  const body = JSON.stringify({ at: nowIso, seed: a.seed, source: a.snapshot ? 'snapshot' : 'database', counts: plan.counts, by_data_source: plan.by_data_source, reason_codes: plan.reason_codes, new_link_validation: plan.new_link_validation, rows: plan.rows }, null, 1) + '\n';
  writePrivate(a.out, body);
  writePrivate(`${a.out}.meta.json`, JSON.stringify({ script: 'scripts/ops/relink-stored-followons.ts', git_sha: gitSha(), output: a.out, output_sha256: sha256(body) }, null, 1) + '\n');
  console.log(`\nwrote ${a.out} (+ .meta.json). NOTHING was written to the database.`);
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  await dryRun(args);
}
main().catch((e) => { console.error(e instanceof Error ? e.message : e); process.exit(1); });
