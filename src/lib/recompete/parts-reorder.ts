/**
 * A one-time parts order has no follow-on. Recognise it so follow-on capture skips it.
 *
 * Found 2026-12-12 by the stored-link checker (#3341): all 5 usaspending_followon_v2 links in production were DLA
 * spare-parts purchase orders (screws, filters, a cage assembly, headsets). Each "follow-on" was simply the next order of
 * the same part, placed while the previous order was still open, mostly to the same vendor. A successor relationship (and
 * so kept / lost) does not apply to repeat product buys.
 *
 * Rule, deliberately narrow so real product recompetes (multi-year supply contracts) still get a follow-on:
 *   the PSC is a PRODUCT code (federal supply class: first character a digit), AND either
 *   - the description starts with a DLA item number ("8511881530!SCREW,CAP…": 8–13 digits, then "!"), or
 *   - the PIID is a DoD-format purchase order or order (type letter P, F or V in position 9 of a 13-character PIID)
 *     whose period of performance is 12 months or less.
 */
const DLA_ITEM_NUMBER = /^\s*\d{8,13}\s*!/;
const DOD_ORDER_TYPES = new Set(['P', 'F', 'V']);
const DAY = 86_400_000;

export interface PartsOrderFacts {
  piid: string | null;
  psc_code: string | null;
  description: string | null;
  period_of_performance_start?: string | null;
  period_of_performance_current_end: string | null;
}

/** Why this parent is a one-time parts order (so it has no follow-on), or null when it is not. */
export function partsReorderReason(p: PartsOrderFacts): string | null {
  const psc = String(p.psc_code ?? '').trim();
  if (!/^\d/.test(psc)) return null; // services, R&D and construction codes start with a letter
  if (DLA_ITEM_NUMBER.test(p.description ?? '')) return `one-time parts order (product PSC ${psc}, DLA item-number description): re-orders have no follow-on`;
  const piid = String(p.piid ?? '').toUpperCase().replace(/[^A-Z0-9]/g, '');
  const start = p.period_of_performance_start ? Date.parse(`${p.period_of_performance_start.slice(0, 10)}T00:00:00Z`) : NaN;
  const end = p.period_of_performance_current_end ? Date.parse(`${p.period_of_performance_current_end.slice(0, 10)}T00:00:00Z`) : NaN;
  const short = Number.isFinite(start) && Number.isFinite(end) && end - start <= 366 * DAY;
  if (piid.length === 13 && DOD_ORDER_TYPES.has(piid[8]) && short) return `one-time parts order (product PSC ${psc}, ${piid[8] === 'P' ? 'purchase order' : 'order'} of 12 months or less): re-orders have no follow-on`;
  return null;
}
