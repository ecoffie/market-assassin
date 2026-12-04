/**
 * Split a list into what is still AHEAD (the user can still act on it) and what is CLOSED or PAST DUE
 * (owner, 2026-12-03: "anything overdue or closed must move into a separate, collapsed list").
 *
 * Presentation only — nothing is removed, the caller renders both halves (the closed half inside a
 * collapsed <ClosedSection>). Pure; safe on the client. `now` is injected so tests pin the clock.
 *
 * Rules (CLAUDE.md rule 5 — unknown is never zero, and an unknown date is never "past"):
 *  - A row is CLOSED when `getStatus` says so: `true`, or one of CLOSED_STATUS_VALUES (case-insensitive).
 *  - Otherwise a row is PAST DUE only when its date parses AND lies strictly before `now`:
 *      · a DATE-ONLY value ("2026-12-03", "12/03/2026") is due through the END of that calendar day
 *        (local time) — "due today" stays in the main list all day;
 *      · a value with a time ("2026-12-03T17:00:00-05:00") is compared as the exact instant it names.
 *  - A missing, empty or unparseable date stays in the main list. Never treated as closed.
 * Order inside each half is the caller's order.
 */

/** Status values the app's data actually uses for a finished / no-longer-actionable row:
 *  pipeline stages won / lost / no_bid (src/lib/pipeline/visibility.ts COMPLETED_PIPELINE_STAGES),
 *  SAM `status` inactive / archived, and notice lifecycle values cancelled / awarded / closed / expired. */
export const CLOSED_STATUS_VALUES: ReadonlySet<string> = new Set([
  'closed',
  'archived',
  'inactive',
  'expired',
  'cancelled',
  'canceled',
  'awarded',
  'won',
  'lost',
  'no_bid',
]);

export type DueStatus = string | boolean | null | undefined;

const DATE_ONLY_ISO = /^(\d{4})-(\d{2})-(\d{2})$/;
const DATE_ONLY_US = /^(\d{1,2})\/(\d{1,2})\/(\d{4})$/;

/** The last instant a deadline is still open, or null when the value is missing / unparseable. */
export function dueCutoff(value: unknown): Date | null {
  if (value == null) return null;
  if (value instanceof Date) return Number.isNaN(value.getTime()) ? null : value;
  if (typeof value !== 'string') return null;
  const s = value.trim();
  if (!s) return null;
  let y: number, m: number, d: number;
  const iso = DATE_ONLY_ISO.exec(s);
  const us = iso ? null : DATE_ONLY_US.exec(s);
  if (iso) {
    y = +iso[1]; m = +iso[2]; d = +iso[3];
  } else if (us) {
    y = +us[3]; m = +us[1]; d = +us[2];
  } else {
    // Anything Date can't read is unknown.
    const t = new Date(s);
    if (Number.isNaN(t.getTime())) return null;
    // A value that names a clock time ("…T17:00", "4:00 PM ET") is that instant. A written date with no
    // time ("Jun 10, 2026") is date-only → falls through to end-of-day below.
    if (/\d:\d{2}/.test(s)) return t;
    y = t.getFullYear(); m = t.getMonth() + 1; d = t.getDate();
  }
  // Date-only: open through 23:59:59.999 of that calendar day.
  const end = new Date(y, m - 1, d, 23, 59, 59, 999);
  // Reject roll-overs like 2026-02-31.
  if (end.getFullYear() !== y || end.getMonth() !== m - 1 || end.getDate() !== d) return null;
  return end;
}

/** True only when the date is KNOWN and already past. Unknown → false. */
export function isPastDue(value: unknown, now: Date = new Date()): boolean {
  const cutoff = dueCutoff(value);
  return cutoff != null && cutoff.getTime() < now.getTime();
}

export function isClosedStatus(status: DueStatus): boolean {
  if (status === true) return true;
  if (typeof status !== 'string') return false;
  return CLOSED_STATUS_VALUES.has(status.trim().toLowerCase());
}

export interface DueSplit<T> {
  upcoming: T[];
  closed: T[];
}

export function splitByDue<T>(
  items: readonly T[],
  getDate: (item: T) => unknown,
  getStatus?: ((item: T) => DueStatus) | null,
  now: Date = new Date(),
): DueSplit<T> {
  const upcoming: T[] = [];
  const closed: T[] = [];
  for (const item of items) {
    if ((getStatus && isClosedStatus(getStatus(item))) || isPastDue(getDate(item), now)) closed.push(item);
    else upcoming.push(item);
  }
  return { upcoming, closed };
}
