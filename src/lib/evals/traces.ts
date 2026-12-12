/**
 * Per-case run traces on disk (loop 2 step 1, #2970 LLMOps). runSuite hands every traced run to a TraceSink; this is
 * the file sink scripts/eval/run.mts uses: `<outDir>/traces/<config>/<case>.run<k>.json`, each holding the turns,
 * every tool call with its arguments and result excerpt, the answer, and the grade. With these, a case can be
 * re-judged, and a failure turned into a golden case, without a new answer call. Files stay in --out (a temp dir by
 * default), never in the repo.
 */
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import type { CaseTraceFile } from './types';
import type { TraceSink } from './harness';

/** A path segment from a case id or config name that can never leave the traces directory. */
export const safeSegment = (s: string) => s.replace(/[^A-Za-z0-9._-]/g, '_').replace(/^\.+/, '_') || '_';

export function traceRelPath(file: Pick<CaseTraceFile, 'config' | 'case_id' | 'run'>): string {
  return join('traces', safeSegment(file.config ?? 'default'), `${safeSegment(file.case_id)}.run${file.run}.json`);
}

/** A sink writing under `outDir`. A write that fails is logged and returns null (the grade stands; the trace is missing). */
export function fileTraceSink(outDir: string): TraceSink {
  return (file) => {
    const rel = traceRelPath(file);
    try {
      mkdirSync(join(outDir, dirname(rel)), { recursive: true });
      writeFileSync(join(outDir, rel), JSON.stringify(file, null, 2));
      return rel;
    } catch (e) {
      console.error(`[eval] trace not written for ${file.case_id} run ${file.run}: ${(e as Error).message}`);
      return null;
    }
  };
}

/** Every trace under `<outDir>/traces/`, ordered by config, case and run. */
export function readCaseTraces(outDir: string): CaseTraceFile[] {
  const root = join(outDir, 'traces');
  if (!existsSync(root)) return [];
  const out: CaseTraceFile[] = [];
  for (const cfg of readdirSync(root)) {
    for (const f of readdirSync(join(root, cfg))) {
      if (f.endsWith('.json')) out.push(JSON.parse(readFileSync(join(root, cfg, f), 'utf8')) as CaseTraceFile);
    }
  }
  return out.sort((a, b) => (a.config ?? '').localeCompare(b.config ?? '') || a.case_id.localeCompare(b.case_id) || a.run - b.run);
}
