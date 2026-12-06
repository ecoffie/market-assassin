/**
 * `npm run eval -- --explain <suite>:<case>` (Q15), pure part. From the run history (history.ts):
 *   1. find the case's LAST PASSING run and the FIRST FAILING run after it (same config: a case that passes on one
 *      config and fails on another is a config comparison, not a change over time);
 *   2. diff their fingerprints (fingerprint.ts) and name every input that moved;
 *   3. list ISOLATION candidates: single changes that can be reverted one at a time at the failing commit
 *      (scripts/eval/explain.mts re-runs the case per candidate with --isolate).
 * An ungraded (null) run is never a pass and never a failure: it is skipped, and counted, so a gap is visible.
 */
import type { RunFingerprint } from './fingerprint';
import type { HistoryEntry } from './history';

export interface Transition {
  lastPass: { entry: HistoryEntry; index: number } | null;
  firstFail: { entry: HistoryEntry; index: number } | null;
  /** Runs of this case between the two (or after the last pass) that were ungraded or errored. */
  ungradedBetween: number;
  /** How many history runs included the case at all (for this config). */
  runsWithCase: number;
}

const caseOf = (e: HistoryEntry, id: string) => e.cases.find((c) => c.id === id);

/** The newest pass→fail transition for a case. `config` undefined = the config of the newest run with the case. */
export function findTransition(entries: HistoryEntry[], caseId: string, config?: string | null): Transition {
  const withCase = entries.map((entry, index) => ({ entry, index })).filter(({ entry }) => !!caseOf(entry, caseId));
  const cfg = config !== undefined ? config : withCase.length ? withCase[withCase.length - 1].entry.config : null;
  const runs = withCase.filter(({ entry }) => entry.config === cfg);
  // Walk back from the newest failure to the pass that precedes it.
  let firstFail: Transition['firstFail'] = null;
  let lastPass: Transition['lastPass'] = null;
  let ungradedBetween = 0;
  for (let i = runs.length - 1; i >= 0; i--) {
    const p = caseOf(runs[i].entry, caseId)!.pass;
    if (p === true) { if (firstFail) { lastPass = runs[i]; break; } continue; }
    if (p === false) { firstFail = runs[i]; ungradedBetween = 0; continue; }
    if (firstFail) ungradedBetween++;
  }
  // `firstFail` ends as the EARLIEST failure after the last pass (the walk overwrote it on each older failure).
  return { lastPass, firstFail, ungradedBetween, runsWithCase: runs.length };
}

export type Change =
  | { kind: 'git'; from: string | null; to: string | null }
  | { kind: 'dirty'; from: boolean | null; to: boolean | null }
  | { kind: 'config'; from: string | null; to: string | null; keys: string[] }
  | { kind: 'models_declared'; from: string[]; to: string[] }
  | { kind: 'models_observed'; from: string[] | null; to: string[] | null }
  | { kind: 'case_prompt'; case: string; from: string | null; to: string | null }
  | { kind: 'other_prompts'; changed: number; added: number; removed: number }
  | { kind: 'tools'; from: string | null; to: string | null; countFrom: number | null; countTo: number | null }
  | { kind: 'pipeline_file'; file: string; from: string | null; to: string | null };

const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

function changedKeys(a: unknown, b: unknown): string[] {
  const o = (v: unknown) => (v && typeof v === 'object' ? (v as Record<string, unknown>) : {});
  const keys = new Set([...Object.keys(o(a)), ...Object.keys(o(b))]);
  return [...keys].filter((k) => !same(o(a)[k], o(b)[k])).sort();
}

/** Every input that differs between the passing and the failing run. */
export function diffFingerprints(a: RunFingerprint | null, b: RunFingerprint | null, caseId: string): Change[] | null {
  if (!a || !b) return null;
  const out: Change[] = [];
  if (a.git.sha !== b.git.sha) out.push({ kind: 'git', from: a.git.sha, to: b.git.sha });
  if (a.git.dirty !== b.git.dirty) out.push({ kind: 'dirty', from: a.git.dirty, to: b.git.dirty });
  if (a.config.name !== b.config.name || a.config.hash !== b.config.hash) {
    out.push({ kind: 'config', from: a.config.name, to: b.config.name, keys: changedKeys(a.config.definition, b.config.definition) });
  }
  if (!same(a.models.declared, b.models.declared)) out.push({ kind: 'models_declared', from: a.models.declared, to: b.models.declared });
  if (!same(a.models.observed, b.models.observed)) out.push({ kind: 'models_observed', from: a.models.observed, to: b.models.observed });
  const pa = a.prompts.by_case, pb = b.prompts.by_case;
  if ((pa[caseId] ?? null) !== (pb[caseId] ?? null)) out.push({ kind: 'case_prompt', case: caseId, from: pa[caseId] ?? null, to: pb[caseId] ?? null });
  const others = new Set([...Object.keys(pa), ...Object.keys(pb)].filter((k) => k !== caseId));
  let changed = 0, added = 0, removed = 0;
  for (const k of others) { if (!(k in pa)) added++; else if (!(k in pb)) removed++; else if (pa[k] !== pb[k]) changed++; }
  if (changed || added || removed) out.push({ kind: 'other_prompts', changed, added, removed });
  if ((a.tools?.hash ?? null) !== (b.tools?.hash ?? null)) {
    out.push({ kind: 'tools', from: a.tools?.hash ?? null, to: b.tools?.hash ?? null, countFrom: a.tools?.count ?? null, countTo: b.tools?.count ?? null });
  }
  const fa = a.pipeline?.files ?? {}, fb = b.pipeline?.files ?? {};
  for (const f of [...new Set([...Object.keys(fa), ...Object.keys(fb)])].sort()) {
    if ((fa[f] ?? null) !== (fb[f] ?? null)) out.push({ kind: 'pipeline_file', file: f, from: fa[f] ?? null, to: fb[f] ?? null });
  }
  return out;
}

export function describeChange(c: Change): string {
  const s8 = (v: string | null) => (v ? v.slice(0, 8) : 'none');
  switch (c.kind) {
    case 'git': return `commit ${s8(c.from)} → ${s8(c.to)}`;
    case 'dirty': return `working tree dirty ${c.from} → ${c.to} (a dirty run matches no commit)`;
    case 'config': return `config ${c.from ?? 'default'} → ${c.to ?? 'default'}${c.keys.length ? ` (changed: ${c.keys.join(', ')})` : ''}`;
    case 'models_declared': return `declared models [${c.from.join(', ')}] → [${c.to.join(', ')}]`;
    case 'models_observed': return `observed models [${(c.from ?? []).join(', ') || 'none'}] → [${(c.to ?? []).join(', ') || 'none'}]`;
    case 'case_prompt': return `THIS CASE's prompt changed (${s8(c.from)} → ${s8(c.to)})`;
    case 'other_prompts': return `other cases: ${c.changed} prompt(s) changed, ${c.added} added, ${c.removed} removed`;
    case 'tools': return `tool list ${s8(c.from)} → ${s8(c.to)} (${c.countFrom ?? '?'} → ${c.countTo ?? '?'} tools)`;
    case 'pipeline_file': return `pipeline file ${c.file} ${c.from === null ? 'added' : c.to === null ? 'removed' : 'changed'}`;
  }
}

/**
 * Single changes that can be reverted one at a time at the failing commit: each changed pipeline file, plus (when the
 * commit moved) every other file changed between the two commits, capped. Config and model changes are named but
 * cannot be reverted by a file checkout; the CLI reports them as such.
 */
export function isolationCandidates(changes: Change[], filesBetween: string[], cap = 25): { files: string[]; capped: boolean } {
  const pipeline = changes.filter((c): c is Extract<Change, { kind: 'pipeline_file' }> => c.kind === 'pipeline_file').map((c) => c.file);
  const rest = filesBetween.filter((f) => !pipeline.includes(f) && /\.(m?[jt]sx?|json|md|sql)$/.test(f) && !f.startsWith('evals/history/'));
  const all = [...pipeline, ...rest];
  return { files: all.slice(0, cap), capped: all.length > cap };
}
