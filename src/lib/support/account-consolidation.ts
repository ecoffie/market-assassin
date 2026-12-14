/**
 * Pure rules for consolidating one customer's two Mindy accounts (support repair).
 *
 * The runner is scripts/support/consolidate-account.ts. Every decision that could
 * be wrong in a way a reviewer must check lives here, so it is unit-tested.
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
 * - workspace_id moves only from the source's own workspaces (domain or personal id);
 *   null stays null; any other workspace is refused (it belongs to someone else).
 * created_by / updated_by / is_archived are never touched: they are history.
 */
export function planPipelineRow(row: PipelineRowIn, from: string, to: string): PipelinePatch {
  const f = norm(from);
  const t = norm(to);
  if (norm(row.user_email) !== f) throw new Error(`row ${row.id} is not the source account's`);
  const sourceWorkspaces = new Set([getWorkspaceId(f), personalWorkspaceIdFor(f)]);
  let workspace_id = row.workspace_id;
  if (workspace_id !== null) {
    if (!sourceWorkspaces.has(workspace_id)) {
      throw new Error(`row ${row.id} sits in a workspace the source does not own: refusing to move it`);
    }
    workspace_id = personalWorkspaceIdFor(t);
  }
  const owner_email = row.owner_email && norm(row.owner_email) === f ? t : row.owner_email;
  return { id: row.id, user_email: t, owner_email, workspace_id };
}
