/**
 * Forecast coverage of one USAspending SUB-AGENCY, classified WITH its parent department.
 *
 * Sub-agency names repeat across departments: "Departmental Offices" is Interior ($2.19B FY2025) and Treasury ($0.66B);
 * "Office of the Secretary" and "Office of the Chief Financial Officer" exist in many departments. Classifying by the
 * bare name (the dollar census did until 2026-12-13) cannot tell them apart, and a child identity registered for one
 * department would be credited to another. USAspending returns the parent with every sub-agency row, so use it:
 *
 *   - covered              the name resolves to a child (or own identity) of THIS parent, with forecast rows;
 *   - dispositioned        the name resolves to a recorded "no forecast publisher" identity (reported, never covered);
 *   - parent_publishes     the name does not resolve, but its parent department publishes forecasts we hold. This claims
 *                          NO rows: the sub-agency's forecasts may be among the parent's (identity work, measured) or
 *                          absent (DoD's held rows are Navy and USACE, not DHA's). Never counted as covered;
 *   - unresolved           neither the name nor the parent resolves to held rows: source work.
 * A child identity registered under a DIFFERENT parent never counts (a same-name collision, not coverage).
 */
import { resolveForecastAgencies } from '@/lib/forecasts/agency-identity';

export type SubagencyCoverageClass = 'covered' | 'dispositioned' | 'parent_publishes' | 'unresolved';

export interface SubagencyCoverage {
  cls: SubagencyCoverageClass;
  /** The identity or child key that decided it, when one did. */
  key?: string;
  /** A same-name child of another department was ignored. */
  collision?: string;
}

export function classifySubagency(parentName: string, subName: string): SubagencyCoverage {
  const parent = resolveForecastAgencies(parentName);
  const parentKeys = new Set(parent.identities.map((i) => i.key));
  const parentHeld = parent.codes.length > 0;
  const sub = resolveForecastAgencies(subName);

  const ownChild = sub.children.find((c) => parentKeys.has(c.parent));
  if (ownChild) return { cls: 'covered', key: ownChild.key };
  const otherChild = sub.children.find((c) => !parentKeys.has(c.parent));

  // A top-level identity (Army, NOAA, DLA, a disposition…) has a distinctive name; it decides on its own.
  const id = sub.identities[0];
  if (id && !otherChild) {
    if (id.codes.length) return { cls: 'covered', key: id.key };
    if (id.coverage === 'none') return { cls: 'dispositioned', key: id.key };
  }
  const collision = otherChild ? { collision: `${otherChild.key} (child of ${otherChild.parent})` } : {};
  return parentHeld ? { cls: 'parent_publishes', ...collision } : { cls: 'unresolved', ...collision };
}
