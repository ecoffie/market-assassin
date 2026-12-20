/**
 * The weekly ingest step that keeps `award_district_facts` current: after the awards MERGE, the
 * same staged CSV rows are MERGEd into the facts table on txn_id. Runs only when the table
 * exists (tasks/district-profile/01 applied); before that it logs one line and does nothing.
 *
 * A failure here never undoes or fails the awards MERGE: the awards warehouse is the product of
 * the run. It is logged as an ERROR, and the gap is visible in the profile itself (district
 * dollars land under NOT_LOADED and the coverage block reports them).
 */

import { buildFactsMergeSql, FACTS_TABLE } from './facts-schema';

/** Runs `bq` with argv and optional stdin, returning stdout; throws on a non-zero exit. */
export type BqRunner = (args: string[], input?: string) => string;

export type FactsMergeOutcome =
  | { status: 'skipped_table_absent' }
  | { status: 'merged' }
  | { status: 'failed'; error: string };

export function runDistrictFactsMerge(input: {
  run: BqRunner;
  log: (message: string) => void;
  project: string;
  dataset: string;
  stagingTable: string;
  jobId?: string;
}): FactsMergeOutcome {
  const { run, log, project, dataset } = input;
  try {
    run(['--project_id=' + project, 'show', '--format=json', `${project}:${dataset}.${FACTS_TABLE}`]);
  } catch (e) {
    // Only a definite "Not found" means the table is absent. Expired credentials, a 5xx or a
    // permission error is a FAILED step, never reported as "not created yet".
    const text = `${e instanceof Error ? e.message : String(e)}\n${String((e as { stderr?: unknown })?.stderr ?? '')}`;
    if (/Not found: Table/i.test(text)) {
      log(`district facts: ${FACTS_TABLE} does not exist yet (tasks/district-profile/01 not applied) — skipped`);
      return { status: 'skipped_table_absent' };
    }
    const error = text.trim().split('\n')[0];
    log(`ERROR: district facts: could not read ${FACTS_TABLE} (${error}); awards MERGE is unaffected`);
    return { status: 'failed', error };
  }
  const sql = buildFactsMergeSql({
    factsFq: `${project}.${dataset}.${FACTS_TABLE}`,
    stagingFq: `${project}.${dataset}.${input.stagingTable}`,
  });
  try {
    run(['--project_id=' + project, ...(input.jobId ? [`--job_id=${input.jobId}`] : []), 'query', '--nouse_legacy_sql'], sql);
    log(`district facts: MERGE staging → ${FACTS_TABLE} on txn_id complete${input.jobId ? ` (job ${input.jobId})` : ''}`);
    return { status: 'merged' };
  } catch (e) {
    const error = e instanceof Error ? e.message.split('\n')[0] : String(e);
    log(`ERROR: district facts MERGE failed (${error}); awards MERGE is unaffected; the district profile shows the gap as not-yet-loaded`);
    return { status: 'failed', error };
  }
}
