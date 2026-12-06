/**
 * Eval run fingerprint (Q13): what a run actually measured, so two runs can be compared and a pass→fail change can be
 * traced to the input that moved (Q15 `--explain`).
 *
 * Recorded in every run's manifest, run file and summary:
 *   git       the commit SHA and whether the tree was dirty (a dirty run matches no commit)
 *   suite     name and kind
 *   config    the staging config name and a hash of its definition (the definition itself, public, is kept too)
 *   models    the models the config DECLARES, and after the run the models the turns OBSERVED (trace usage)
 *   prompts   a hash of EACH case's exact prompt (or, for a suite that sends none, of the case itself), plus a set hash
 *   tools     a hash of the tool definitions offered (null when the suite offers none)
 *   pipeline  a hash of each source file that defines the pipeline under test (Q9: extraction's prompt + code)
 *
 * The id covers every INPUT (everything above except observed models): equal ids mean the same inputs. Hashes are
 * sha256 over stable JSON (sorted keys). Nothing secret or customer-specific is stored: prompts are hashed, never
 * copied; config definitions name models and flags only.
 */
import { createHash } from 'node:crypto';
import type { CaseResult, EvalCase, SuiteKind } from './types';

export const FINGERPRINT_VERSION = 1;

/** What a suite declares about its inputs for one config. Every field is optional; defaults are described below. */
export interface FingerprintParts {
  /** Model ids the config selects (declared). Observed models come from the run itself. */
  models?: string[];
  /** Case id → the exact prompt text the case sends. Default: each case's own JSON. */
  prompts?: Record<string, string>;
  /** Tool definitions offered to the model. Omit or null when the suite offers no tools. */
  tools?: unknown[] | null;
  /** The staging/model config definition (public: model names and flags only). */
  configDefinition?: unknown;
  /** Repo-relative files whose content defines the pipeline under test. */
  pipelineFiles?: string[];
}

export interface RunFingerprint {
  v: number;
  id: string;
  git: { sha: string | null; dirty: boolean | null };
  suite: string;
  kind: SuiteKind;
  config: { name: string | null; hash: string | null; definition: unknown };
  models: { declared: string[]; observed: string[] | null };
  prompts: { count: number; set_hash: string; by_case: Record<string, string> };
  tools: { count: number; hash: string } | null;
  pipeline: { hash: string; files: Record<string, string> } | null;
}

export const sha256 = (s: string): string => createHash('sha256').update(s).digest('hex');
const h16 = (s: string) => sha256(s).slice(0, 16);

/** JSON with object keys sorted at every depth, so equal values always hash equally. */
export function stableJson(v: unknown): string {
  return JSON.stringify(v, (_k, val) => (val && typeof val === 'object' && !Array.isArray(val)
    ? Object.fromEntries(Object.keys(val as Record<string, unknown>).sort().map((k) => [k, (val as Record<string, unknown>)[k]]))
    : val));
}

export function buildFingerprint(input: {
  suite: string;
  kind: SuiteKind;
  config: string | null;
  cases: EvalCase[];
  parts?: FingerprintParts;
  git: { sha: string | null; dirty: boolean | null };
  /** Reads a repo file for the pipeline hash; null = missing (recorded as 'missing', never skipped). */
  readFile?: (path: string) => string | null;
}): RunFingerprint {
  const parts = input.parts ?? {};
  const promptText = parts.prompts ?? Object.fromEntries(input.cases.map((c) => [c.id, stableJson(c)]));
  const by_case: Record<string, string> = {};
  for (const c of input.cases) if (Object.prototype.hasOwnProperty.call(promptText, c.id)) by_case[c.id] = h16(promptText[c.id]);
  const definition = parts.configDefinition ?? null;
  let pipeline: RunFingerprint['pipeline'] = null;
  if (parts.pipelineFiles?.length) {
    const files: Record<string, string> = {};
    for (const f of [...parts.pipelineFiles].sort()) {
      const body = input.readFile?.(f) ?? null;
      files[f] = body === null ? 'missing' : h16(body);
    }
    pipeline = { hash: h16(stableJson(files)), files };
  }
  const tools = parts.tools ? { count: parts.tools.length, hash: h16(stableJson(parts.tools)) } : null;
  const body: Omit<RunFingerprint, 'id'> = {
    v: FINGERPRINT_VERSION,
    git: input.git,
    suite: input.suite,
    kind: input.kind,
    config: { name: input.config, hash: definition === null ? null : h16(stableJson(definition)), definition },
    models: { declared: [...new Set(parts.models ?? [])].sort(), observed: null },
    prompts: { count: Object.keys(by_case).length, set_hash: h16(stableJson(by_case)), by_case },
    tools,
    pipeline,
  };
  return { id: fingerprintId(body), ...body };
}

/** The id hashes every input: everything except observed models. */
export function fingerprintId(fp: Omit<RunFingerprint, 'id'>): string {
  const { models, ...rest } = fp;
  return h16(stableJson({ ...rest, models: { declared: models.declared } }));
}

/** After a run: the models its turns actually used (union over cases). null when no case reported any. */
export function withObservedModels(fp: RunFingerprint, results: ReadonlyArray<Pick<CaseResult, 'models'>>): RunFingerprint {
  const seen = new Set<string>();
  for (const r of results) for (const m of r.models ?? []) if (m) seen.add(m);
  return { ...fp, models: { ...fp.models, observed: seen.size ? [...seen].sort() : null } };
}

/** One line for summaries: enough to tell two runs apart at a glance. */
export function fingerprintLine(fp: RunFingerprint): string {
  const models = fp.models.observed ?? fp.models.declared;
  return [
    `fingerprint ${fp.id}`,
    `sha ${fp.git.sha?.slice(0, 8) ?? 'unknown'}${fp.git.dirty ? '+dirty' : ''}`,
    `models ${models.length ? models.join(',') : '–'}${fp.models.observed ? '' : ' (declared)'}`,
    `prompts ${fp.prompts.count}@${fp.prompts.set_hash.slice(0, 8)}`,
    `tools ${fp.tools ? `${fp.tools.count}@${fp.tools.hash.slice(0, 8)}` : '–'}`,
    ...(fp.pipeline ? [`pipeline ${fp.pipeline.hash.slice(0, 8)}`] : []),
    ...(fp.config.name ? [`config ${fp.config.name}${fp.config.hash ? `@${fp.config.hash.slice(0, 8)}` : ''}`] : []),
  ].join(' · ');
}
