/**
 * The weekly email's teaming plays and market signals, bounded by the customer's CONFIRMED agencies (Eric,
 * 2026-12-26). The opportunities in the same email already follow the confirmed list (filterByProfileAgencies in
 * send-weekly-fast); the plays and signals under them did not, so a confirmed civilian-only list still received
 * VA, SSA and Education plays.
 *
 * The rule:
 *   - Only an `agencies_source = 'user_confirmed'` list that resolves to known agencies narrows (the same
 *     compileProfileAgencies rule as the opportunities). Any other customer sees no change.
 *   - Under a confirmed list, a play or signal is kept ONLY when it is tied, by a structured field, to work the
 *     customer kept: a `sourceId` of an opportunity they still receive, or an `agency` / `subAgency` the confirmed
 *     list accepts. Its wording is never read: an agency named in a headline or an opener is not a tie.
 *   - Today neither plays nor signals carry such a field (they are model-written, or market-wide notice counts for
 *     the NAICS profile), so under a confirmed list they are left out, and the email drops their empty headings.
 */
import { compileProfileAgencies } from '@/lib/alerts/agency-match';

/** The structured fields that can tie a play or signal to the customer's kept agencies. */
export interface AgencyTieable {
  sourceId?: string | null;
  agency?: string | null;
  subAgency?: string | null;
}

export interface BoundSections<P, S> {
  teamingPlays: P[];
  marketSignals: S[];
  /** False when the customer has no confirmed, resolvable list: the sections are returned unchanged. */
  applied: boolean;
  droppedPlays: number;
  droppedSignals: number;
}

export function boundWeeklySections<P extends AgencyTieable, S extends AgencyTieable>(input: {
  teamingPlays: readonly P[] | null | undefined;
  marketSignals: readonly S[] | null | undefined;
  agencies: string[] | null | undefined;
  agenciesSource: string | null | undefined;
  /** sourceIds of the opportunities the customer still receives after the agency filter. */
  keptSourceIds: ReadonlySet<string>;
}): BoundSections<P, S> {
  const plays = [...(input.teamingPlays ?? [])];
  const signals = [...(input.marketSignals ?? [])];
  const compiled = compileProfileAgencies(input.agencies ?? [], { agenciesSource: input.agenciesSource ?? null });
  if (!compiled.applied) {
    return { teamingPlays: plays, marketSignals: signals, applied: false, droppedPlays: 0, droppedSignals: 0 };
  }
  const tied = (item: AgencyTieable): boolean => {
    const sid = typeof item.sourceId === 'string' ? item.sourceId.trim() : '';
    if (sid && input.keptSourceIds.has(sid)) return true;
    const agency = typeof item.agency === 'string' ? item.agency.trim() : '';
    const sub = typeof item.subAgency === 'string' ? item.subAgency.trim() : '';
    return !!(agency || sub) && compiled.matches(agency || null, sub || null);
  };
  const keptPlays = plays.filter(tied);
  const keptSignals = signals.filter(tied);
  return {
    teamingPlays: keptPlays,
    marketSignals: keptSignals,
    applied: true,
    droppedPlays: plays.length - keptPlays.length,
    droppedSignals: signals.length - keptSignals.length,
  };
}
