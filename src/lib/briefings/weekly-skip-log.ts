/**
 * Why a stamped (entitled) customer got no weekly briefing, written to briefing_log instead of returning nothing
 * (Eric, 2026-12-26). Before this, the weekly send dropped a customer with no NAICS before the loop, and skipped a
 * customer with no template or no opportunities with only a counter, so nobody could tell an entitled customer who
 * was skipped from one who was never in the audience.
 *
 * Shape follows the existing skip row (trigger-catchup-briefings): delivery_status 'skipped', items_count 0, the
 * reason in briefing_content and tools_included. No new column.
 *
 * Only a FINAL skip counts as done for the week in the send's dedup. "No NAICS" and "no template" can change the
 * same week (codes added, template precomputed later), so a later run still tries them. "No opportunities" is the
 * same answer on every rerun of that week's template.
 */
export const WEEKLY_SKIP_REASONS = {
  no_naics: { message: 'no NAICS', final: false },
  no_template: { message: 'no template', final: false },
  no_opportunities: { message: 'no opportunities', final: true },
} as const;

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

/** True when a briefing_log row means this week's weekly is settled for the customer (sent, or a final skip). */
export function isWeeklySettled(row: { delivery_status?: string | null; tools_included?: string[] | null }): boolean {
  if (row.delivery_status === 'sent') return true;
  if (row.delivery_status !== 'skipped') return false;
  const tag = (row.tools_included || []).find((t) => typeof t === 'string' && t.startsWith(TAG_PREFIX));
  if (!tag) return true; // a skip written before reasons existed keeps its old meaning: done
  const reason = tag.slice(TAG_PREFIX.length) as WeeklySkipReason;
  return WEEKLY_SKIP_REASONS[reason]?.final ?? true;
}
