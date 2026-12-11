#!/usr/bin/env node
/** #3154: one-time, exact-award NAICS repair. See docs/runbooks/recompete-followon-naics-backfill.md. */
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { closeSync, existsSync, fsyncSync, openSync, readFileSync, realpathSync, statSync, writeFileSync } from 'node:fs';
import { dirname, isAbsolute, join, relative, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import dotenv from 'dotenv';
import pg from 'pg';

const FILE = fileURLToPath(import.meta.url);
const ROOT = join(dirname(FILE), '..');
const SCRIPT = 'scripts/backfill-recompete-followon-naics.mjs';
const COUNT = 776;
const APPROVED_PLAN_HASH = 'ec47d68b61c8a829e8cabcc7bd390008c23659e1e95f381b7a6678394d1b8737';
const SOURCE = 'usaspending_followon';
const BAD = '[object Object]';
const ORACLE = 'USAspending award detail';
const TARGET_SQL = `
  SELECT contract_id, award_id
  FROM public.recompete_opportunities
  WHERE data_source = $1 AND naics_code = $2
  ORDER BY contract_id`;

export function buildExactAwardPlan(targets, lookups) {
  if (!Array.isArray(targets) || targets.length !== COUNT || !Array.isArray(lookups) || lookups.length !== COUNT) {
    throw new Error('Expected exactly 776 targets and 776 completed lookups');
  }
  const evidence = new Map(lookups.map((row) => [row.contract_id, row]));
  if (evidence.size !== COUNT || new Set(targets.map((row) => row.contract_id)).size !== COUNT) {
    throw new Error('Duplicate repair IDs');
  }

  const rows = targets.map(({ contract_id, award_id }) => {
    const result = evidence.get(contract_id);
    if (typeof contract_id !== 'string' || typeof award_id !== 'string'
        || !/^CONT_(?:AWD|IDV)_[A-Z0-9_-]+$/i.test(contract_id) || !/^[A-Z0-9-]+$/i.test(award_id) || result?.award_id !== award_id) {
      throw new Error('Stored award identity does not match its evidence');
    }
    const base = { contract_id, award_id, status: result.status };
    if (result.status === 'verified_code' && result.source === ORACLE && typeof result.code === 'string' && /^[1-9][0-9]{5}$/.test(result.code)) {
      return { ...base, code: result.code, source: ORACLE };
    }
    if (result.status === 'conflicting_code' || result.status === 'no_usable_match') {
      return { ...base, code: null, source: ORACLE };
    }
    throw new Error('Unusable or unfinished USAspending evidence');
  }).sort((a, b) => a.contract_id < b.contract_id ? -1 : 1);

  return { rows, hash: createHash('sha256').update(JSON.stringify(rows)).digest('hex') };
}

async function verifyTargets(db, plan) {
  const { rows } = await db.query(TARGET_SQL, [SOURCE, BAD]);
  const expected = new Map(plan.rows.map(({ contract_id, award_id }) => [contract_id, award_id]));
  if (rows.length !== COUNT || new Set(rows.map(({ contract_id }) => contract_id)).size !== COUNT
      || rows.some(({ contract_id, award_id }) => expected.get(contract_id) !== award_id)) {
    throw new Error('Live target count or identities changed; repair refused');
  }
}

async function countLiterals(db) {
  const { rows: [{ count }] } = await db.query(
    'SELECT count(*)::integer AS count FROM public.recompete_opportunities WHERE naics_code = $1',
    [BAD],
  );
  return count;
}

/** The backup callback must finish successfully before the only UPDATE. */
export async function applyExactAwardPlan(db, plan, backup) {
  await db.query('BEGIN');
  try {
    await db.query("SET LOCAL lock_timeout = '5s'");
    await db.query("SET LOCAL statement_timeout = '20s'");
    // Prevent an insert or upsert from changing the cohort between validation and commit.
    await db.query('LOCK TABLE public.recompete_opportunities IN SHARE ROW EXCLUSIVE MODE');
    await verifyTargets(db, plan);
    if (await countLiterals(db) !== COUNT) throw new Error('Corrupt NAICS found outside the approved cohort');
    await backup(plan);

    const updated = await db.query(`
      UPDATE public.recompete_opportunities AS target
      SET naics_code = plan.code
      FROM unnest($1::text[], $2::text[], $3::text[]) AS plan(contract_id, award_id, code)
      WHERE target.contract_id = plan.contract_id AND target.award_id = plan.award_id
        AND target.data_source = $4 AND target.naics_code = $5
      RETURNING target.contract_id, target.naics_code
    `, [
      plan.rows.map(r => r.contract_id),
      plan.rows.map(r => r.award_id),
      plan.rows.map(r => r.code),
      SOURCE,
      BAD,
    ]);
    const expected = new Map(plan.rows.map(({ contract_id, code }) => [contract_id, code]));
    if (updated.rows.length !== COUNT ||
        new Set(updated.rows.map(({ contract_id }) => contract_id)).size !== COUNT ||
        updated.rows.some(({ contract_id, naics_code }) => expected.get(contract_id) !== naics_code)) {
      throw new Error('Updated rows did not match the approved plan; rolled back');
    }
    if (await countLiterals(db) !== 0) throw new Error('Corrupt NAICS still present; rolled back');

    await db.query('COMMIT');
    return updated.rows.length;
  } catch (error) {
    await db.query('ROLLBACK').catch(() => {});
    throw error;
  }
}

export function loadPrivatePlan(directory) {
  if (!directory || !isAbsolute(directory)) throw new Error('Supply an absolute --plan-dir');
  const dir = realpathSync(directory);
  const repoRoots = execFileSync('git', ['worktree', 'list', '--porcelain', '-z'], { cwd: ROOT, encoding: 'utf8' })
    .split('\0').filter(line => line.startsWith('worktree ')).map(line => line.slice(9));
  if (repoRoots.some(root => {
    if (!existsSync(root)) return false;
    const rel = relative(realpathSync(root), dir);
    return rel === '' || (!isAbsolute(rel) && rel !== '..' && !rel.startsWith('..' + sep));
  }) || !statSync(dir).isDirectory() || (statSync(dir).mode & 0o077) !== 0) {
    throw new Error('Plan directory must be private and outside repository worktrees');
  }
  const input = (name) => {
    const file = join(dir, name);
    const metadata = statSync(file);
    if (realpathSync(file) !== file || !metadata.isFile() || (metadata.mode & 0o077) !== 0) {
      throw new Error('Plan inputs must be private regular files');
    }
    return readFileSync(file, 'utf8');
  };
  const plan = buildExactAwardPlan(JSON.parse(input('targets.json')), input('lookups.jsonl').trim().split('\n').map(line => JSON.parse(line)));
  return { dir, plan };
}

export function requireMergedScript() {
  const git = (args) => execFileSync('git', args, { cwd: ROOT, stdio: ['ignore', 'pipe', 'ignore'] });
  git(['fetch', 'origin', 'main']);
  const main = git(['ls-remote', 'origin', 'refs/heads/main']).toString().split(/\s+/)[0];
  if (!/^[a-f0-9]{40}$/.test(main) || !git(['show', `${main}:${SCRIPT}`]).equals(readFileSync(FILE))) {
    throw new Error('This exact script must be on current origin/main before apply');
  }
}

export function writePrivateBackup(dir, plan) {
  const file = join(dir, `before-${Date.now()}-${plan.hash.slice(0, 12)}.json`);
  const fd = openSync(file, 'wx', 0o600);
  try {
    writeFileSync(fd, JSON.stringify({
      plan_hash: plan.hash,
      created_at: new Date().toISOString(),
      rows: plan.rows.map(row => ({ ...row, data_source: SOURCE, prior_naics: BAD })),
    }, null, 2) + '\n');
    fsyncSync(fd);
  } finally {
    closeSync(fd);
  }
  return file;
}

async function main() {
  const { values } = parseArgs({
    options: { 'plan-dir': { type: 'string' }, apply: { type: 'boolean' }, 'expect-plan': { type: 'string' } },
  });
  const { dir, plan } = loadPrivatePlan(values['plan-dir']);
  if (values.apply && (values['expect-plan'] !== APPROVED_PLAN_HASH || plan.hash !== APPROVED_PLAN_HASH)) {
    throw new Error('Apply requires the exact reviewed dry-run plan hash and matching evidence');
  }
  if (values.apply) requireMergedScript();
  const summary = {
    before: COUNT,
    verified: plan.rows.filter(r => r.status === 'verified_code').length,
    conflicting: plan.rows.filter(r => r.status === 'conflicting_code').length,
    no_match: plan.rows.filter(r => r.status === 'no_usable_match').length,
    plan_hash: plan.hash,
  };
  if (!values.apply) {
    console.log(JSON.stringify({ mode: 'dry_run', ...summary }));
    return;
  }

  dotenv.config({ path: join(ROOT, '.env.local'), quiet: true });
  if (!process.env.DATABASE_URL) throw new Error('DATABASE_URL is required for apply');
  const db = new pg.Client({ connectionString: process.env.DATABASE_URL, ssl: { rejectUnauthorized: true }, connectionTimeoutMillis: 12_000 });
  try {
    await db.connect();
    const changed = await applyExactAwardPlan(db, plan, () => {
      const backup = writePrivateBackup(dir, plan);
      console.log('Private pre-write backup saved:', backup);
    });
    const after = await countLiterals(db);
    console.log(JSON.stringify({ mode: 'applied', ...summary, changed, after }));
    if (after !== 0) throw new Error('The repair committed, but the independent recount found corrupt rows; investigate before any retry');
  } finally {
    await db.end();
  }
}

if (process.argv[1] && realpathSync(process.argv[1]) === FILE) {
  main().catch(error => {
    // Database and git errors can include private details. Report codes only.
    console.error(error.code ? `Backfill failed (${error.code}); confirm transaction state before retrying` : error.message);
    process.exitCode = 1;
  });
}
