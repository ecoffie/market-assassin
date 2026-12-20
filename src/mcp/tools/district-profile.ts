/**
 * Ask Mindy tool: get_district_contracting_profile — federal CONTRACT money in one congressional
 * district, by fiscal year, with participation by small, 8(a), minority-owned and Black
 * American-owned firms, top agencies / recipients / industries, and the data's own coverage.
 *
 * Ask Mindy only for now (public-catalog-config.ts `hide`): publishing it to external MCP hosts or
 * pricing it there needs a separate owner review. Reads the warehouse rollups
 * (src/lib/district-profile/profile.ts); until they are built it answers `unavailable`, never 0.
 */

import { parseCongressionalDistrict, type DistrictBasis } from '@/lib/usaspending/congressional-district';
import { getDistrictContractingProfile, latestCompleteFiscalYear, resolveYears, type DistrictProfile } from '@/lib/district-profile/profile';

export interface DistrictProfileArgs {
  congressional_district?: unknown;
  state?: unknown;
  district_basis?: unknown;
  from_fy?: unknown;
  to_fy?: unknown;
  top_n?: unknown;
}

export type DistrictProfileResult =
  | (DistrictProfile & { _meta: Record<string, unknown>; _ai_hint: string })
  | { _meta: Record<string, unknown>; _ai_hint: string; error: string };

const str = (v: unknown): string | undefined => (typeof v === 'string' && v.trim() ? v.trim() : typeof v === 'number' ? String(v) : undefined);
const int = (v: unknown): number | undefined => {
  const n = typeof v === 'number' ? v : typeof v === 'string' && v.trim() ? Number(v) : NaN;
  return Number.isFinite(n) ? Math.trunc(n) : undefined;
};

export async function getDistrictProfileTool(
  args: DistrictProfileArgs,
  now: Date = new Date(),
  fetchProfile: typeof getDistrictContractingProfile = getDistrictContractingProfile,
): Promise<DistrictProfileResult> {
  const ignored: Array<{ arg: string; value: unknown; reason: string }> = [];
  const parsed = parseCongressionalDistrict(str(args.congressional_district), str(args.state));
  if (!parsed.ok) {
    return {
      error: `congressional_district: ${parsed.reason}`,
      _meta: { result_state: 'not_reported', grounded: false, validation_error: parsed.reason },
      _ai_hint: 'No profile: the district could not be read. Ask for it as state plus number, e.g. "MS-02", or "AK-AL" for an at-large seat.',
    };
  }

  let basis: DistrictBasis = 'current';
  const rawBasis = str(args.district_basis);
  if (rawBasis === 'current' || rawBasis === 'original') basis = rawBasis;
  else if (rawBasis !== undefined) ignored.push({ arg: 'district_basis', value: rawBasis, reason: 'must be "current" or "original"; used "current"' });

  const fromFy = int(args.from_fy);
  const toFy = int(args.to_fy);
  const unreadable = (args.from_fy !== undefined && fromFy === undefined) || (args.to_fy !== undefined && toFy === undefined);
  let years: { fromFy?: number; toFy?: number } = { fromFy, toFy };
  if (unreadable || ((fromFy !== undefined || toFy !== undefined) && !resolveYears(fromFy, toFy, latestCompleteFiscalYear(now)))) {
    ignored.push({ arg: 'from_fy/to_fy', value: { from_fy: args.from_fy, to_fy: args.to_fy }, reason: 'need 2015 or later, from <= to, at most 11 years; used FY2021-FY2025' });
    years = {};
  }
  const topN = int(args.top_n);

  const profile = await fetchProfile({ district: parsed.value, basis, ...years, topN }, now);
  const grounded = profile.status === 'grounded';
  const pop = profile.place_of_performance;
  const label = profile.district.label;
  const span = `FY${profile.fiscal_years.from}-FY${profile.fiscal_years.to}`;
  return {
    ...profile,
    _meta: {
      result_state: grounded ? 'grounded' : 'unavailable',
      grounded,
      degraded: !grounded,
      source: 'Mindy warehouse rollups of USAspending contract actions (district_annual, district_top)',
      built_at: profile.built_at,
      ignored_args: ignored,
    },
    _ai_hint: grounded && pop
      ? `${label} (${basis} boundaries), ${span}: $${Math.round(pop.total_obligations).toLocaleString('en-US')} in contracts performed in the district. `
        + 'Report place of performance and recipient location as two separate views; never add them. '
        + 'Give each participation share with its coverage (the share of the money where that fact is known). '
        + 'State any data_quality warning that applies before drawing a conclusion. Contracts only: no grants.'
      : `No district numbers are available yet: ${profile.reason ?? 'the rollups are not built'}. Say so; do not report $0.`,
  };
}
