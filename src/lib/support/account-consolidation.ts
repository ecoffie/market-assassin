/**
 * Consolidate one customer's two Mindy accounts into one (support repair).
 *
 * The CLI is scripts/support/consolidate-account.ts. It builds a Plan from a read-only
 * preflight (exact row ids + original values), persists it as a private manifest BEFORE
 * the first write, then calls runConsolidation(). Everything that decides what moves, in
 * what order, and whether the source may lose Pro lives here behind narrow ports, so the
 * failure paths are unit-tested (account-consolidation.unit.test.ts).
 *
 * Retry model: every step acts on the PLANNED ids, never on "rows still on the source".
 * A step that half-finished is simply re-run on resume. The source keeps Pro until
 * verifyPlan() has read every planned row and child back at the destination.
 *
 * Relation to reKeyAccountEmail (src/lib/mindy/rekey-account-email.ts): that moves an
 * account onto an EMPTY address and refuses a collision ("route to support merge"). This
 * is that support merge: both accounts exist, so it moves selected data by id instead.
 */

import { getWorkspaceId, personalWorkspaceIdFor } from '../app/workspace';

export function norm(email: string): string {
  return email.toLowerCase().trim();
}

/**
 * Union two code/keyword lists. The destination's order and values come first and
 * are never dropped; source values are added once (case-insensitive for keywords).
 */
export function mergeList(dest: string[] | null | undefined, src: string[] | null | undefined): string[] {
  const out = [...(dest ?? [])];
  const seen = new Set(out.map((v) => v.trim().toLowerCase()));
  for (const v of src ?? []) {
    const k = v.trim().toLowerCase();
    if (!k || seen.has(k)) continue;
    seen.add(k);
    out.push(v.trim());
  }
  return out;
}

/**
 * Re-key a Storage path from the source account's prefix to the destination's.
 * Returns null for a path outside the source prefix: it is not ours to move.
 */
export function rekeyStoragePath(path: string | null | undefined, from: string, to: string): string | null {
  if (!path) return null;
  const prefix = `${norm(from)}/`;
  if (!path.toLowerCase().startsWith(prefix)) return null;
  return `${norm(to)}/${path.slice(prefix.length)}`;
}

export interface PipelineRowIn {
  id: string;
  user_email: string;
  owner_email: string | null;
  workspace_id: string | null;
}

export interface PipelinePatch {
  id: string;
  user_email: string;
  owner_email: string | null;
  workspace_id: string | null;
}

/**
 * Where a source Pipeline row lands in the destination's personal workspace.
 * - user_email always becomes the destination (the read filter is workspace OR user_email).
 * - owner_email moves only when it named the source; null or a third party is kept.
 * - workspace_id moves only from the APPROVED source workspace (or the source's personal id);
 *   null stays null; any other workspace throws (it belongs to someone else).
 * created_by / updated_by / is_archived are never touched: they are history.
 */
export function planPipelineRow(row: PipelineRowIn, from: string, to: string, approvedWorkspace?: string | null): PipelinePatch {
  const f = norm(from);
  const t = norm(to);
  if (norm(row.user_email) !== f) throw new Error(`row ${row.id} is not the source account's`);
  const allowed = new Set([personalWorkspaceIdFor(f)]);
  if (approvedWorkspace) {
    if (approvedWorkspace !== getWorkspaceId(f)) throw new Error('approved workspace is not the source account\'s own domain workspace');
    allowed.add(approvedWorkspace);
  }
  let workspace_id = row.workspace_id;
  if (workspace_id !== null) {
    if (!allowed.has(workspace_id)) {
      throw new Error(`row ${row.id} sits in a workspace the source does not own or that was not approved: refusing to move it`);
    }
    workspace_id = personalWorkspaceIdFor(t);
  }
  const owner_email = row.owner_email && norm(row.owner_email) === f ? t : row.owner_email;
  return { id: row.id, user_email: t, owner_email, workspace_id };
}

// ─── Ports ──────────────────────────────────────────────────────────────────

export interface Filter {
  eq?: Record<string, string>;
  /** Columns that must be NULL (an eq on null matches nothing in PostgREST). */
  isNull?: string[];
  in?: { col: string; values: string[] };
}

/** The only database operations the runner may use. Update returns rows changed. */
export interface Db {
  select<T = Record<string, unknown>>(table: string, cols: string, filter: Filter): Promise<T[]>;
  update(table: string, patch: Record<string, unknown>, filter: Filter): Promise<number>;
}

export interface Entitlements {
  /** Turn paid Pro on in BOTH stores (profile flag + KV). Throws if either write fails. */
  grant(email: string): Promise<void>;
  /** Turn paid Pro off in BOTH stores. Throws if either write fails. */
  revoke(email: string): Promise<void>;
  /** Shared resolver, tri-state: 'pro-paid' | 'pro-trial' | 'free' | 'unknown'. */
  level(email: string): Promise<'pro-paid' | 'pro-trial' | 'free' | 'unknown'>;
}

export interface Files {
  /** Copy src→dst (skip when dst exists) and prove dst has the same SHA-256 as src. Throws otherwise. */
  copyVerified(src: string, dst: string): Promise<{ sha256: string }>;
  /** True only when the object exists in the Vault bucket. Throws when that cannot be established. */
  exists(path: string): Promise<boolean>;
}

/** Holds both owners' Vault write fences for the duration of fn, or throws without running it. */
export type VaultFence = <T>(owners: string[], fn: () => Promise<T>) => Promise<T>;

export interface ManifestStore {
  /** Durable, private write. Throws if it cannot persist (the run must then stop). */
  save(m: Manifest): Promise<void>;
}

// ─── Plan + manifest ────────────────────────────────────────────────────────

export type VaultTable =
  | 'user_identity_profile' | 'user_past_performance' | 'user_capabilities_library'
  | 'user_team_members' | 'user_boilerplate_docs';

export interface PlannedFile {
  table: 'user_team_members' | 'user_boilerplate_docs';
  col: 'resume_storage_path' | 'storage_path';
  id: string;
  src: string;
  dst: string;
}

export interface Plan {
  from: string;
  to: string;
  approval: string;
  approvedWorkspace: string | null;
  original: {
    destinationPro: string;
    sourcePro: string;
    settings: { id: string; naics_codes: string[]; psc_codes: string[]; keywords: string[] };
  };
  settings: { id: string; naics_codes: string[]; psc_codes: string[]; keywords: string[] };
  businessProfiles: string[];
  watchlist: { searches: string[]; snapshots: string[] };
  vault: {
    identity: boolean;
    rows: Record<Exclude<VaultTable, 'user_identity_profile'>, string[]>;
    files: PlannedFile[];
  };
  pipeline: {
    original: PipelineRowIn[];
    patches: PipelinePatch[];
    documents: string[];
    changes: string[];
  };
}

/**
 * The adapter reads at most 1,000 rows and accepts at most 900 ids per `in` read, and every step updates and
 * verifies by planned ids. A plan whose id list could be truncated, or could not be read back in one call, is
 * refused at preflight, before the manifest is saved and before any write.
 */
export const MAX_PLAN_IDS = 900;

export function oversizedPlanLists(plan: Plan, max = MAX_PLAN_IDS): string[] {
  const lists: Record<string, number> = {
    businessProfiles: plan.businessProfiles.length,
    'watchlist.searches': plan.watchlist.searches.length,
    'watchlist.snapshots': plan.watchlist.snapshots.length,
    'vault.files': plan.vault.files.length,
    'pipeline.rows': plan.pipeline.patches.length,
    'pipeline.documents': plan.pipeline.documents.length,
    'pipeline.changes': plan.pipeline.changes.length,
  };
  for (const [t, v] of Object.entries(plan.vault.rows)) lists[`vault.${t}`] = v.length;
  return Object.entries(lists).filter(([, n]) => n >= max).map(([k, n]) => `${k}=${n}`);
}

/** Notice ids tracked by both accounts. `user_pipeline` is UNIQUE (user_email, notice_id), so any overlap would
 * fail the pipeline step after everything before it had moved; preflight refuses instead (merge by hand). */
export function overlappingNotices(source: Array<string | null>, destination: Array<string | null>): string[] {
  const dst = new Set(destination.filter((n): n is string => !!n));
  return [...new Set(source.filter((n): n is string => !!n && dst.has(n)))];
}

export const STEPS = ['pro-on', 'settings', 'business-profile', 'watchlist', 'vault', 'pipeline', 'verify', 'pro-off'] as const;
export type Step = (typeof STEPS)[number];

export interface Manifest {
  version: 1;
  createdAt: string;
  plan: Plan;
  progress: Partial<Record<Step, string>>; // step → ISO time it completed
  fileDigests: Record<string, string>; // dst path → sha256
  attempts: Array<{ at: string; failedStep?: Step; error?: string }>;
}

export function newManifest(plan: Plan, now = new Date()): Manifest {
  return { version: 1, createdAt: now.toISOString(), plan, progress: {}, fileDigests: {}, attempts: [] };
}

// ─── Verification ───────────────────────────────────────────────────────────

const byIds = (values: string[]): Filter => ({ in: { col: 'id', values } });

/** Matches a pipeline row only while all three moved fields still hold their planned originals (nulls via IS NULL). */
export function matchOriginal(o: PipelineRowIn): Filter {
  const eq: Record<string, string> = { id: o.id, user_email: o.user_email };
  const isNull: string[] = [];
  for (const k of ['owner_email', 'workspace_id'] as const) {
    if (o[k] === null || o[k] === undefined) isNull.push(k);
    else eq[k] = o[k] as string;
  }
  return isNull.length ? { eq, isNull } : { eq };
}

/**
 * Read every planned row back. Returns the list of mismatches; empty means the destination
 * holds everything the plan moved, with the planned values. Never reads "what is left on the
 * source" as proof: a row that silently failed to move would look the same as one never planned.
 */
export async function verifyPlan(db: Db, plan: Plan, files?: Pick<Files, 'exists'>): Promise<string[]> {
  const bad: string[] = [];
  const to = plan.to;
  const expectOwned = async (table: string, ids: string[]) => {
    if (!ids.length) return;
    const rows = await db.select<{ id: string; user_email: string }>(table, 'id, user_email', byIds(ids));
    const got = new Map(rows.map((r) => [r.id, norm(r.user_email)]));
    for (const id of ids) {
      if (!got.has(id)) bad.push(`${table}/${id}: missing`);
      else if (got.get(id) !== to) bad.push(`${table}/${id}: not on destination`);
    }
  };

  const [s] = await db.select<{ naics_codes: string[] | null; psc_codes: string[] | null; keywords: string[] | null }>(
    'user_notification_settings', 'naics_codes, psc_codes, keywords', { eq: { id: plan.settings.id } });
  for (const k of ['naics_codes', 'psc_codes', 'keywords'] as const) {
    const have = new Set((s?.[k] ?? []).map((v) => v.toLowerCase()));
    const missing = plan.settings[k].filter((v) => !have.has(v.toLowerCase()));
    if (missing.length) bad.push(`settings.${k}: ${missing.length} planned values missing`);
  }

  await expectOwned('user_business_profiles', plan.businessProfiles);
  await expectOwned('saved_searches', plan.watchlist.searches);
  await expectOwned('daily_saved_search_snapshots', plan.watchlist.snapshots);

  if (plan.vault.identity) {
    const rows = await db.select('user_identity_profile', 'user_email', { eq: { user_email: to } });
    if (rows.length !== 1) bad.push('user_identity_profile: not on destination');
  }
  for (const [table, ids] of Object.entries(plan.vault.rows)) await expectOwned(table, ids);
  for (const f of plan.vault.files) {
    const [row] = await db.select<Record<string, string>>(f.table, `id, user_email, ${f.col}`, { eq: { id: f.id } });
    // The digest-verified copy, or a replacement the destination user uploaded since: under the destination's own
    // Vault prefix and present in the bucket. Anything else (a source path, another account's, a missing object) fails.
    const path = row?.[f.col] ?? null;
    if (!row || norm(row.user_email) !== to || !path) { bad.push(`${f.table}/${f.id}: path or owner not switched`); continue; }
    if (path !== f.dst && !path.startsWith(`${to}/`)) { bad.push(`${f.table}/${f.id}: path is outside the destination Vault`); continue; }
    if (files && !(await files.exists(path))) bad.push(`${f.table}/${f.id}: file is missing from the Vault`);
    else if (!files && path !== f.dst) bad.push(`${f.table}/${f.id}: replacement file not checked`);
  }

  const ids = plan.pipeline.patches.map((p) => p.id);
  const sourceWorkspaces = new Set([norm(plan.from), ...(plan.approvedWorkspace ? [plan.approvedWorkspace] : [])]);
  if (ids.length) {
    const rows = await db.select<PipelinePatch>('user_pipeline', 'id, user_email, owner_email, workspace_id', byIds(ids));
    const got = new Map(rows.map((r) => [r.id, r]));
    for (const p of plan.pipeline.patches) {
      const r = got.get(p.id);
      if (!r) bad.push(`user_pipeline/${p.id}: missing`);
      else if (norm(r.user_email) !== p.user_email) bad.push(`user_pipeline/${p.id}: not at planned destination`);
      // Owner and workspace may have been edited by the destination user since; they must just not point back.
      else if (norm(r.owner_email ?? '') === norm(plan.from) || (r.workspace_id && sourceWorkspaces.has(r.workspace_id))) {
        bad.push(`user_pipeline/${p.id}: still points at the source`);
      }
    }
  }
  await expectOwned('pursuit_documents', plan.pipeline.documents);
  await expectOwned('pursuit_change_log', plan.pipeline.changes);
  return bad;
}

// ─── Runner ─────────────────────────────────────────────────────────────────

export interface RunDeps {
  db: Db;
  entitlements: Entitlements;
  files: Files;
  fence: VaultFence;
  manifests: ManifestStore;
  log?: (step: Step, detail: Record<string, unknown>) => void;
  now?: () => Date;
}

/**
 * Execute (or resume) a persisted plan. The caller MUST have saved the manifest once before
 * calling this. Steps re-run on resume act only on planned ids, so a half-finished step is
 * completed, never skipped. 'pro-off' runs only after 'verify' passed IN THIS RUN.
 */
export async function runConsolidation(manifest: Manifest, deps: RunDeps): Promise<Manifest> {
  const { db, entitlements, files, fence, manifests } = deps;
  const now = deps.now ?? (() => new Date());
  const log = deps.log ?? (() => {});
  const { plan } = manifest;
  const { from, to } = plan;
  let current: Step = 'pro-on';

  const done = async (step: Step) => {
    manifest.progress[step] = now().toISOString();
    await manifests.save(manifest);
  };

  // A resume never replays a data step that already finished: the user may have edited those rows since.
  const pending = (step: Step) => !manifest.progress[step];

  try {
    current = 'pro-on';
    await entitlements.grant(to);
    const toLevel = await entitlements.level(to);
    if (toLevel !== 'pro-paid') throw new Error(`destination Pro did not verify (${toLevel})`);
    log(current, { destination: toLevel });
    await done(current);

    current = 'settings';
    if (pending(current)) {
      // Merge onto the destination's CURRENT lists, never the plan-time snapshot: a resume after the user edited their
      // targeting must keep those edits. Verify still requires every planned value to be present.
      const [live] = await db.select<{ naics_codes: string[] | null; psc_codes: string[] | null; keywords: string[] | null }>(
        'user_notification_settings', 'naics_codes, psc_codes, keywords', { eq: { id: plan.settings.id } });
      if (!live) throw new Error('destination settings row is gone');
      await db.update('user_notification_settings', {
        naics_codes: mergeList(live.naics_codes, plan.settings.naics_codes),
        psc_codes: mergeList(live.psc_codes, plan.settings.psc_codes),
        keywords: mergeList(live.keywords, plan.settings.keywords),
      }, { eq: { id: plan.settings.id } });
      await done(current);
    }

    current = 'business-profile';
    if (pending(current)) {
      if (plan.businessProfiles.length) await db.update('user_business_profiles', { user_email: to }, byIds(plan.businessProfiles));
      await done(current);
    }

    current = 'watchlist';
    if (pending(current)) {
      if (plan.watchlist.searches.length) await db.update('saved_searches', { user_email: to }, byIds(plan.watchlist.searches));
      if (plan.watchlist.snapshots.length) await db.update('daily_saved_search_snapshots', { user_email: to }, byIds(plan.watchlist.snapshots));
      await done(current);
    }

    current = 'vault';
    if (pending(current)) await fence([from, to], async () => {
      // Files first: every object is copied and digest-verified before any row points at it.
      for (const f of plan.vault.files) {
        const { sha256 } = await files.copyVerified(f.src, f.dst);
        manifest.fileDigests[f.dst] = sha256;
      }
      await manifests.save(manifest);
      // Path and owner change together, one row at a time, by id, and only while the row still holds the planned
      // source path. A row an earlier attempt already moved is left alone, so a file the user replaced since is kept.
      for (const f of plan.vault.files) {
        if (await db.update(f.table, { user_email: to, [f.col]: f.dst }, { eq: { id: f.id, [f.col]: f.src } })) continue;
        const [row] = await db.select<Record<string, string | null>>(f.table, `id, user_email, ${f.col}`, { eq: { id: f.id } });
        if (!row) throw new Error(`${f.table}/${f.id}: row is gone`);
        if (norm(row.user_email ?? '') !== to) throw new Error(`${f.table}/${f.id}: file changed on the source before the move: reconcile by hand`);
      }
      const withFile = new Set(plan.vault.files.map((f) => `${f.table}/${f.id}`));
      for (const [table, ids] of Object.entries(plan.vault.rows)) {
        const rest = ids.filter((id) => !withFile.has(`${table}/${id}`));
        if (rest.length) await db.update(table, { user_email: to }, byIds(rest));
      }
      if (plan.vault.identity) await db.update('user_identity_profile', { user_email: to }, { eq: { user_email: from } });
      await done(current);
    });

    current = 'pipeline';
    if (pending(current)) {
      // A row is patched only while user_email, owner_email AND workspace_id all still hold their planned originals.
      // A row an earlier attempt moved keeps any edit made since; a row edited on the source first stops the run.
      const original = new Map(plan.pipeline.original.map((r) => [r.id, r]));
      for (const p of plan.pipeline.patches) {
        const o = original.get(p.id);
        if (!o) throw new Error(`user_pipeline/${p.id}: no planned original`);
        if (await db.update('user_pipeline', { user_email: p.user_email, owner_email: p.owner_email, workspace_id: p.workspace_id },
          matchOriginal(o))) continue;
        const [row] = await db.select<{ user_email: string }>('user_pipeline', 'id, user_email', { eq: { id: p.id } });
        if (!row) throw new Error(`user_pipeline/${p.id}: row is gone`);
        if (norm(row.user_email) !== to) throw new Error(`user_pipeline/${p.id}: changed on the source before the move: reconcile by hand`);
      }
      if (plan.pipeline.documents.length) await db.update('pursuit_documents', { user_email: to }, byIds(plan.pipeline.documents));
      if (plan.pipeline.changes.length) await db.update('pursuit_change_log', { user_email: to }, byIds(plan.pipeline.changes));
      await done(current);
    }

    current = 'verify';
    const bad = await verifyPlan(db, plan, files);
    log(current, { mismatches: bad.length, sample: bad.slice(0, 5) });
    if (bad.length) throw new Error(`verify failed: ${bad.length} planned rows are not at the destination (first: ${bad[0]})`);
    await done(current);

    current = 'pro-off';
    await entitlements.revoke(from);
    const [srcLevel, dstLevel] = [await entitlements.level(from), await entitlements.level(to)];
    log(current, { source: srcLevel, destination: dstLevel });
    // Completion needs confirmed state, not a logged read: paid Pro on the destination, none on the source.
    if (dstLevel !== 'pro-paid') throw new Error(`destination Pro not confirmed after revoke (${dstLevel})`);
    if (srcLevel !== 'free') throw new Error(`source access not confirmed revoked (${srcLevel})`);
    await done(current);

    manifest.attempts.push({ at: now().toISOString() });
    await manifests.save(manifest);
    return manifest;
  } catch (err) {
    const error = err instanceof Error ? err.message : String(err);
    manifest.attempts.push({ at: now().toISOString(), failedStep: current, error });
    try { await manifests.save(manifest); } catch { /* the original error matters more */ }
    throw err;
  }
}
