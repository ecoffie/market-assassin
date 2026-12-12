/**
 * Scoring shared by replay-followon-matcher.mts and score-frozen-holdout.mts. Side-effect free: importing this file
 * never reads argv, loads a label file, throws or exits (Reviewer A on #3340).
 */
export interface CaseResult {
  piid: string; label: 'KEPT' | 'LOST'; outcome: 'kept' | 'lost' | 'unknown' | 'incomplete' | 'failed'; found: string | null;
  exact_piid: boolean; winner_ok: boolean; sim: number | null; reasons: string[];
}

export function scoreRows(rows: CaseResult[]) {
  const n = (f: (r: CaseResult) => boolean) => rows.filter(f).length;
  return {
    cases: rows.length,
    kept_right: n((r) => r.label === 'KEPT' && r.outcome === 'kept'),
    false_kept: n((r) => r.label === 'LOST' && r.outcome === 'kept'),
    lost_right: n((r) => r.label === 'LOST' && r.outcome === 'lost'),
    false_lost: n((r) => r.label === 'KEPT' && r.outcome === 'lost'),
    unknown: n((r) => r.outcome === 'unknown'),
    incomplete: n((r) => r.outcome === 'incomplete'),
    failed: n((r) => r.outcome === 'failed'),
    exact_piid: n((r) => r.exact_piid),
  };
}

/**
 * Cases the run could not score (the candidate search failed or ran out of budget). A matcher abstention (`unknown`)
 * is a result the matcher produced, shown in its own column, so it does not count toward the >50% tripwire: that
 * tripwire exists to catch a broken run (a dead fetch), and a dead fetch surfaces as `failed`/`incomplete`.
 */
export const undecidedCount = (rows: CaseResult[]) => rows.filter((r) => r.outcome === 'incomplete' || r.outcome === 'failed').length;
