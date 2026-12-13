/**
 * #3420 — the market report's money sections must say WHICH window and source they measure, and a section row larger
 * than the headline total must never be shown as if both measured the same thing.
 *
 * Measured on production (self-check 2026-12-13): NAICS 484230 + Department of the Army showed a $109.9M headline
 * ("FY2026, 1 complete fiscal year, all agencies") above a "Who is buying" table whose single row was the Army at
 * $125.7M. The headline comes from codeMarketSize (latest complete FY, national); the agency and contractor tables come
 * from the shared spend query over MARKET_SPEND_WINDOW (FY2023–2025, 3 fiscal years, agency-scoped). Different periods,
 * so neither figure is wrong, but the page did not say so and listed no window for those sections at all.
 *
 * One pure module so the MCP summary and the HTML report say the same thing (rule 9).
 */

export interface SectionsWindow {
  /** The window the agency + contractor tables were measured over, e.g. "FY2023–2025 (3 fiscal years)". */
  label: string;
  /** Public source name. */
  source: string;
  /** Filters the tables honour beyond the market itself (agency, state, set-aside), or null. */
  scope: string | null;
}

export interface SectionTotalCheck {
  /** True when the headline window and the sections window cover the same fiscal years. Null when either is unknown. */
  same_window: boolean | null;
  /** The largest single buying sub-agency amount. */
  max_section_amount: number | null;
  /** A section row exceeds the headline total. */
  exceeds_total: boolean;
  /** Customer-facing note, or null when there is nothing to say. */
  note: string | null;
}

/** Fiscal years named in a window label: "FY2023–2025 …" → [2023, 2024, 2025]; "FY2026 (…)" → [2026]. */
export function fiscalYearsOf(label: string | null | undefined): number[] {
  const m = /FY\s?(\d{4})(?:\s*[–-]\s*(?:FY\s?)?(\d{2,4}))?/i.exec(String(label ?? ''));
  if (!m) return [];
  const a = Number(m[1]);
  let b = m[2] ? Number(m[2]) : a;
  if (b < 100) b += 2000;
  if (b < a || b - a > 20) return [a];
  return Array.from({ length: b - a + 1 }, (_, i) => a + i);
}

export function sameFiscalWindow(a: string | null | undefined, b: string | null | undefined): boolean | null {
  const x = fiscalYearsOf(a);
  const y = fiscalYearsOf(b);
  if (!x.length || !y.length) return null;
  return x.length === y.length && x.every((v, i) => v === y[i]);
}

/**
 * Compare the buying-agency rows with the headline total. A row above the total over a DIFFERENT window is explained;
 * over the SAME window it is an inconsistency, flagged so neither figure is presented as verified.
 */
export function checkSectionsAgainstTotal(opts: {
  totalMarket: number | null | undefined;
  headlineWindow: string | null | undefined;
  sectionsWindow: SectionsWindow | null | undefined;
  agencyAmounts: number[];
}): SectionTotalCheck {
  const amounts = opts.agencyAmounts.filter((n) => typeof n === 'number' && Number.isFinite(n));
  const max = amounts.length ? Math.max(...amounts) : null;
  const total = typeof opts.totalMarket === 'number' && opts.totalMarket > 0 ? opts.totalMarket : null;
  const same = sameFiscalWindow(opts.headlineWindow, opts.sectionsWindow?.label);
  const exceeds = total != null && max != null && max > total;
  let note: string | null = null;
  if (exceeds) {
    const sectionsDesc = `${opts.sectionsWindow?.label ?? 'an unstated window'}${opts.sectionsWindow?.scope ? ` (${opts.sectionsWindow.scope})` : ''}`;
    const headlineDesc = opts.headlineWindow || 'an unstated window';
    if (same === false) {
      note = `This table covers ${sectionsDesc}; the headline total covers ${headlineDesc}. They are different periods, so a buyer here can exceed the headline — the figures are not comparable.`;
    } else if (same === true) {
      note = 'A buying sub-agency here exceeds the headline total for the same window. The two figures disagree, so treat both as unverified.';
    } else {
      // Either window names no fiscal year we can read: we do not know whether the periods match, so say exactly that.
      note = `A buying sub-agency here exceeds the headline total. This table covers ${sectionsDesc}; the headline total covers ${headlineDesc}. The periods may differ, so the figures may not be comparable.`;
    }
  }
  return { same_window: same, max_section_amount: max, exceeds_total: exceeds, note };
}
