/**
 * Office-anchored open-opportunity search — the moat query, factored out of the
 * target-market-research route so it can be shared (in-app + MCP).
 *
 * The insight (Eric, Jun 2026): a DoD sub-agency (DARPA, MDA, a USACE district)
 * shares ONE department label, so filtering sam_opportunities by department returns
 * the WHOLE-DoD firehose. The real buying office is the 6-char DoDAAC that PREFIXES
 * the solicitation_number (W912PL-24-R-0001 → W912PL = LA District). So we anchor by
 * DoDAAC prefix when we can resolve one, and only fall back to a department match for
 * civilian agencies that have no DoDAAC path.
 *
 * Pure data access (Supabase read only, no LLM). `_meta.anchor` tells the caller
 * whether the result is office-precise ('dodaac') or a broad department preview
 * ('department') so nothing is silently over-counted.
 */
import { createClient } from '@supabase/supabase-js';
import { dodaacCodesForAgency } from '@/lib/gov-contacts/dodaac-directory';
import { normalizeAgencyKey, isValidDodaac } from '@/lib/gov-contacts/agency-key';
import { isValidOfficeCode } from '@/lib/gov-contacts/dodaac-prefix';
import agencyAliases from '@/data/agency-aliases.json';

/** Expand an abbreviation/alias to its full agency name (e.g. "VA" → "Department of
 *  Veterans Affairs"), so both DoDAAC resolution and the department fallback get a
 *  real name to work with. Returns the input unchanged when no alias matches. */
function expandAlias(s: string): string {
  const aliases = (agencyAliases as { aliases?: Record<string, string> }).aliases || {};
  const up = s.trim().toUpperCase();
  return aliases[up] || aliases[s.trim()] || s.trim();
}

export interface OfficeOppsInput {
  /** Agency / command / sub-agency name, e.g. "USACE", "Naval Sea Systems Command". */
  agency?: string;
  /** A known 6-char office code: a DoDAAC ("W912PL") or a civilian office code ("36C262"); takes precedence over agency resolution. */
  dodaac?: string;
  /** NAICS filter: <=4 digits = prefix, 6 = exact. */
  naics?: string;
  /** 2-letter place-of-performance state. */
  state?: string;
  /** Max rows (default 25, cap 100). */
  limit?: number;
}

export interface OfficeOpp {
  notice_id: string | null;
  solicitation_number: string | null;
  title: string | null;
  department: string | null;
  sub_tier: string | null;
  office: string | null;
  naics_code: string | null;
  psc_code: string | null;
  notice_type: string | null;
  set_aside_code: string | null;
  set_aside_description: string | null;
  posted_date: string | null;
  response_deadline: string | null;
  pop_state: string | null;
  has_sow_doc: boolean | null;
  ui_link: string | null;
}

export interface OfficeOppsResult {
  opportunities: OfficeOpp[];
  dodaacs: string[];
  /** The caller's office code when it could not be used (not 6 alphanumeric characters with at least one letter and one digit); the search then ran without it. */
  ignored_dodaac?: string;
  anchor: 'dodaac' | 'department' | 'none';
  total: number;
  degraded: boolean;
  trace: string[];
}

/**
 * An office code that prefixes solicitation numbers. DoD DoDAACs start with a letter (W912PL); civilian office codes
 * often start with a digit (VA 36C262 → 36C26227Q0174, USDA Forest Service 1240BG → 1240BG27Q0004, NIH 75N980,
 * GSA 47PB52). Unseen 2026-12-21 (AP-U5, AP-U6): 1240BE, 12363N and 36C262 were rejected as invalid DoDAACs, the
 * search fell back or returned nothing, and nothing in the result said the code was dropped.
 */
export function isOfficeCode(code: string | null | undefined): boolean {
  return isValidOfficeCode(code);
}

const LIGHT_COLS =
  'notice_id,solicitation_number,title,department,sub_tier,office,naics_code,psc_code,' +
  'notice_type,set_aside_code,set_aside_description,posted_date,response_deadline,pop_state,has_sow_doc,ui_link';

export async function searchOppsByOffice(input: OfficeOppsInput): Promise<OfficeOppsResult> {
  const trace: string[] = [];
  const limit = Math.min(Math.max(input.limit ?? 25, 1), 100);
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!url || !key) {
    return { opportunities: [], dodaacs: [], anchor: 'none', total: 0, degraded: true, trace: ['supabase env missing'] };
  }
  const supabase = createClient(url, key);

  const agencyRaw = (input.agency || '').trim();
  const agencyExpanded = agencyRaw ? expandAlias(agencyRaw) : '';

  // 1. Resolve DoDAAC prefixes — explicit dodaac wins, else resolve from the agency
  //    name. Try the alias-expanded name first (VA → Department of Veterans Affairs,
  //    ARMY CORPS → U.S. Army Corps of Engineers…) then the raw input.
  let dodaacs: string[] = [];
  let ignored: string | undefined;
  const explicit = (input.dodaac || '').toUpperCase().trim();
  if (explicit && isOfficeCode(explicit)) {
    dodaacs = [explicit];
    trace.push(`explicit office code ${explicit}`);
  } else if (explicit) {
    // An unusable code no longer blocks the agency name: it is reported and the name is resolved as usual.
    ignored = String(input.dodaac).trim();
    trace.push(`ignored invalid office code "${ignored}"`);
  }
  if (!dodaacs.length && agencyRaw) {
    for (const candidate of [agencyExpanded, agencyRaw]) {
      try {
        const codes = (await dodaacCodesForAgency(candidate)).filter(isValidDodaac);
        if (codes.length > 0) {
          dodaacs = codes;
          trace.push(`resolved ${codes.length} dodaac(s) for "${candidate}"`);
          break;
        }
      } catch (e) {
        trace.push(`dodaac resolve failed for "${candidate}": ${e instanceof Error ? e.message : String(e)}`);
      }
    }
  }

  const nowIso = new Date().toISOString();
  const anchor: 'dodaac' | 'department' | 'none' = dodaacs.length > 0 ? 'dodaac' : agencyRaw ? 'department' : 'none';

  const ign = ignored !== undefined ? { ignored_dodaac: ignored } : {};
  if (anchor === 'none') {
    return { opportunities: [], dodaacs: [], ...ign, anchor: 'none', total: 0, degraded: false, trace: [...trace, 'no agency or dodaac supplied'] };
  }

  let query = supabase
    .from('sam_opportunities')
    .select(LIGHT_COLS, { count: 'exact' })
    .eq('active', true)
    .gt('response_deadline', nowIso);

  if (anchor === 'dodaac') {
    // Solicitation numbers begin with the DoDAAC (verified live: W912PL% → LA District).
    query = query.or(dodaacs.map((d) => `solicitation_number.ilike.${d}%`).join(','));
  } else {
    // Civilian / unresolved — honest broad department preview (NOT office-precise).
    // The DB stores department inverted ("VETERANS AFFAIRS, DEPARTMENT OF"), so match
    // on the normalized CORE tokens ("VETERANS AFFAIRS") rather than the raw phrase.
    const core = normalizeAgencyKey(agencyExpanded) || agencyExpanded.toUpperCase();
    trace.push(`department preview on core "${core}"`);
    query = query.ilike('department', `%${core}%`);
  }

  // Optional NAICS filter (prefix for <=4 digits, exact for 6).
  if (input.naics?.trim()) {
    const n = input.naics.trim();
    // Same rule as everywhere else: < 6 widens by prefix, a full 6-digit code is exact.
    // This site carried the old `<= 4`, so a 5-digit code matched nothing.
    query = n.length < 6 ? query.like('naics_code', `${n}%`) : query.eq('naics_code', n);
  }
  if (input.state?.trim()) {
    query = query.eq('pop_state', input.state.trim().toUpperCase());
  }

  query = query.order('posted_date', { ascending: false }).limit(limit);

  const { data, error, count } = await query;
  if (error) {
    return { opportunities: [], dodaacs, ...ign, anchor, total: 0, degraded: true, trace: [...trace, `query error: ${error.message}`] };
  }

  const opportunities = (data || []) as unknown as OfficeOpp[];
  return {
    opportunities,
    dodaacs,
    ...ign,
    anchor,
    total: count ?? opportunities.length,
    degraded: false,
    trace,
  };
}
