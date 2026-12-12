/**
 * Coverage-loop scout lever: agencies that publish their acquisition forecast as a SAM.gov SPECIAL NOTICE with the file
 * attached (measured 2026-12-12: USTRANSCOM workbook, DCSA PDF, MCC workbook). We sync those notices nightly and the
 * attachment download is public, so an agency whose own site blocks scripts can still be automatable. This reads OUR
 * sam_opportunities (never a live SAM call) and groups forecast notices by publisher, classified by the same coverage rule
 * every forecast surface uses, so the Scout sees "gap agency with a forecast on SAM" instead of re-probing websites.
 */

/** Titles that announce a forecast document — not solicitations for forecasting SERVICES (e.g. weather forecasting). */
export const FORECAST_NOTICE_TITLE = /\b(procurement|acquisition|business|contracting|long[- ]range acquisition)\s+forecast\b|\bforecast of contract(ing)? opportunities\b|\b(LRAF|LRAE)\b|\blong[- ]range acquisition estimate\b|\bannual forecast\b/i;

export interface SamNoticeRow {
  notice_id: string;
  title: string | null;
  department: string | null;
  sub_tier: string | null;
  office: string | null;
  posted_date: string | null;
  active: boolean | null;
  attachments: unknown;
}

export interface ForecastNoticeGroup {
  publisher: string;          // sub_tier when present, else department
  department: string | null;
  coverage: string;           // forecastAgencyCoverage(...).coverage for the publisher
  notices: Array<{ noticeId: string; title: string; postedDate: string | null; active: boolean | null; attachments: number }>;
}

const attachmentCount = (a: unknown) => (Array.isArray(a) ? a.filter((x) => !(x && typeof x === 'object' && (x as Record<string, unknown>)._no_attachments)).length : 0);

/** Group forecast-titled notices by publisher; newest first inside a group; gap publishers first, then by notice count. */
export function groupForecastNotices(
  rows: SamNoticeRow[],
  coverageOf: (agency: string) => string,
): ForecastNoticeGroup[] {
  const groups = new Map<string, ForecastNoticeGroup>();
  for (const r of rows) {
    const title = (r.title ?? '').trim();
    if (!FORECAST_NOTICE_TITLE.test(title)) continue;
    const publisher = (r.sub_tier || r.department || 'UNKNOWN PUBLISHER').trim();
    let g = groups.get(publisher);
    if (!g) {
      g = { publisher, department: r.department, coverage: coverageOf(publisher), notices: [] };
      groups.set(publisher, g);
    }
    g.notices.push({ noticeId: r.notice_id, title, postedDate: r.posted_date, active: r.active, attachments: attachmentCount(r.attachments) });
  }
  const out = [...groups.values()];
  for (const g of out) g.notices.sort((a, b) => String(b.postedDate ?? '').localeCompare(String(a.postedDate ?? '')));
  const rank = (c: string) => (c === 'ok' ? 1 : 0);
  return out.sort((a, b) => rank(a.coverage) - rank(b.coverage) || b.notices.length - a.notices.length || a.publisher.localeCompare(b.publisher));
}
