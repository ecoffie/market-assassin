/**
 * Why a stamped (entitled) customer got no weekly briefing, written to briefing_log instead of returning nothing
 * (Eric, 2026-12-26). Before this, the weekly send dropped a customer with no NAICS before the loop, and skipped a
 * customer with no template or no opportunities with only a counter, so nobody could tell an entitled customer who
 * was skipped from one who was never in the audience.
 *
 * Shape follows the existing skip row (trigger-catchup-briefings): delivery_status 'skipped', items_count 0, the
 * reason in briefing_content and tools_included. No new column.
 *
 * A skip never settles the week in the send's dedup: codes can be added, a template can land, and agencies or NAICS can
 * change (/api/alerts/save-profile), so every later run that week evaluates the customer again.
 *
 * A skip row is a diagnostic, not a briefing. Every customer-facing reader of briefing_log (the dashboard feed, chat
 * context, the profile count, and who-receives) filters it out with NOT_SKIPPED.
 */
export const WEEKLY_SKIP_REASONS = {
  no_naics: { message: 'no NAICS' },
  no_template: { message: 'no template' },
  no_opportunities: { message: 'no opportunities' },
} as const;

/** PostgREST `.or()` filter for briefing_log rows that are real briefings: not a skip (a NULL status still counts). */
export const NOT_SKIPPED = 'delivery_status.is.null,delivery_status.neq.skipped';

export type WeeklySkipReason = keyof typeof WEEKLY_SKIP_REASONS;

const TAG_PREFIX = 'skip_reason:';

export function weeklySkipRow(email: string, weekOf: string, reason: WeeklySkipReason, detail?: Record<string, unknown>) {
  return {
    user_email: email,
    briefing_date: weekOf,
    briefing_type: 'weekly',
    briefing_content: { skip_reason: reason, message: WEEKLY_SKIP_REASONS[reason].message, ...(detail || {}) },
    items_count: 0,
    tools_included: ['weekly_deep_dive', `${TAG_PREFIX}${reason}`],
    delivery_status: 'skipped',
  };
}

/** True when a briefing_log row means this week's weekly is settled for the customer: it was sent. A skip with a
 *  reason is retried on the next run; a skip written before reasons existed keeps its old meaning (settled). */
export function isWeeklySettled(row: { delivery_status?: string | null; tools_included?: string[] | null }): boolean {
  if (row.delivery_status === 'sent') return true;
  if (row.delivery_status !== 'skipped') return false;
  return !(row.tools_included || []).some((t) => typeof t === 'string' && t.startsWith(TAG_PREFIX));
}
