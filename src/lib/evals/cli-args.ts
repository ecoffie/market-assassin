/**
 * Argument checks for scripts/eval/run.mts that must run BEFORE any paid call.
 *
 * Found while recording the suite A baseline (2026-12-12): the --record-baseline guards ran after runSuite(), so a
 * refused baseline spent the whole budget and then exited 2 without writing anything. A token also had to sit on the
 * command line or in the environment.
 */
import { readFileSync, statSync } from 'node:fs';

/** The reason --record-baseline is refused, or null. Same messages as before; now checked before any case runs. */
export function recordBaselineRefusal(o: {
  configs: number;
  only: ReadonlySet<string> | null;
  postDeploy: boolean;
  postDeployCases: number | null;
}): string | null {
  if (Math.max(1, o.configs) !== 1) return '--record-baseline takes one config';
  if (o.only && !(o.postDeploy && o.postDeployCases !== null && o.only.size === o.postDeployCases)) return '--record-baseline records the whole suite: drop --only';
  return null;
}

/**
 * Read an auth token from a file only its owner can read (mode 0600 or tighter). Refuses a file readable or writable
 * by group or others, an empty file, or a missing one. The token is returned, never printed; errors name the path,
 * never the contents.
 */
export function readTokenFile(path: string, fs: { statSync: typeof statSync; readFileSync: typeof readFileSync } = { statSync, readFileSync }): { token: string } | { error: string } {
  let mode: number;
  try {
    mode = fs.statSync(path).mode;
  } catch {
    return { error: `--token-file ${path}: not found or unreadable` };
  }
  if ((mode & 0o077) !== 0) return { error: `--token-file ${path}: readable or writable by group or others (mode ${(mode & 0o777).toString(8)}); run chmod 600 ${path}` };
  const token = String(fs.readFileSync(path, 'utf8')).trim();
  if (!token) return { error: `--token-file ${path}: empty` };
  return { token };
}
