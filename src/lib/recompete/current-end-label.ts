/**
 * How every surface names a recompete's end date (MCP get_expiring_contracts, find_opportunities "Coming back",
 * the app's Expiring Contracts panel).
 *
 * The date is period_of_performance_current_end: when the CURRENT period of performance ends (not the end of the whole
 * contract: options can run later, so the label says "period", not "contract"). It is not when the
 * follow-on is solicited — the government can extend the contract or re-solicit before it ends, and no field we
 * hold establishes the re-solicitation date (estimated_recompete_date is null). A bare "Expires"/"Ends" label was
 * read as the re-bid date, so the label and the one-line note below travel together.
 */
export const CURRENT_END_LABEL = 'Current period ends';

/**
 * Options. period_of_performance_potential_end is the end if every option is exercised. When it is later than the
 * current end, the contract does not end at the current period's end, so a host adds this clause. It is only said
 * when the later date is on the record; a missing potential end is never read as "no options".
 */
export const OPTIONS_RUN_TO_RULE =
  'When period_of_performance_potential_end is later than the current end, add "options run to <potential_end>"; when it is missing, say nothing about options.';

export const CURRENT_END_NOTE =
  'This is not the re-bid date: the government can extend the contract or re-solicit before it ends.';
