/**
 * `npm run eval -- --explain <suite>:<case>` (Q15): why did a case flip from pass to fail?
 *
 *   1. findFlip      — in the suite's history (Q14), the LAST run where the case passed and the FIRST later run where
 *                      it failed. Ungraded runs (pass: null) are skipped, never read as a pass or a fail.
 *   2. diffFingerprints — what changed between those two runs' fingerprints (Q13): the commit, the requested
 *                      models, each prompt by name, the tool list, the staging config, each run setting, the case set.
 *   3. isolateCause  — one change: that is the cause. Several: re-run with EACH change applied alone (through an
 *                      injected runner) and name the one(s) that make the case fail. A change the runner cannot
 *                      apply alone (a new commit, a prompt only reachable through code) is reported as not
 *                      isolatable, with the range to bisect, never guessed.
 *
 * Pure apart from the injected runner. The CLI supplies a runner for the changes it can apply at run time.
 */
import type { HistoryRow } from './history';

export type ChangeKind = 'git' | 'dirty' | 'model' | 'prompt' | 'tools' | 'staging' | 'setting' | 'cases' | 'config' | 'unrecorded';

export interface Change {
  kind: ChangeKind;
  /** Prompt name or setting key, when the change is to one named part. */
  key?: string;
  before: unknown;
  after: unknown;
}

export interface Flip { lastPass: HistoryRow; firstFail: HistoryRow }

type Fp = NonNullable<HistoryRow['fingerprint']>;

/** The last run where `caseId` passed and the first LATER run where it failed. null = no such flip. */
export function findFlip(rows: HistoryRow[], caseId: string): Flip | null {
  // The MOST RECENT incident: pass → fail → pass → fail explains the latest regression, not the first one.
  let lastPass: HistoryRow | null = null;
  let flip: Flip | null = null;
  for (const r of rows) {
    const c = r.cases.find((x) => x.id === caseId);
    if (!c || c.pass === null) continue;
    if (c.pass) lastPass = r;
    else if (lastPass) { flip = { lastPass, firstFail: r }; lastPass = null; }
  }
  return flip;
}

const same = (a: unknown, b: unknown) => JSON.stringify(a ?? null) === JSON.stringify(b ?? null);

/** Every part that differs between two run fingerprints. A missing fingerprint on either side is itself reported. */
export function diffFingerprints(before: HistoryRow['fingerprint'], after: HistoryRow['fingerprint']): Change[] {
  // A run without a fingerprint says nothing about WHAT changed: report it as unrecorded, never as a commit change.
  if (!before || !after) return before === after ? [] : [{ kind: 'unrecorded', before: before ? 'recorded' : 'no fingerprint', after: after ? 'recorded' : 'no fingerprint' }];
  const out: Change[] = [];
  const b = before as Fp, a = after as Fp;
  if (!same(b.git_sha, a.git_sha)) out.push({ kind: 'git', before: b.git_sha, after: a.git_sha });
  if (!same(b.git_dirty, a.git_dirty)) out.push({ kind: 'dirty', before: b.git_dirty, after: a.git_dirty });
  // A config switch also changes its requested models and its resolved staging value: ONE change (one trial), never
  // three "independent" causes. A same-named config whose resolved value changed (a code edit) is one `staging`
  // change that carries its models; only a model change with neither is a `model` change.
  const configChanged = !same(b.config, a.config);
  const stagingChanged = !same(b.staging_config, a.staging_config);
  const modelsChanged = !same(b.models, a.models);
  if (configChanged) out.push({ kind: 'config', before: { config: b.config, models: b.models, staging: b.staging_config }, after: { config: a.config, models: a.models, staging: a.staging_config } });
  else if (stagingChanged) out.push({ kind: 'staging', before: { staging: b.staging_config, models: b.models }, after: { staging: a.staging_config, models: a.models } });
  else if (modelsChanged) out.push({ kind: 'model', before: b.models, after: a.models });
  for (const k of [...new Set([...Object.keys(b.prompts ?? {}), ...Object.keys(a.prompts ?? {})])].sort()) {
    // Case inputs are part of the case set, reported once as `cases` when the set changed; here only prompt text.
    if (!same(b.prompts?.[k], a.prompts?.[k])) out.push({ kind: 'prompt', key: k, before: b.prompts?.[k] ?? null, after: a.prompts?.[k] ?? null });
  }
  if (!same(b.tools, a.tools)) out.push({ kind: 'tools', before: b.tools, after: a.tools });
  for (const k of [...new Set([...Object.keys(b.settings ?? {}), ...Object.keys(a.settings ?? {})])].sort()) {
    if (!same(b.settings?.[k], a.settings?.[k])) out.push({ kind: 'setting', key: k, before: b.settings?.[k] ?? null, after: a.settings?.[k] ?? null });
  }
  if (!same(b.cases, a.cases)) out.push({ kind: 'cases', before: b.cases, after: a.cases });
  return out;
}

/**
 * Re-run with ONE change applied on top of the passing run's inputs. true = the case passes, false = it fails,
 * null = this change cannot be applied alone by the runner (e.g. a new commit, or a prompt that lives in code).
 */
export type IsolationRunner = (applied: Change) => Promise<boolean | null>;

export interface Isolation {
  method: 'no-change' | 'single-change' | 'isolated' | 'inconclusive';
  /** The change(s) that, applied alone, make the case fail. */
  cause: Change[];
  /** Changes the runner could not apply alone. */
  notIsolatable: Change[];
  /** Per change: its re-run result (true pass / false fail / null not applied). */
  trials: Array<{ change: Change; pass: boolean | null }>;
}

export async function isolateCause(changes: Change[], runner: IsolationRunner): Promise<Isolation> {
  if (!changes.length) return { method: 'no-change', cause: [], notIsolatable: [], trials: [] };
  // A missing fingerprint is the absence of evidence, never a cause.
  if (changes.some((c) => c.kind === 'unrecorded')) return { method: 'inconclusive', cause: [], notIsolatable: changes.filter((c) => c.kind === 'unrecorded'), trials: [] };
  if (changes.length === 1) return { method: 'single-change', cause: [changes[0]], notIsolatable: [], trials: [] };
  const trials: Isolation['trials'] = [];
  for (const change of changes) {
    let pass: boolean | null;
    try { pass = await runner(change); } catch { pass = null; }
    trials.push({ change, pass });
  }
  const cause = trials.filter((t) => t.pass === false).map((t) => t.change);
  const notIsolatable = trials.filter((t) => t.pass === null).map((t) => t.change);
  // A named cause only when at least one change alone reproduced the failure. Otherwise: inconclusive (an
  // interaction between changes, or the cause sits in a change that could not be applied alone).
  return { method: cause.length ? 'isolated' : 'inconclusive', cause, notIsolatable, trials };
}

const label = (c: Change) => `${c.kind}${c.key ? ` ${c.key}` : ''}`;
const short = (v: unknown) => {
  const s = typeof v === 'string' ? v : JSON.stringify(v);
  return s && s.length > 16 && /^[0-9a-f]{16,}$/.test(s) ? s.slice(0, 12) : (s ?? 'null').slice(0, 80);
};

export function explainMarkdown(suite: string, caseId: string, flip: Flip, changes: Change[], iso: Isolation): string {
  const lines = [
    `### ${suite}:${caseId} — pass → fail`,
    `last pass ${flip.lastPass.at} (fingerprint ${flip.lastPass.fingerprint?.id.slice(0, 12) ?? 'none'}) → first fail ${flip.firstFail.at} (fingerprint ${flip.firstFail.fingerprint?.id.slice(0, 12) ?? 'none'})`,
    '',
    changes.length ? 'What changed:' : 'Nothing in the fingerprint changed between the two runs.',
    ...changes.map((c) => `- ${label(c)}: ${short(c.before)} → ${short(c.after)}`),
    '',
  ];
  if (iso.method === 'single-change' || iso.method === 'isolated') lines.push(`**Caused by: ${iso.cause.map(label).join(', ')}**${iso.method === 'isolated' ? ' (re-run with each change alone)' : ' (the only RECORDED change, not replayed: a flaky case or a change outside the fingerprint can look the same; re-run the passing configuration to confirm)'}`);
  else if (iso.method === 'no-change') lines.push('**No cause in the fingerprint**: the case is flaky, or what changed is outside the fingerprint (data, a deployment). Re-run the last passing configuration to check.');
  else lines.push('**Inconclusive**: no single change reproduced the failure alone (an interaction, or a change that cannot be applied alone).');
  for (const t of iso.trials) lines.push(`  - alone: ${label(t.change)} → ${t.pass === null ? 'not applied (cannot be isolated at run time)' : t.pass ? 'pass' : 'FAIL'}`);
  const git = [...changes, ...iso.notIsolatable].find((c) => c.kind === 'git');
  if (git && typeof git.before === 'string' && typeof git.after === 'string' && iso.method !== 'single-change' && iso.method !== 'isolated') {
    lines.push('', `Bisect the code change: \`git bisect start ${git.after} ${git.before}\`, then run this case at each step.`);
  }
  return lines.join('\n');
}
