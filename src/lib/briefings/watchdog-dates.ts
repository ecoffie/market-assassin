/**
 * Dates the briefing watchdog reads. Kept out of the route file (a Next.js route may export only handlers) and tested.
 *
 * A weekly briefing's templates AND its delivery rows (briefing_log, briefing_dead_letter) are keyed by the WEEK'S
 * MONDAY (send-weekly-fast / precompute-weekly-briefings getWeekOfDate), even though the send runs on Friday.
 */
/** briefing_log / briefing_dead_letter date for a run on `date`: daily = that day; weekly = the week's Monday. */
export function deliveryLogDate(briefingType: string, date: string): string {
  return briefingType === 'weekly' ? getTemplateDateForBriefingType('weekly', date) : date;
}

/**
 * Lower bound for `created_at` when reading a run's delivery rows. Daily rows are created on the day itself. A weekly
 * send runs on the Friday before its Monday key, so its rows can be created up to a week before `deliveryLogDate`:
 * bounding at the run date would drop them on any later re-check (Max on #2753). Weekly reads from 7 days before the
 * Monday key; `briefing_date` (the Monday) is what identifies the week, `created_at` only excludes stale retries.
 */
export function deliveryCreatedSince(briefingType: string, date: string): string {
  if (briefingType !== 'weekly') return `${date}T00:00:00Z`;
  const monday = new Date(`${deliveryLogDate(briefingType, date)}T00:00:00Z`);
  monday.setUTCDate(monday.getUTCDate() - 7);
  return `${monday.toISOString().split('T')[0]}T00:00:00Z`;
}

export function getTemplateDateForBriefingType(briefingType: string, date: string): string {
  if (briefingType === 'daily') return date;

  const base = new Date(`${date}T00:00:00Z`);
  const dayOfWeek = base.getUTCDay();

  const monday = new Date(base);
  const daysToMonday = dayOfWeek === 1 ? 0 : dayOfWeek === 0 ? 1 : 8 - dayOfWeek;
  monday.setUTCDate(monday.getUTCDate() + daysToMonday);
  return monday.toISOString().split('T')[0];
}

