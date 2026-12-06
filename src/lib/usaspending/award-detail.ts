/**
 * USASpending award-detail fetch (#50) — the shared foundation for both Sport/
 * Market Research drill-down (#51) and Proposal Assist grounding (#52). Eric: the
 * Contract Summary page is the single source of truth for a specific award — it
 * ties amounts, the parent vehicle, dates, and the recipient together.
 *
 * GET /api/v2/awards/{generated_internal_id}/ → the full Contract Summary. The
 * generated_internal_id is already in our spending_by_award results.
 */

export interface AwardDetail {
  awardId: string;                 // PIID / display id
  generatedId: string;
  description: string;
  recipientName: string;
  recipientCity: string;
  recipientState: string;
  recipientCongressionalDistrict: string;
  recipientUei: string;
  // $ trajectory — obligated (spent) → ceiling (the real prize size)
  /** null = NOT REPORTED by USASpending (total_obligation absent), never $0 (CLAUDE.md rule 5; audit 2026-11-29). */
  obligated: number | null;
  currentValue: number | null;
  ceiling: number;                 // award API `base_and_all_options` — the potential max (0 = not reported)
  /**
   * Which award-API field established `ceiling`. 'not_reported' means USASpending gave no
   * ceiling and `ceiling` is 0 — callers must render "n/a", never "$0".
   * 'obligated_fallback' is only ever used for a CONTRACT (never an IDV: an IDV obligates
   * nothing itself, so its total_obligation is 0 and is not a ceiling).
   */
  ceilingSource?: AwardCeilingSource;
  // The parent vehicle (IDV) this task/order flows under — the gate to compete
  parentIdvId: string | null;
  parentIdvPiid: string | null;
  // Period of performance — the recompete timing window
  popStart: string | null;
  popEnd: string | null;
  popPotentialEnd: string | null;
  // Codes (with readable hierarchy)
  naicsCode: string;
  naicsDescription: string;
  pscCode: string;
  pscDescription: string;
  awardingAgency: string;
  awardingSubAgency: string;
  awardingOffice: string;
  fundingAccount: string | null;
  usaSpendingUrl: string;
  /** Latest transaction's "MULTIPLE AWARD" / "SINGLE AWARD" (IDVs). Null when not reported. */
  multipleOrSingleAward?: string | null;
  /** Latest transaction's set-aside description, as reported. Null when not reported. */
  setAsideDescription?: string | null;
  /**
   * How this award was competed, classified from THIS record's latest_transaction_contract_data (competition-facts.ts):
   * extent competed, set-aside, offers received (null = not reported, never 1 or 0), other-than-full-and-open reason.
   */
  competition?: CompetitionFacts;
  /** Place of performance as reported (city, state code, country). Null when not reported. */
  popCity?: string | null;
  popState?: string | null;
  popCountry?: string | null;
  /** True when the recipient is a reporting placeholder (e.g. MISCELLANEOUS FOREIGN AWARDEES), not a company. */
  recipientMasked?: boolean;
  /**
   * Mindy's checks of this record against itself (record-checks.ts): codes vs the work described, place of
   * performance vs the site named, placeholder recipients and offer counts. Recorded values are never changed;
   * `issues` shows recorded vs likely. `passed_through` lists the fields shown exactly as reported, unverified.
   */
  recordChecks?: RecordChecks;
}

import { CONTRACT_CODES, IDV_CODES } from '@/lib/usaspending/award-type-codes';
import { classifyCompetition, type CompetitionFacts } from '@/lib/opportunities/competition-facts';
import { checkAwardRecord, isMaskedRecipient, type RecordChecks } from '@/lib/usaspending/record-checks';

export type AwardCeilingSource =
  | 'base_and_all_options'
  | 'base_exercised_options'
  | 'obligated_fallback'
  | 'not_reported';

function positiveAmount(value: unknown): number | null {
  if (value === null || value === undefined || value === '') return null;
  const n = Number(value);
  return Number.isFinite(n) && n > 0 ? n : null;
}

/**
 * Ceiling from a USASpending `/api/v2/awards/<id>/` payload.
 *
 * The award API's keys are `base_and_all_options` / `base_exercised_options`. This function
 * previously read `base_and_all_options_value` / `base_exercised_options_val` — names that
 * exist in the bulk-download CSV, NOT in this endpoint — so it always fell through to
 * `total_obligation`. Measured 2026-09-22: every IDV reported ceiling 0 (FA850124D0005 is a
 * $95,000,000 vehicle; FA857123D0004 is $63,446,220.63), and on every contract "ceiling"
 * silently equalled obligated. The legacy names are still read second as a guard in case the
 * payload shape changes back; neither is ever invented.
 *
 * Guard: an IDV obligates nothing itself (its orders do), so for an IDV `total_obligation` is 0
 * and is never a ceiling — an IDV with no reported ceiling is 'not_reported', not "$0".
 */
export function resolveAwardCeiling(d: {
  category?: unknown;
  generated_unique_award_id?: unknown;
  base_and_all_options?: unknown;
  base_exercised_options?: unknown;
  base_and_all_options_value?: unknown;
  base_exercised_options_val?: unknown;
  total_obligation?: unknown;
}): { ceiling: number; ceilingSource: AwardCeilingSource } {
  const allOptions = positiveAmount(d.base_and_all_options) ?? positiveAmount(d.base_and_all_options_value);
  if (allOptions !== null) return { ceiling: allOptions, ceilingSource: 'base_and_all_options' };
  const exercised = positiveAmount(d.base_exercised_options) ?? positiveAmount(d.base_exercised_options_val);
  if (exercised !== null) return { ceiling: exercised, ceilingSource: 'base_exercised_options' };
  const isIdv = String(d.category ?? '').toLowerCase() === 'idv'
    || /^CONT_IDV_/i.test(String(d.generated_unique_award_id ?? ''));
  if (!isIdv) {
    const obligated = positiveAmount(d.total_obligation);
    if (obligated !== null) return { ceiling: obligated, ceilingSource: 'obligated_fallback' };
  }
  return { ceiling: 0, ceilingSource: 'not_reported' };
}

const BASE = 'https://api.usaspending.gov/api/v2/awards';
const SEARCH = 'https://api.usaspending.gov/api/v2/search/spending_by_award/';

/**
 * Resolve a raw PIID (e.g. "140F0822D0024") → the generated_internal_id the award
 * API needs. Used by surfaces that only carry the display PIID (Expiring
 * Contracts). USASpending forbids mixing contract + IDV type groups in one query,
 * so we try each group. Returns null if not found (caller degrades gracefully).
 */
/**
 * A lookup's answer: FOUND, a CONFIRMED miss (every upstream query answered and none matched), or UNAVAILABLE
 * (an upstream query errored, timed out or was refused, so a miss would be a guess). Issue #2432: the null-returning
 * readers folded an upstream failure into "no such award", and get_award_detail told a customer a real VA award
 * did not exist (found 82 s later with the same args). Unknown is never zero.
 */
export type AwardLookup<T> = { state: 'found'; value: T } | { state: 'not_found' } | { state: 'unavailable'; reason: string };

/** USASpending drops connections from cloud/serverless IPs that send no User-Agent (see fetchAwardDetail). */
function usaspendingHeaders(): Record<string, string> {
  return {
    'Content-Type': 'application/json',
    'User-Agent': `Mindy-GovConGiants (${process.env.MCP_CONTACT_EMAIL || 'hello@govcongiants.com'})`,
  };
}

/** PIID → generated_internal_id, distinguishing a confirmed miss from an upstream failure. */
/** A reported dollar amount: a finite number (0 included), else null (absent / not a number). */
export function reportedAmount(v: unknown): number | null {
  if (v === null || v === undefined || v === '') return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
}

export async function resolvePiidToIdChecked(piid: string, fetcher: typeof fetch = fetch): Promise<AwardLookup<string>> {
  const clean = (piid || '').trim();
  if (!clean) return { state: 'not_found' };
  // Already a generated id? pass through.
  if (/^CONT_(AWD|IDV)_/i.test(clean)) return { state: 'found', value: clean };
  const groups = [[...CONTRACT_CODES], [...IDV_CODES]];
  let failure: string | null = null;
  for (const award_type_codes of groups) {
    try {
      const res = await fetcher(SEARCH, {
        method: 'POST',
        headers: usaspendingHeaders(),
        body: JSON.stringify({ filters: { award_type_codes, keywords: [clean] }, fields: ['Award ID', 'generated_internal_id'], limit: 10 }),
      });
      if (!res.ok) { failure = `search HTTP ${res.status}`; continue; }
      const j = await res.json();
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const hit = (j.results || []).find((r: any) => (r['Award ID'] || '').toUpperCase() === clean.toUpperCase());
      if (hit?.generated_internal_id) return { state: 'found', value: hit.generated_internal_id };
    } catch (err) {
      failure = `search error: ${(err as Error)?.message || String(err)}`;
    }
  }
  // A group that failed could have held the award: that is unknown, not absent.
  return failure ? { state: 'unavailable', reason: failure } : { state: 'not_found' };
}

/** Back-compat reader: null for a miss OR a failure. Use resolvePiidToIdChecked where the difference matters. */
export async function resolvePiidToId(piid: string): Promise<string | null> {
  const r = await resolvePiidToIdChecked(piid);
  return r.state === 'found' ? r.value : null;
}

/** Fetch + normalize the full award detail for a USASpending generated_internal_id. */
export async function fetchAwardDetail(generatedId: string): Promise<AwardDetail | null> {
  const r = await fetchAwardDetailChecked(generatedId);
  return r.state === 'found' ? r.value : null;
}

/** Fetch + normalize, distinguishing a confirmed miss (HTTP 404) from an upstream failure. */
export async function fetchAwardDetailChecked(generatedId: string, fetcher: typeof fetch = fetch): Promise<AwardLookup<AwardDetail>> {
  if (!generatedId) return { state: 'not_found' };
  try {
    const res = await fetcher(`${BASE}/${encodeURIComponent(generatedId)}/`, {
      // A descriptive User-Agent is required-in-practice: USASpending drops connections
      // from cloud/serverless IPs (Vercel) that send no UA, so the enrich cron got 0/5
      // while a local call (which sent a UA) got 200. Same contact-UA convention as the
      // EDGAR client. Harmless for the app surfaces that also call this.
      headers: usaspendingHeaders(),
    });
    if (res.status === 404) return { state: 'not_found' };
    if (!res.ok) return { state: 'unavailable', reason: `detail HTTP ${res.status}` };
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const d: any = await res.json();
    const loc = d.recipient?.location || {};
    const pop = d.period_of_performance || {};
    const obligated = reportedAmount(d.total_obligation);
    const { ceiling, ceilingSource } = resolveAwardCeiling(d);
    const ppop = d.place_of_performance || {};
    const value: AwardDetail = {
      awardId: d.piid || d.fain || d.uri || generatedId,
      generatedId,
      description: d.description || '',
      recipientName: d.recipient?.recipient_name || '',
      recipientCity: loc.city_name || '',
      recipientState: loc.state_code || '',
      recipientCongressionalDistrict: loc.congressional_code || '',
      recipientUei: d.recipient?.recipient_uei || '',
      obligated,
      currentValue: obligated,
      ceiling,
      ceilingSource,
      parentIdvId: d.parent_award?.generated_unique_award_id || null,
      parentIdvPiid: d.parent_award?.piid || null,
      popStart: pop.start_date || null,
      popEnd: pop.end_date || null,
      popPotentialEnd: (pop.potential_end_date || pop.end_date || '').slice(0, 10) || null,
      naicsCode: d.naics_hierarchy?.base_code?.code || d.naics || '',
      naicsDescription: d.naics_hierarchy?.base_code?.description || d.naics_description || '',
      pscCode: d.psc_hierarchy?.base_code?.code || d.product_or_service_code || '',
      pscDescription: d.psc_hierarchy?.base_code?.description || '',
      awardingAgency: d.awarding_agency?.toptier_agency?.name || '',
      awardingSubAgency: d.awarding_agency?.subtier_agency?.name || '',
      awardingOffice: d.awarding_agency?.office_agency_name || '',
      fundingAccount: d.funding_account?.federal_account_name
        || (Array.isArray(d.federal_accounts) ? d.federal_accounts[0]?.federal_account_name : null)
        || null,
      usaSpendingUrl: `https://www.usaspending.gov/award/${encodeURIComponent(generatedId)}`,
      multipleOrSingleAward: d.latest_transaction_contract_data?.multiple_or_single_award_description || null,
      setAsideDescription: d.latest_transaction_contract_data?.type_set_aside_description || null,
      competition: classifyCompetition(d.latest_transaction_contract_data ? {
        extent_competed: d.latest_transaction_contract_data.extent_competed ?? null,
        extent_competed_description: d.latest_transaction_contract_data.extent_competed_description ?? null,
        type_set_aside_description: d.latest_transaction_contract_data.type_set_aside_description ?? null,
        other_than_full_and_open_description: d.latest_transaction_contract_data.other_than_full_and_open_description ?? null,
        number_of_offers_received: d.latest_transaction_contract_data.number_of_offers_received ?? null,
        business_categories: Array.isArray(d.recipient?.business_categories) ? d.recipient.business_categories : null,
      } : null),
      popCity: ppop.city_name || null,
      popState: ppop.state_code || null,
      popCountry: ppop.country_name || null,
    };
    value.recipientMasked = isMaskedRecipient(value.recipientName);
    value.recordChecks = checkAwardRecord({
      description: value.description, naicsCode: value.naicsCode, naicsDescription: value.naicsDescription,
      pscCode: value.pscCode, pscDescription: value.pscDescription, recipientName: value.recipientName,
      recipientCity: value.recipientCity, recipientState: value.recipientState, popCity: value.popCity, popState: value.popState,
      awardingOffice: value.awardingOffice,
      offersReceived: reportedAmount(d.latest_transaction_contract_data?.number_of_offers_received),
    });
    return { state: 'found', value };
  } catch (err) {
    return { state: 'unavailable', reason: `detail error: ${(err as Error)?.message || String(err)}` };
  }
}
