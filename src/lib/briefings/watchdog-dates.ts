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

export function getTemplateDateForBriefingType(briefingType: string, date: string): string {
  if (briefingType === 'daily') return date;

  const base = new Date(`${date}T00:00:00Z`);
  const dayOfWeek = base.getUTCDay();

  const monday = new Date(base);
  const daysToMonday = dayOfWeek === 1 ? 0 : dayOfWeek === 0 ? 1 : 8 - dayOfWeek;
  monday.setUTCDate(monday.getUTCDate() + daysToMonday);
  return monday.toISOString().split('T')[0];
}

