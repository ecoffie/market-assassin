/**
 * Apply guard for `npm run migrate -- --go` (2026-11-29).
 *
 * Why: on 2026-11-28 a production apply nearly ran from a STALE local main. A migration may be applied only when:
 *   1. the file is on origin/main (freshly fetched) and the local copy is byte-identical to it — i.e. its PR merged and
 *      nothing local differs from what was reviewed;
 *   2. the commit that last changed the file on origin/main is contained in the CURRENT production deploy (the
 *      `maps-account-build:<sha>` stamp production serves on /opportunity-map, the same stamp
 *      scripts/dhs-forecast-identity-migration.ts reads).
 * Anything unknown (the stamp unreadable, the production commit unfetchable) REFUSES — an unverifiable apply is not a
 * safe apply. Approval stays human; this only removes the "did I check main and the deploy?" hand step.
 */

export interface GuardDeps {
  /** Content of `path` at origin/main (after a fresh fetch), or null when absent there. */
  mainContent(path: string): string | null;
  /** The local working-tree content of `path`. */
  localContent(path: string): string;
  /** The commit on origin/main that last changed `path`, or null. */
  lastMainCommit(path: string): string | null;
  /** The commit production is serving, or null when unreadable. */
  servingSha(): Promise<string | null>;
  /** true / false, or null when it cannot be determined (e.g. the serving commit cannot be fetched). */
  isAncestor(commit: string, of: string): boolean | null;
}

export interface GuardResult { ok: boolean; servingSha: string | null; lines: string[] }

const SHA = /^[0-9a-f]{40}$/i;

export async function checkApplyGuard(paths: string[], deps: GuardDeps): Promise<GuardResult> {
  const lines: string[] = [];
  let ok = true;
  const bad = (m: string) => { ok = false; lines.push(`✗ ${m}`); };
  const serving = await deps.servingSha();
  if (!serving || !SHA.test(serving)) bad(`production build stamp unreadable (${serving ?? 'none'}) — cannot prove the deploy contains these migrations`);
  else lines.push(`  production is serving ${serving.slice(0, 12)}`);

  for (const path of paths) {
    const name = path.split('/').pop();
    const main = deps.mainContent(path);
    if (main == null) { bad(`${name} is not on origin/main — merge its PR first`); continue; }
    if (main !== deps.localContent(path)) { bad(`${name} differs from origin/main — the local copy is stale or edited; check out main`); continue; }
    const commit = deps.lastMainCommit(path);
    if (!commit) { bad(`${name}: no origin/main commit found for the file`); continue; }
    if (!serving || !SHA.test(serving)) continue;
    const contained = deps.isAncestor(commit, serving);
    if (contained === true) lines.push(`  ✓ ${name}: on main at ${commit.slice(0, 12)}, contained in production`);
    else if (contained === false) bad(`${name}: its merge ${commit.slice(0, 12)} is NOT in the production deploy ${serving.slice(0, 12)} — deploy first`);
    else bad(`${name}: cannot determine whether ${commit.slice(0, 12)} is in production ${serving.slice(0, 12)} (fetch failed)`);
  }
  return { ok, servingSha: serving, lines };
}

/** Parse the production build stamp out of the /opportunity-map HTML. */
export function parseBuildStamp(html: string): string | null {
  const m = /maps-account-build:([a-fA-F0-9]{40})\b/.exec(html);
  return m ? m[1].toLowerCase() : null;
}
