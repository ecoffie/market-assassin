/**
 * Ask Mindy tool: search the stored DLA DIBBS small-buy RFQs (`dibbs_rfqs`). Read-only and chat-only (the MCP catalog
 * is a separate decision, as for get_lab_supplier_info).
 *
 * The feed is FROZEN. The paid Apify sync was disabled on 2026-11-02 (docs/engineering/dibbs-cost-closeout-2026-11-02.md)
 * and stays off; that is Eric's cost decision, not this tool's. So every result carries:
 * - a status line saying the data is frozen;
 * - the newest stored collection time, read from the table (unknown when it can't be read, never "today").
 * The model is told never to call these RFQs current, live or complete, and to send the customer to DIBBS itself to
 * confirm a row is still open.
 */
import type { SupabaseClient } from '@supabase/supabase-js';
import { getReadClient } from '@/lib/supabase/server-clients';

export const SEARCH_DIBBS = 'search_dibbs_rfqs';

/** The sync stopped on this date (cron_jobs.sync-dibbs enabled=false, 2026-11-02 14:01 UTC). */
export const DIBBS_FROZEN_SINCE = '2026-11-02';
export const DIBBS_STATUS_LABEL = 'Frozen since Nov 2 (sync disabled)';
const MAX_ROWS = 15;

export const SEARCH_DIBBS_TOOL_DEF = {
  type: 'function' as const,
  function: {
    name: SEARCH_DIBBS,
    description:
      'Search the DLA Internet Bid Board (DIBBS) small-buy RFQs Mindy stored, by keyword, NSN or FSC. These are DLA parts/supply RFQs that are NOT on SAM.gov. '
      + `IMPORTANT: this data is ${DIBBS_STATUS_LABEL.toLowerCase()}. Always state the status line and the newest collection date it returns, `
      + 'never call these RFQs current, live or complete, and tell the customer to confirm on DIBBS (the row link) before acting. '
      + 'Rows past their return-by date are hidden unless include_expired is true. An empty result means none in the frozen snapshot, not none at DLA.',
    parameters: {
      type: 'object',
      properties: {
        query: { type: 'string', description: 'Words from the item description, or a solicitation number.' },
        nsn: { type: 'string', description: 'National Stock Number or its leading digits (e.g. "5340" or "5340-01-234-5678").' },
        fsc: { type: 'string', description: 'Federal Supply Class, 4 digits (e.g. "5340").' },
        include_expired: { type: 'boolean', description: 'Also return RFQs whose return-by date has passed. Default false.' },
        limit: { type: 'number', description: `How many rows (1-${MAX_ROWS}). Default 10.` },
      },
      required: [],
      additionalProperties: false,
    },
  },
};

/** PostgREST .or() grammar breaks on commas, parens and wildcards: strip them from customer text. */
function clean(v: unknown, max = 80): string {
  return typeof v === 'string' ? v.replace(/[(),*%\\]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, max) : '';
}

export interface DibbsToolDeps {
  db: () => SupabaseClient | null;
  today: () => string;
}

const DEFAULT_DEPS: DibbsToolDeps = {
  db: () => {
    try { return getReadClient(); } catch { return null; }
  },
  today: () => new Date().toISOString().slice(0, 10),
};

export function makeDibbsTool(deps: Partial<DibbsToolDeps> = {}) {
  const d: DibbsToolDeps = { ...DEFAULT_DEPS, ...deps };
  return {
    async execute(args: Record<string, unknown>): Promise<Record<string, unknown>> {
      const query = clean(args?.query);
      const nsn = clean(args?.nsn).replace(/[^0-9-]/g, '').slice(0, 16);
      const fsc = clean(args?.fsc).replace(/[^0-9]/g, '').slice(0, 4);
      const includeExpired = args?.include_expired === true;
      const n = Math.max(1, Math.min(MAX_ROWS, Math.floor(Number(args?.limit) || 10)));
      const status = {
        label: DIBBS_STATUS_LABEL,
        frozen_since: DIBBS_FROZEN_SINCE,
        note: 'The DIBBS sync is turned off, so no new RFQs have been added since then. Confirm any RFQ on DIBBS before acting.',
      };
      if (!query && !nsn && !fsc) {
        return { ok: false, status, error_category: 'missing_search', message: 'Give a keyword, an NSN or an FSC to search the stored DIBBS RFQs.' };
      }
      const db = d.db();
      if (!db) return { ok: false, status, error_category: 'unavailable', message: 'The stored DIBBS RFQs could not be reached right now. Do not describe DIBBS as empty.' };

      const today = d.today();
      let q = db.from('dibbs_rfqs')
        .select('solicitation_number, nsn, fsc, description, quantity, unit_of_issue, return_by_date, status, url', { count: 'exact' });
      if (query) q = q.or(`description.ilike.%${query}%,solicitation_number.ilike.%${query}%`);
      if (nsn) q = q.ilike('nsn', `${nsn}%`);
      if (fsc) q = q.ilike('fsc', `${fsc}%`);
      // Rows with no return-by date are kept: we don't know they're closed.
      if (!includeExpired) q = q.or(`return_by_date.gte.${today},return_by_date.is.null`);
      q = q.order('return_by_date', { ascending: true, nullsFirst: false }).limit(n);

      const [rows, newest] = await Promise.all([
        q,
        db.from('dibbs_rfqs').select('synced_at').order('synced_at', { ascending: false, nullsFirst: false }).limit(1).maybeSingle(),
      ]);
      if (rows.error) {
        return { ok: false, status, error_category: 'unavailable', message: 'The stored DIBBS RFQs could not be read right now. Do not describe DIBBS as empty.' };
      }
      const newestAt = !newest.error && newest.data && typeof (newest.data as { synced_at?: unknown }).synced_at === 'string'
        ? (newest.data as { synced_at: string }).synced_at
        : null;
      const list = (rows.data || []) as Array<Record<string, unknown>>;
      return {
        ok: true,
        status: { ...status, newest_collected_at: newestAt ?? 'unknown' },
        filters: { query: query || null, nsn: nsn || null, fsc: fsc || null, include_expired: includeExpired },
        // `count` is the matching rows in the frozen snapshot; null when the database didn't say (never 0).
        matching_in_snapshot: typeof rows.count === 'number' ? rows.count : null,
        returned: list.length,
        rfqs: list.map((r) => ({
          solicitation_number: r.solicitation_number ?? null,
          nsn: r.nsn ?? null,
          fsc: r.fsc ?? null,
          description: typeof r.description === 'string' ? r.description.slice(0, 300) : null,
          quantity: r.quantity ?? null,
          unit_of_issue: r.unit_of_issue ?? null,
          return_by_date: r.return_by_date ?? null,
          past_return_by: typeof r.return_by_date === 'string' ? r.return_by_date < today : null,
          dibbs_status_when_collected: r.status ?? null,
          dibbs_url: typeof r.url === 'string' && /^https:\/\//i.test(r.url) ? r.url : null,
        })),
        rules: [
          `Start the answer with: "DIBBS data is ${DIBBS_STATUS_LABEL.toLowerCase()}; newest stored RFQ collected ${newestAt ? newestAt.slice(0, 10) : '(date unknown)'}."`,
          'Never call these RFQs current, live, new or complete. An empty list means none in the frozen snapshot, not none at DLA.',
          'Tell the customer to open the DIBBS link and confirm the RFQ is still open before bidding.',
        ],
      };
    },
  };
}
