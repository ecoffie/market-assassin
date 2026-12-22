/**
 * MCP tool: search_agency_opps_by_office — open SAM.gov solicitations anchored to a
 * specific BUYING OFFICE, not the whole department. The moat: a DoD sub-agency shares
 * one department label, so a plain department filter returns the whole-DoD firehose;
 * this anchors on the 6-char DoDAAC that prefixes the solicitation number (W912PL =
 * USACE LA District) so you get THAT office's real open buys.
 *
 * Wraps the shared src/lib/opportunities/by-office.ts (Supabase read, no LLM).
 * `_meta.anchor` is honest: 'dodaac' = office-precise; 'department' = a broad civilian
 * preview (no DoDAAC path) — the agent should say which it got. tier: metered,
 * credits: 5. `_meta` always ships; `_ai_hint` OFF by default.
 */
import { searchOppsByOffice, type OfficeOpp } from '@/lib/opportunities/by-office';
import { mcpFlags } from '@/lib/mcp/flags';

export interface AgencyOppsByOfficeInput {
  agency?: string;
  dodaac?: string;
  naics?: string;
  state?: string;
  limit?: number;
}

export interface AgencyOppsByOfficeResult {
  opportunities: OfficeOpp[];
  dodaacs: string[];
  _ai_hint?: { summary: string; how_to_use: string; key_caveats: string[] };
  _meta: {
    grounded: boolean;
    degraded: boolean;
    anchor: 'dodaac' | 'department' | 'none';
    dodaac_count: number;
    count: number;
    total: number;
    /** The office code the caller passed when it was not usable; the search ran without it. Absent = none ignored. */
    ignored_dodaac?: { value: string; note: string };
    /** Same fact in the shared result-contract shape, so a dropped code is never read as a verified zero. */
    ignored_args?: Array<{ arg: string; value: string; reason: 'invalid_value'; detail: string }>;
    /** Set when nothing was searched because the input was unusable; such a call is not billed. */
    validation_error?: 'invalid_dodaac' | 'agency_or_dodaac_required';
    /** Set with validation_error: nothing was searched, so this is never a verified zero. */
    result_state?: 'filter_not_applied';
  };
}

const IGNORED_DETAIL = 'not applied: an office code is 6 alphanumeric characters (at least one letter and one digit)';
const IGNORED_NOTE = (v: string) =>
  `"${v}" is not a valid office code (6 alphanumeric characters, at least one letter and one digit), so it was not applied: these results are not limited to that office, and an empty result does not mean that office has nothing open.`;

export async function searchAgencyOppsByOffice(input: AgencyOppsByOfficeInput): Promise<AgencyOppsByOfficeResult> {
  const res = await searchOppsByOffice({
    agency: input.agency,
    dodaac: input.dodaac,
    naics: input.naics,
    state: input.state,
    limit: input.limit,
  });

  const grounded = res.opportunities.length > 0;

  const result: AgencyOppsByOfficeResult = {
    opportunities: res.opportunities,
    dodaacs: res.dodaacs,
    _meta: {
      grounded,
      degraded: res.degraded,
      anchor: res.anchor,
      dodaac_count: res.dodaacs.length,
      count: res.opportunities.length,
      total: res.total,
      ...(res.ignored_dodaac !== undefined
        ? {
            ignored_dodaac: { value: res.ignored_dodaac, note: IGNORED_NOTE(res.ignored_dodaac) },
            ignored_args: [{ arg: 'dodaac', value: res.ignored_dodaac, reason: 'invalid_value' as const, detail: IGNORED_DETAIL }],
          }
        : {}),
      ...(res.anchor === 'none' && !res.degraded
        ? {
            validation_error: res.ignored_dodaac !== undefined ? ('invalid_dodaac' as const) : ('agency_or_dodaac_required' as const),
            result_state: 'filter_not_applied' as const,
          }
        : {}),
    },
  };

  if (mcpFlags.aiHint) {
    result._ai_hint = {
      summary: res.degraded
        ? 'The opportunities source errored (Supabase unreachable) — treat as temporarily unavailable, not as "no open buys".'
        : res.anchor === 'none'
        ? res.ignored_dodaac !== undefined
          ? `"${res.ignored_dodaac}" is not a valid office code (6 alphanumeric characters, at least one letter and one digit) and no agency was given — nothing was searched. Pass an agency/command name or a valid office code.`
          : 'Provide an agency/command name or a 6-character office code (a DoDAAC or a civilian office code) — nothing to anchor the search to.'
        : !grounded
        ? res.anchor === 'dodaac'
          ? `No OPEN solicitations right now at ${res.dodaacs.join(', ')}. That is a real "quiet today," not an error — check recompetes/forecasts for what is coming.`
          : `No open solicitations matched department "${input.agency}". Try the exact command name, or an office code if you have one.`
        : res.anchor === 'dodaac'
        ? `${res.total} open solicitation(s) at this office (office code ${res.dodaacs.join(', ')}) — office-precise, not the whole department.`
        : `${res.total} open solicitation(s) matched department "${input.agency}" — this is a BROAD department preview (no office code used for this agency), not a single office.`,
      how_to_use:
        'anchor="dodaac" means these are THIS buying office\'s own open buys — pair with lookup_federal_osbp + search_federal_contacts to get the people. anchor="department" is a wide net; narrow it with a NAICS or an office code. If _meta.ignored_dodaac is present the code was NOT applied: say so, and do not read an empty result as "nothing open at that office".',
      key_caveats: [
        'An office code anchors any agency whose solicitation numbers start with it: DoD DoDAACs (W912PL) and civilian office codes (36C262, 1240BG, 75N980). A civilian agency NAME with no code falls back to a department-wide preview (anchor="department") — say which you got.',
        'Open = active with a future response_deadline. An empty office-precise result is a genuine "nothing open now," not a miss.',
      ],
    };
  }
  return result;
}
