/**
 * Eval run fingerprint (Q13, generalizes Q9): what a run's result depends on, recorded in every suite's manifest and
 * run summary so two runs can be compared, and a changed result traced to what changed.
 *
 *   git_sha / git_dirty — the checkout that ran the harness (null = could not be read; never "").
 *   models              — model ids the run REQUESTS (a staging config's explicit models). null = the server's default
 *                         decides and the harness cannot know it; per-turn answering models are measured in the turns.
 *   prompts             — name → sha256 of each prompt text (case inputs and any system prompt the suite can read).
 *   tools               — sha256 of the tool list (names + schemas, order-free). null = the suite has no tool list.
 *   staging_config      — the named config and a hash of its resolved value (a name alone can change meaning).
 *   cases               — sha256 of the frozen case-id list (the cases GRADED).
 *   settings            — run settings that can change a verdict: target host (a preview may serve another commit
 *                         than this checkout), runs per case, judge on/off and its model.
 *   id                  — sha256 of all of the above, canonicalized. Same id = same inputs.
 *
 * Unknown is never a value: a part that could not be established is null, which is distinct from "known empty".
 * Pure: no I/O. The CLI gathers git state; suites supply prompts/tools/models through Suite.fingerprintInputs.
 */
import { createHash } from 'node:crypto';

export interface FingerprintSource {
  git: { sha: string | null; dirty: boolean | null };
  suite: string;
  config: string | null;
  /** The resolved staging config (Ask Mindy model suites), or null when the suite has none. */
  staging: { name: string; value: unknown } | null;
  models: string[] | null;
  /** name → raw prompt text; hashed here, never stored. */
  prompts: Record<string, string>;
  tools: unknown[] | null;
  cases: string[];
  /** Run settings that can change a verdict: target host, runs per case, judge on/off and model, … (null = none). */
  settings?: Record<string, unknown> | null;
}

export interface RunFingerprint {
  id: string;
  git_sha: string | null;
  git_dirty: boolean | null;
  suite: string;
  config: string | null;
  models: string[] | null;
  prompts: Record<string, string>;
  tools: string | null;
  staging_config: { name: string | null; hash: string | null };
  cases: string;
  settings: Record<string, unknown> | null;
  /**
   * Set only on a run that STOPPED early (budget): the cases it actually graded, each with its run count
   * (`<case id>:<runs>`). The id then covers this too, so a stopped run never shares an id with the complete run,
   * nor with a run that stopped at another point (#3034 item 1). Absent on a complete run.
   */
  partial?: { graded: string[] };
}

const sha256 = (s: string) => createHash('sha256').update(s).digest('hex');

/** JSON with object keys sorted at every depth, so key order never changes a hash. */
export function canonicalJson(v: unknown): string {
  if (v === null || typeof v !== 'object') return JSON.stringify(v ?? null);
  if (Array.isArray(v)) return `[${v.map(canonicalJson).join(',')}]`;
  const o = v as Record<string, unknown>;
  return `{${Object.keys(o).filter((k) => o[k] !== undefined).sort().map((k) => `${JSON.stringify(k)}:${canonicalJson(o[k])}`).join(',')}}`;
}

/** Order-free hash of a tool list: each tool canonicalized, then the list sorted. */
export function toolListHash(tools: unknown[]): string {
  return sha256(JSON.stringify(tools.map(canonicalJson).sort()));
}

/**
 * A host as it may be recorded: origin only (scheme, hostname, port). Never userinfo, path, query or fragment: a
 * --host carrying credentials or a protection token must not reach a manifest, a summary or a public history log.
 * null when it is not a URL.
 */
export function safeHost(host: string | null | undefined): string | null {
  if (!host) return null;
  try { const u = new URL(host); return `${u.protocol}//${u.host}`; } catch { return null; }
}

export function stagingConfigFingerprint(name: string, value: unknown): { name: string; hash: string } {
  return { name, hash: sha256(canonicalJson(value)) };
}

/** The fingerprint of a run that stopped early, after grading `graded` (case id → runs completed). */
export function markPartial(fp: RunFingerprint, graded: Array<{ id: string; runs: number }>): RunFingerprint {
  const { id: _id, ...body } = fp;
  void _id;
  const partial = { graded: graded.map((g) => `${g.id}:${g.runs}`).sort() };
  const next = { ...body, partial };
  return { id: sha256(canonicalJson(next)), ...next };
}

export function buildRunFingerprint(src: FingerprintSource): RunFingerprint {
  const prompts: Record<string, string> = {};
  for (const k of Object.keys(src.prompts).sort()) prompts[k] = sha256(src.prompts[k]);
  const body: Omit<RunFingerprint, 'id'> = {
    git_sha: src.git.sha ?? null,
    git_dirty: src.git.dirty ?? null,
    suite: src.suite,
    config: src.config,
    models: src.models === null ? null : [...src.models],
    prompts,
    tools: src.tools === null ? null : toolListHash(src.tools),
    staging_config: src.staging ? stagingConfigFingerprint(src.staging.name, src.staging.value) : { name: null, hash: null },
    cases: sha256(JSON.stringify([...src.cases].sort())),
    settings: src.settings ? JSON.parse(canonicalJson(src.settings)) as Record<string, unknown> : null,
  };
  return { id: sha256(canonicalJson(body)), ...body };
}
