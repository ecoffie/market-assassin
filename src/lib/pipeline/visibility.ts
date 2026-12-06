/**
 * Which pursuits the customer SEES — one rule for the Pipeline page and Ask Mindy's get_my_pipeline (Agent 4,
 * 2026-11-28). Pure; safe on the client.
 *
 * Why: get_my_pipeline counted every user_pipeline row (prod: "83 pursuits: 80 active, 3 completed") while the page
 * showed 28 (17 active, 11 completed). The page (a) de-duplicates — same owner + notice_id (or title) = one pursuit,
 * newest created wins — and (b) hides `is_archived` rows, in that order. Archived is the `is_archived` flag (a
 * soft delete, migration 20260521_pipeline_archive), not stage='archived'.
 *
 * The ORDER matters: when the newest copy of a pursuit is archived, the page hides the pursuit entirely (the older
 * live copy was removed by the de-dupe). Filtering archived rows first would bring that older copy back.
 */

/** Stages the page counts as "completed" (everything else is active). */
export const COMPLETED_PIPELINE_STAGES: ReadonlySet<string> = new Set(['won', 'lost', 'no_bid']);

export interface PipelineVisibilityRow {
  id?: string | null;
  notice_id?: string | null;
  title?: string | null;
  owner_email?: string | null;
  user_email?: string | null;
  created_at?: string | null;
  is_archived?: boolean | null;
  stage?: string | null;
}

/** Same owner + notice_id (or title, else id) = one pursuit; the most recently created wins. Order preserved. */
export function dedupePipelineRows<T extends PipelineVisibilityRow>(rows: T[]): T[] {
  const byKey = new Map<string, T>();
  for (const o of rows) {
    const owner = (o.owner_email || o.user_email || '').toLowerCase();
    const key = `${owner}::${String(o.notice_id || o.title || o.id || '').toLowerCase().trim()}`;
    const existing = byKey.get(key);
    if (!existing || new Date(o.created_at || 0) > new Date(existing.created_at || 0)) byKey.set(key, o);
  }
  return Array.from(byKey.values());
}

/** What the page shows by default: de-duplicated, then archived rows removed. */
export function visiblePipelineRows<T extends PipelineVisibilityRow>(rows: T[], opts: { includeArchived?: boolean } = {}): T[] {
  const deduped = dedupePipelineRows(rows);
  return opts.includeArchived ? deduped : deduped.filter((o) => !o.is_archived);
}

export interface PipelineCounts {
  total: number;
  active_total: number;
  completed_total: number;
  stage_counts: Record<string, number>;
}

/** Counts over already-visible rows (the page's stat strip: active vs completed = won / lost / no_bid). */
export function pipelineCounts(visible: PipelineVisibilityRow[]): PipelineCounts {
  const stage_counts: Record<string, number> = {};
  let completed = 0;
  for (const r of visible) {
    const k = r.stage || 'unknown';
    stage_counts[k] = (stage_counts[k] || 0) + 1;
    if (COMPLETED_PIPELINE_STAGES.has(k)) completed += 1;
  }
  return { total: visible.length, active_total: visible.length - completed, completed_total: completed, stage_counts };
}
