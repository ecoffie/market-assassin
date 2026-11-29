/**
 * Client Package v1 runner (tasks/client-package-v1-design.md §5). PURE: all I/O is injected.
 *
 *   - Runs ONLY in an authorized client scope (Coach Mode client workspace). No client scope = refuse; it never falls
 *     back to the coach's own Vault.
 *   - Each recipe runs independently (runRecipe): skipped / failed / failing its grade = "not built" with a reason.
 *   - A built section is stamped (recipe, package, client, UEI; stored only) and saved as a NEW VERSION of that client's
 *     previous file for the same recipe, never an overwrite (Eric decision 4). The package index is saved last, also
 *     as a new version of the previous index.
 */
import { buildPackageIndex, CLIENT_PACKAGE_V1, indexRowFor, type IndexRow } from './package';
import { recipeRef, runRecipe, stampRecipe, type PackageInput, type Recipe } from './recipes';
import type { DocModel } from '@/lib/documents/model';

export const INDEX_RECIPE_ID = 'client_package_index';
/** Customer-facing (the index is a client document); the technical reason is logged server-side only. */
export const REASON_NOT_SAVED = 'could not be saved right now; try again later';
export const INDEX_NOT_SAVED = 'The package index could not be saved right now';

export interface PackageRunDeps {
  /** The authorized client workspace for this request, or null when the caller is not acting for a client. */
  clientWorkspaceId: string | null;
  clientName: string;
  /** Per-recipe I/O, keyed by recipe id. */
  recipeDeps: Record<string, unknown>;
  /** The client's latest saved file for a recipe (to version on), or null. */
  findLatest(recipeId: string): Promise<string | null>;
  save(model: DocModel, revisesDocumentId: string | null): Promise<{ ok: true; documentId: string | null; version: number | null } | { ok: false; reason: string }>;
  newPackageId(): string;
  today(): string;
  recipes?: ReadonlyArray<Recipe<unknown>>;
}

export type PackageRunResult =
  | { ok: true; packageId: string; rows: IndexRow[]; index: { documentId: string | null; version: number | null } | null; indexError?: string }
  | { ok: false; error: 'client_scope_required' | 'invalid_uei'; note: string };

export async function runClientPackage(input: PackageInput, deps: PackageRunDeps): Promise<PackageRunResult> {
  if (!deps.clientWorkspaceId) {
    return { ok: false, error: 'client_scope_required', note: 'Open the client in Coach Mode first. A client package is filed in that client’s workspace only.' };
  }
  const uei = String(input.uei || '').trim().toUpperCase();
  if (!/^[A-Z0-9]{12}$/.test(uei)) return { ok: false, error: 'invalid_uei', note: 'Enter the client’s 12-character SAM UEI.' };

  const packageId = deps.newPackageId();
  const ctx = { packageId, clientWorkspaceId: deps.clientWorkspaceId, uei };
  const rows: IndexRow[] = [];
  for (const r of deps.recipes ?? CLIENT_PACKAGE_V1) {
    const res = await runRecipe(r, { ...input, uei }, deps.recipeDeps[r.id]);
    if (res.status !== 'built') { rows.push(indexRowFor(r, res)); continue; }
    const prev = await deps.findLatest(r.id).catch(() => null);
    const saved = await deps.save(stampRecipe(res.model, r, ctx), prev).catch((e: unknown) => ({ ok: false as const, reason: e instanceof Error ? e.message : 'save failed' }));
    if (!saved.ok) console.warn(`[client-package] ${recipeRef(r)} could not be saved: ${saved.reason}`); // detail: logs only
    rows.push(saved.ok
      ? indexRowFor(r, { status: 'built', documentId: saved.documentId, version: saved.version })
      : indexRowFor(r, { status: 'not_built', reason: REASON_NOT_SAVED }));
  }

  const indexModel = buildPackageIndex({ clientName: deps.clientName, packageId, rows, today: deps.today() });
  const prevIndex = await deps.findLatest(INDEX_RECIPE_ID).catch(() => null);
  const savedIndex = await deps.save(indexModel, prevIndex).catch((e: unknown) => ({ ok: false as const, reason: e instanceof Error ? e.message : 'save failed' }));
  if (!savedIndex.ok) console.warn(`[client-package] index could not be saved: ${savedIndex.reason}`); // detail: logs only
  return savedIndex.ok
    ? { ok: true, packageId, rows, index: { documentId: savedIndex.documentId, version: savedIndex.version } }
    : { ok: true, packageId, rows, index: null, indexError: INDEX_NOT_SAVED };
}
