/**
 * How every surface names a recompete's end date (MCP get_expiring_contracts, find_opportunities "Coming back",
 * the app's Expiring Contracts panel).
 *
 * The date is period_of_performance_current_end: when the CURRENT period of performance ends. It is not when the
 * follow-on is solicited — the government can extend the contract or re-solicit before it ends, and no field we
 * hold establishes the re-solicitation date (estimated_recompete_date is null). A bare "Expires"/"Ends" label was
 * read as the re-bid date, so the label and the one-line note below travel together.
 */
export const CURRENT_END_LABEL = 'Current contract ends';

export const CURRENT_END_NOTE =
  'This is not the re-bid date: the government can extend the contract or re-solicit before it ends.';
