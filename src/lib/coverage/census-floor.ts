/**
 * Child-identity floor check from a stored bureau census (Phase 2, docs/PLAN-data-coverage-loop.md).
 *
 * The same verdicts `npm run verify:forecast-agency` prints (≥ audited floor · < parent · large growth → re-audit),
 * computed from a dated data_coverage_census snapshot instead of a live query in Eric's session. Pure.
 *
 * Only bureau-anchored children are checkable here. An office_code child (NAVFAC/NAVAIR/NAVSEA) anchors on
 * contracting_office, which the bureau census does not count: it is reported as `not_checkable`, never as 0.
 */
import { FORECAST_CHILD_IDENTITIES, type ForecastChildIdentity } from '@/lib/forecasts/agency-identity';
import type { CensusRow } from './bureau-census';

export type FloorVerdict = 'ok' | 'below_audit' | 'not_subset' | 'reaudit' | 'not_checkable';
export interface FloorResult { key: string; parent: string; audited: number; measured: number | null; parentRows: number | null; verdict: FloorVerdict }

function matches(c: ForecastChildIdentity, bureau: string): boolean {
  const a = c.anchor;
  if (a.kind === 'bureau_exact') return a.values.includes(bureau);
  if (a.kind === 'bureau_component') return a.components.some((comp) => bureau === comp || bureau.startsWith(`${comp}/`));
  return false;
}

export function checkChildFloors(census: readonly CensusRow[], children: readonly ForecastChildIdentity[] = FORECAST_CHILD_IDENTITIES): FloorResult[] {
  return children.map((c) => {
    const parentRows = census.filter((r) => r.source_agency === c.parentSourceAgency).reduce((s, r) => s + r.rows, 0);
    if (c.anchor.kind === 'office_code') {
      return { key: c.key, parent: c.parentSourceAgency, audited: c.auditedRows, measured: null, parentRows, verdict: 'not_checkable' as const };
    }
    const measured = census.filter((r) => r.source_agency === c.parentSourceAgency && matches(c, r.bureau)).reduce((s, r) => s + r.rows, 0);
    const drift = measured - c.auditedRows;
    const verdict: FloorVerdict =
      measured < c.auditedRows ? 'below_audit'
      : measured >= parentRows ? 'not_subset'
      : c.auditedRows > 0 && drift > Math.max(25, c.auditedRows * 0.5) ? 'reaudit'
      : 'ok';
    return { key: c.key, parent: c.parentSourceAgency, audited: c.auditedRows, measured, parentRows, verdict };
  });
}
