/**
 * THE rule for what may be stated as a buyer pain point (Ask Mindy Backend Spec, Nov 21 2026: "return only sourced
 * GAO and Inspector General items, with report number and date … never invent buyer pain points").
 *
 * A finding is CITED only when it is a living Institute/GAO SOURCE_FACT with a source link and non-empty text.
 * Legacy static-file claims (LEGACY_MANUAL), Mindy interpretations, rows without a link and empty rows are not: they
 * are withheld and counted by the caller, never shown as a pain point.
 *
 * One function, so get_agency_intel (#2249) and understand_customer (#2264), and Ask Mindy which calls them through
 * the tool registry, can never disagree about it.
 */
export function isCitedFinding(row: { provenance?: string | null; source_url?: string | null; text?: string | null }): boolean {
  return row.provenance === 'SOURCE_FACT'
    && typeof row.source_url === 'string' && row.source_url.trim().length > 0
    && typeof row.text === 'string' && row.text.trim().length > 0;
}
