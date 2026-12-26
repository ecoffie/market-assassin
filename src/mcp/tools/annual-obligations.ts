/**
 * MCP tool: get_recipient_annual_obligations — a company's federal obligations
 * PER FISCAL YEAR (the flow), rolled up to the parent. For revenue-share,
 * segment-reporting and concentration work.
 *
 * The one question search_past_contracts CANNOT answer: that tool returns each
 * award's LIFETIME amount, unchanged by its date filter, so summing it gives a
 * figure with no accounting meaning. See src/lib/usaspending/annual-obligations.ts
 * for the measured proof and for why a name-search sum is also wrong.
 * credits: 10. Dollars come from the award warehouse first (summed per UEI over the parent's family); the live
 * USASpending path is a labelled fallback that also sums per UEI — never the parent-level recipient id, which drops
 * transactions recorded before a parent link existed (Cole Engineering FY2024: −$18.19M, 17%).
 * `_meta` always ships; `_ai_hint` OFF by default.
 */
import { getRecipientAnnualObligations, type FiscalYearObligation, type ResolvedRecipient } from '@/lib/usaspending/annual-obligations';
import type { IgnoredArg } from '@/lib/mcp/result-contract';
import { mcpFlags } from '@/lib/mcp/flags';

export interface AnnualObligationsToolInput {
  recipient: string;
  from_fy?: number;
  to_fy?: number;
  naics?: string;
  agency?: string;
}

export interface AnnualObligationsToolResult {
  queried: Record<string, string | number>;
  /** WHO these numbers are for — never assume the query matched what you meant. */
  resolved: ResolvedRecipient | null;
  years: FiscalYearObligation[];
  /** Null when spending data is unavailable — never a fabricated $0. */
  total: number | null;
  amount_status: 'unavailable' | 'zero' | 'positive' | 'unresolved';
  /** What the numbers ARE. An unlabelled figure invites "your data is wrong". */
  basis: {
    measure: string;
    scope: string;
    source: string;
    award_types: string;
    caveat: string;
  };
  _ai_hint?: { summary: string; how_to_use: string; key_caveats: string[] };
  _meta: {
    grounded: boolean;
    degraded: boolean;
    years_returned: number;
    rolled_up_to_parent: boolean;
    amount_status: 'unavailable' | 'zero' | 'positive' | 'unresolved';
    /** 'warehouse' (award warehouse, weekly) or 'usaspending_live' (fallback); null when no money read happened. */
    source: 'warehouse' | 'usaspending_live' | null;
    /** The UEIs summed: the parent's own + its children. */
    ueis_counted: string[];
    source_note: string | null;
    /** 'family' = the parent's own UEI + its children, summed; 'single' = one recipient, nothing rolled up. */
    scope_kind: 'family' | 'single';
    /** Defense publication lag; present only when Defense dollars are in scope. Say it in words, without a date. */
    lag_note?: string;
    validation_error?: string;
    result_state?: 'partial' | 'filter_not_applied';
    ignored_args?: IgnoredArg[];
    unresolved_naics?: string[];
    incomplete_reason?: string;
  };
}

export async function getAnnualObligations(
  input: AnnualObligationsToolInput,
): Promise<AnnualObligationsToolResult> {
  const res = await getRecipientAnnualObligations({
    recipient: input.recipient,
    fromFy: input.from_fy,
    toFy: input.to_fy,
    naics: input.naics,
    agency: input.agency,
  });

  // grounded = a real company resolved AND at least one FY has dollars. Rows of
  // $0 are a genuine "no federal obligations", not a grounded answer.
  const grounded = Boolean(res.resolved) && res.years.some((y) => y.obligated > 0);
  const isParent = res.resolved?.is_parent ?? false;

  const queried: Record<string, string | number> = { recipient: res.query };
  for (const [k, v] of Object.entries({
    from_fy: input.from_fy,
    to_fy: input.to_fy,
    naics: input.naics,
    agency: input.agency,
  })) {
    if (v !== undefined && v !== '') queried[k] = v as string | number;
  }

  const droppedNaics = res.naicsFilter?.unresolved ?? [];
  const unrecognizedNaics = res.unrecognized_naics ?? [];
  const allUnresolvedNaics = [...new Set([
    ...(res.invalid_naics ? (droppedNaics.length ? droppedNaics : [res.invalid_naics]) : droppedNaics),
    ...unrecognizedNaics,
  ])];
  const ignoredArgs: IgnoredArg[] = [];
  if (res.invalid_naics) {
    ignoredArgs.push({
      arg: 'naics',
      value: allUnresolvedNaics.join(', '),
      reason: 'invalid_value',
      detail: res.source_note ?? `unrecognized NAICS (${allUnresolvedNaics.join(', ')}) — obligations were not queried`,
    });
  } else {
    if (droppedNaics.length > 0) {
      ignoredArgs.push({
        arg: 'naics',
        value: droppedNaics.join(', '),
        reason: 'invalid_value',
        detail: res.degraded
          ? `unrecognized NAICS (${droppedNaics.join(', ')}) was not searched; query failed for remaining code(s)`
          : `unrecognized NAICS (${droppedNaics.join(', ')}) was not searched; obligations cover ${res.naicsFilter!.applied.join(', ')} only`,
      });
    }
    if (unrecognizedNaics.length > 0) {
      ignoredArgs.push({
        arg: 'naics',
        value: unrecognizedNaics.join(', '),
        reason: 'invalid_value',
        detail: `NAICS code ${unrecognizedNaics.join(', ')} is not recognized in the NAICS catalog and returned no obligations — do not report $0`,
      });
    }
  }
  const incompleteReason = res.invalid_naics
    ? (res.source_note ?? `NAICS filter "${res.invalid_naics}" could not be resolved — do not report $0.`)
    : unrecognizedNaics.length > 0
      ? (res.source_note ?? `NAICS code ${unrecognizedNaics.join(', ')} is not recognized in the NAICS catalog and returned no obligations — do not report $0.`)
      : (!res.degraded && droppedNaics.length > 0)
        ? `NAICS ${droppedNaics.join(', ')} could not be resolved and was not searched; obligations cover ${res.naicsFilter!.applied.join(', ')} only.`
        : undefined;

  const result: AnnualObligationsToolResult = {
    queried,
    resolved: res.resolved,
    years: res.years,
    total: res.total,
    amount_status: res.amount_status,
    basis: {
      measure: 'Obligations recorded WITHIN each federal fiscal year (Oct 1 – Sep 30). A flow, not a ceiling.',
      scope: isParent
        ? `Consolidated across the PARENT's corporate family: ${res.ueis_counted.length} UEI(s) — the parent's own plus every UEI recorded under it — each summed in full.`
        : 'This recipient only — USASpending had NO parent record for it, so nothing is rolled up. If the company has subsidiaries, they are NOT in these figures.',
      source: res.source === 'warehouse'
        ? "Mindy's award warehouse (USASpending transactions, loaded weekly): net obligations per fiscal year, summed per UEI, each transaction counted once, IDV vehicles excluded. The most recent months of DoD data lag ~90 days at the source."
        : res.source === 'usaspending_live'
        ? `Live USASpending spending_over_time, summed per UEI (never the parent-level recipient id, which drops transactions recorded before a parent link existed). Used because ${res.source_note ?? 'the warehouse could not answer'}.`
        : 'No dollars were read (see amount_status).',
      award_types: 'Prime contracts only (award_type_codes A, B, C, D). Excludes grants, loans, and IDV vehicles.',
      caveat:
        'Federal obligations are NOT recognized revenue: obligation timing can lead or lag revenue recognition, and this is prime-only — a firm can earn federal money as a subcontractor without appearing here at all.',
    },
    _meta: {
      grounded,
      degraded: res.degraded,
      years_returned: res.years.length,
      rolled_up_to_parent: isParent,
      amount_status: res.amount_status,
      source: res.source,
      ueis_counted: res.ueis_counted,
      source_note: res.source_note,
      scope_kind: isParent ? 'family' : 'single',
      ...(res.lag_note ? { lag_note: res.lag_note } : {}),
      ...(allUnresolvedNaics.length > 0 ? { unresolved_naics: allUnresolvedNaics } : {}),
      ...(ignoredArgs.length > 0 ? { ignored_args: ignoredArgs } : {}),
      ...(incompleteReason ? { incomplete_reason: incompleteReason } : {}),
      ...(res.invalid_naics
        ? { validation_error: 'invalid_naics', result_state: 'filter_not_applied' as const }
        : unrecognizedNaics.length > 0
          ? { validation_error: 'unrecognized_naics', result_state: 'filter_not_applied' as const }
          : !res.degraded && droppedNaics.length > 0
            ? { result_state: grounded ? ('partial' as const) : ('filter_not_applied' as const) }
            : {}),
    },
  };

  if (mcpFlags.aiHint) {
    const series = res.years.map((y) => `${y.label} $${Math.round(y.obligated).toLocaleString()}`).join(', ');
    const droppedNote = droppedNaics.length > 0 && !res.invalid_naics
      ? ` Unresolved NAICS (${droppedNaics.join(', ')}) was not searched.`
      : '';
    result._ai_hint = {
      summary: res.degraded
        ? 'USASpending errored — spending data is UNAVAILABLE, not $0. Do NOT report a partial series as complete, and do not state the company has no federal work.'
        : res.invalid_naics
        ? `Obligations were not queried: NAICS "${res.invalid_naics}" could not be resolved to valid USASpending codes — do not report $0.`
        : unrecognizedNaics.length > 0
        ? `NAICS code ${unrecognizedNaics.join(', ')} is not recognized in the NAICS catalog and returned no obligations — do not report $0.`
        : !res.resolved
        ? `No USASpending recipient matched "${res.query}". Try the exact legal entity name or the UEI before concluding there is no federal work — do not report $0.`
        : res.amount_status === 'zero'
        ? droppedNaics.length > 0
          ? `${res.resolved.name} resolved, with no prime obligations for the applied NAICS (${res.naicsFilter!.applied.join(', ')}) — unresolved NAICS (${droppedNaics.join(', ')}) was not searched.`
          : `${res.resolved.name} resolved, but no prime obligations in the requested years (measured $0, not a missing source).`
        : grounded
        ? `${res.resolved.name}${isParent ? ' (parent, consolidated)' : ' (no parent record — this entity only)'}: ${series}.${droppedNote}`
        : `${res.resolved.name} resolved, but no prime obligations in the requested years.${droppedNote}`,
      how_to_use: grounded
        ? 'ANNUAL flows — safe to compare year over year and to set against a segment disclosure. Do NOT sum search_past_contracts award amounts to get this: those are lifetime totals and double-count.'
        : 'No grounded results; say none matched rather than inventing a figure.',
      key_caveats: [
        'Obligations ≠ recognized revenue. Timing can lead or lag, and this is prime-only — subcontract earnings never appear.',
        isParent
          ? "Consolidated to the parent via USASpending's own mapping, which follows current ownership — an acquired subsidiary's history rolls up under the acquirer."
          : 'NO parent record existed, so nothing was rolled up. Subsidiaries are excluded — check before treating this as a company-wide figure.',
        'A fiscal year newer than the latest complete one is flagged partial — it is still accruing and will rise.',
      ],
    };
  }
  return result;
}
