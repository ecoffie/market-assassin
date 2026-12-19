/**
 * Label-set status and provenance (Data Core harness plan, phase 0, rules 2, 3 and 7).
 *
 * Every label file carries a top-level `dataset` block:
 *   status: 'blind' (nobody has looked at failures on it: may score a pass) | 'seen' (failures inspected, or rules
 *           written from it: reported, never a pass) | 'dev' (a tuning set)
 *   status_reason, labelled_by { type, model, session_or_pr, blind_to_rules, note }, rubric_version
 *
 * Why: on 2026-12-11 record checks v3 scored 0 false alarms on three sets that had all quietly become "seen", and then
 * tied main on an unseen draw. Nothing in the files said they were no longer blind. Provenance is recorded in the file,
 * not inferred from git: every session acts on GitHub as one account (docs/agents/release-trains.md).
 */
export type DatasetStatus = 'blind' | 'seen' | 'dev';

export interface DatasetMeta {
  status: DatasetStatus;
  status_reason: string;
  labelled_by: {
    type: 'human' | 'agent' | 'mixed';
    model: string | null;
    session_or_pr: string | null;
    blind_to_rules: boolean | null;
    note?: string;
  };
  rubric_version: string | null;
}

const STATUSES = new Set<DatasetStatus>(['blind', 'seen', 'dev']);
const TYPES = new Set(['human', 'agent', 'mixed']);

/** Read and validate a label file's `dataset` block. Throws a message naming the file and the missing piece. */
export function readDatasetMeta(json: unknown, file: string): DatasetMeta {
  const d = (json as { dataset?: unknown } | null)?.dataset as Partial<DatasetMeta> | undefined;
  if (!d || typeof d !== 'object') throw new Error(`${file}: no "dataset" block (status, status_reason, labelled_by, rubric_version)`);
  if (!STATUSES.has(d.status as DatasetStatus)) throw new Error(`${file}: dataset.status must be blind, seen or dev (got ${JSON.stringify(d.status)})`);
  if (typeof d.status_reason !== 'string' || !d.status_reason.trim()) throw new Error(`${file}: dataset.status_reason is required`);
  const l = d.labelled_by;
  if (!l || typeof l !== 'object' || !TYPES.has(l.type)) throw new Error(`${file}: dataset.labelled_by.type must be human, agent or mixed`);
  for (const k of ['model', 'session_or_pr'] as const) if (!(k in l) || (l[k] !== null && typeof l[k] !== 'string')) throw new Error(`${file}: dataset.labelled_by.${k} must be a string or null (unknown)`);
  if (!('blind_to_rules' in l) || (l.blind_to_rules !== null && typeof l.blind_to_rules !== 'boolean')) throw new Error(`${file}: dataset.labelled_by.blind_to_rules must be true, false or null (unknown)`);
  if (!('rubric_version' in d) || (d.rubric_version !== null && typeof d.rubric_version !== 'string')) throw new Error(`${file}: dataset.rubric_version must be a string or null (unknown)`);
  return d as DatasetMeta;
}

/** Flags that print per-case failures. On a blind set they would make it seen, so they are refused. */
export const PER_CASE_FLAGS = ['--detail', '--missed', '--alarms', '--rule', '--piid', '--write-results', '--replay-out'] as const;

/** True when argv carries the flag in either `--flag value` or `--flag=value` form. */
export const hasFlag = (argv: readonly string[], flag: string): boolean => argv.some((a) => a === flag || a.startsWith(`${flag}=`));

export function perCaseOutputRefusal(meta: DatasetMeta, file: string, argv: readonly string[]): string | null {
  if (meta.status !== 'blind') return null;
  const used = PER_CASE_FLAGS.filter((f) => hasFlag(argv, f));
  if (!used.length) return null;
  return `${file} is a BLIND set: ${used.join(', ')} would print or save per-case results and make it seen. Score it without them, or mark the set "seen" in its dataset block first.`;
}

/** The banner printed for a non-blind set: its numbers are never a release gate. Null for a blind set. */
export function datasetBanner(meta: DatasetMeta, file: string): string | null {
  if (meta.status === 'blind') return null;
  return `DEV ONLY — ${file} is ${meta.status.toUpperCase()} (${meta.status_reason}): not a release gate.`;
}

/**
 * A broken run must not look like a result (rule 7): zero scored cases, or more than half undecidable (unless the caller
 * passed --allow-high-unknown), is a set-up failure. The NaN wait on 2026-12-11 turned every case undecidable and the
 * run still printed a score.
 */
export function runTripwire(o: { total: number; undecided: number; allowHighUnknown: boolean }): string | null {
  if (o.total === 0) return 'no cases were scored: a set-up failure, not a result';
  if (!o.allowHighUnknown && o.undecided / o.total > 0.5) return `${o.undecided} of ${o.total} cases undecidable (over 50%): likely a set-up failure; re-run with --allow-high-unknown if this is expected`;
  return null;
}
