import { parseEnv } from 'node:util';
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

/**
 * A numeric flag, strictly (Data Core harness plan rule 7, "no silent defaults"). Found 2026-12-12: `--runs abc` became
 * NaN, `Math.max(1, NaN)` is NaN, the run loop ran zero cases and the run exited 0. And `--runs` with no value, or
 * followed by another flag, silently fell back to the default. Absent → `fallback`; present without a value, not a
 * finite number, not an integer when one is required, or below `min` → an error naming the flag and what was given.
 */
export function numberFlag(
  argv: readonly string[],
  name: string,
  o: { fallback?: number; integer?: boolean; min?: number } = {},
): { value: number | undefined } | { error: string } {
  const i = argv.indexOf(`--${name}`);
  if (i < 0) return { value: o.fallback };
  const raw = argv[i + 1];
  if (raw === undefined || raw.startsWith('--')) return { error: `--${name} needs a value` };
  const n = raw.trim() === '' ? NaN : Number(raw);
  if (!Number.isFinite(n)) return { error: `--${name} must be a number (got "${raw}")` };
  if (o.integer && !Number.isInteger(n)) return { error: `--${name} must be a whole number (got "${raw}")` };
  if (o.min !== undefined && n < o.min) return { error: `--${name} must be at least ${o.min} (got "${raw}")` };
  return { value: n };
}

/** Keys an eval run may take from `.env.local` when the shell did not set them: the judge key and model, the test
 * account token. Nothing else is read (no database or provider keys), and a value already in the env always wins. */
export const EVAL_ENV_KEYS = ['OPENROUTER_API_KEY', 'ASK_MINDY_BENCHMARK_JUDGE_MODEL', 'MI_AUTH_TOKEN'] as const;

/** Fill only EVAL_ENV_KEYS that are unset, from a dotenv text (parsed by Node's own dotenv parser). Returns the names
 * filled (never values). */
export function fillEvalEnv(dotenv: string, env: Record<string, string | undefined> = process.env): string[] {
  const parsed = parseEnv(dotenv) as Record<string, string>;
  const filled: string[] = [];
  for (const k of EVAL_ENV_KEYS) {
    if (env[k] !== undefined || !parsed[k]) continue; // set, even to '', wins
    env[k] = parsed[k];
    filled.push(k);
  }
  return filled;
}
