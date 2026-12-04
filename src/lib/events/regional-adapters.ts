/**
 * Regional events feed — adapters that read an organizer's own calendar feed (2026-11-29).
 * Design: tasks/events-50-state-feed-design-2026-11-27.md (#2532). Pure: no network, no database.
 *
 * Shapes (checked 2026-11-29 against the registered organizers' live feeds):
 *   - eCenterDirect `/events/feed?source=conferences&start&end` → `[{ id, allDay, title, start, end }]`, start/end as
 *     LOCAL time with an offset ("2026-12-01T10:00:00-0500"). Titles prefixed "LOCAL EVENT" are third-party listings
 *     the center reposts; the source excludes them by `exclude_title_prefixes`.
 *   - The Events Calendar REST (`/wp-json/tribe/events/v1/events`) → `{ events: [{ id, title, start_date, end_date,
 *     url, all_day, timezone, venue }], total_pages, next_rest_url }`. start_date is local wall time; titles carry
 *     HTML entities ("&#038;"); venue is `[]` when none.
 *   - iCal (RFC 5545): VEVENT with DTSTART as DATE, TZID local time, or UTC (`Z`, converted to the source timezone).
 *
 * The no-date rule: an event without a feed-stated start date is DROPPED and counted — never given a guessed date.
 * The date is the organizer's LOCAL calendar date, never the UTC date of the instant.
 */

export type RegionalAdapter = 'ecenterdirect' | 'tribe_rest' | 'ical' | 'static_page';

export interface RegionalSource {
  id: string;
  state: string;
  organizer: string;
  organizer_url: string;
  kind: 'apex' | 'matchmaker' | 'industry_day' | 'conference';
  adapter: RegionalAdapter;
  feed_url: string | null;
  timezone: string;
  exclude_title_prefixes: string[];
}

export interface RegionalFeedEvent {
  external_id: string;
  title: string;
  /** YYYY-MM-DD, the organizer's local start date as the feed states it. */
  event_date: string;
  event_end_date: string | null;
  url: string;
  location: string | null;
}

export interface AdapterResult {
  events: RegionalFeedEvent[];
  /** Feed items with no readable start date (dropped, never dated by guess). */
  dropped_no_date: number;
  /** Feed items excluded by the source's title prefixes (third-party listings). */
  excluded: number;
}

const YMD = /^(\d{4})-(\d{2})-(\d{2})/;

/** The local calendar date written at the start of an ISO-like local timestamp ("2026-12-01T10:00:00-0500"). */
function localDatePart(v: unknown): string | null {
  const m = YMD.exec(String(v ?? '').trim());
  if (!m) return null;
  const [, y, mo, d] = m;
  const dt = new Date(Date.UTC(+y, +mo - 1, +d));
  return dt.getUTCFullYear() === +y && dt.getUTCMonth() === +mo - 1 && dt.getUTCDate() === +d ? `${y}-${mo}-${d}` : null;
}

function addDays(ymd: string, n: number): string {
  const [y, m, d] = ymd.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, d + n)).toISOString().slice(0, 10);
}

/** The calendar date of a UTC instant in `timeZone`. */
function dateInZone(instant: Date, timeZone: string): string {
  const parts = new Intl.DateTimeFormat('en-CA', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit' }).formatToParts(instant);
  const get = (t: string) => parts.find((p) => p.type === t)?.value;
  return `${get('year')}-${get('month')}-${get('day')}`;
}

const ENTITIES: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', ndash: '–', mdash: '—', rsquo: '’', lsquo: '‘', rdquo: '”', ldquo: '“', hellip: '…' };
export function decodeEntities(s: string): string {
  return s
    .replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(+n))
    .replace(/&#x([0-9a-f]+);/gi, (_, h) => String.fromCodePoint(parseInt(h, 16)))
    .replace(/&([a-z]+);/gi, (m, name) => ENTITIES[name.toLowerCase()] ?? m)
    .replace(/<[^>]+>/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

const httpsOr = (u: unknown, fallback: string) => {
  const s = String(u ?? '').trim();
  return /^https:\/\//i.test(s) ? s : fallback;
};

function excludedBy(source: RegionalSource, title: string): boolean {
  const t = title.trim().toUpperCase();
  return source.exclude_title_prefixes.some((p) => p && t.startsWith(p.trim().toUpperCase()));
}

function finish(source: RegionalSource, items: Array<Omit<RegionalFeedEvent, 'event_date'> & { event_date: string | null }>): AdapterResult {
  const out: AdapterResult = { events: [], dropped_no_date: 0, excluded: 0 };
  const seen = new Set<string>();
  for (const it of items) {
    if (!it.event_date) { out.dropped_no_date += 1; continue; }
    if (!it.title || excludedBy(source, it.title)) { out.excluded += 1; continue; }
    if (seen.has(it.external_id)) continue; // a feed repeating one id (paging overlap) is one event
    seen.add(it.external_id);
    const end = it.event_end_date && it.event_end_date >= it.event_date ? it.event_end_date : null;
    out.events.push({ ...it, event_date: it.event_date, event_end_date: end });
  }
  return out;
}

/** eCenterDirect `/events/feed` JSON. */
export function parseECenterDirect(source: RegionalSource, json: unknown): AdapterResult {
  const rows = Array.isArray(json) ? json : [];
  const origin = source.feed_url ? new URL(source.feed_url).origin : source.organizer_url;
  return finish(source, rows.map((r: Record<string, unknown>) => {
    const start = localDatePart(r?.start);
    let end = localDatePart(r?.end);
    // FullCalendar convention: an all-day event's `end` is EXCLUSIVE when it carries no time.
    if (r?.allDay === true && end && start && end > start && !/T\d/.test(String(r?.end))) end = addDays(end, -1);
    const id = String(r?.id ?? '').trim();
    return {
      external_id: id || `${start}|${String(r?.title ?? '')}`,
      title: decodeEntities(String(r?.title ?? '')),
      event_date: start,
      event_end_date: end,
      url: id ? `${origin}/events/${encodeURIComponent(id)}` : source.organizer_url,
      location: null,
    };
  }));
}

/** The Events Calendar REST (`/wp-json/tribe/events/v1/events`) — one page. */
export function parseTribeEvents(source: RegionalSource, json: unknown): AdapterResult {
  const rows = (json && typeof json === 'object' && Array.isArray((json as { events?: unknown }).events))
    ? (json as { events: Array<Record<string, unknown>> }).events : [];
  return finish(source, rows.map((r) => {
    const v = r?.venue as Record<string, unknown> | unknown[] | undefined;
    const venue = v && !Array.isArray(v) && typeof v === 'object'
      ? [v.venue, v.city, v.stateprovince ?? v.state].map((x) => decodeEntities(String(x ?? ''))).filter(Boolean).join(', ') || null
      : null;
    return {
      external_id: String(r?.id ?? r?.url ?? ''),
      title: decodeEntities(String(r?.title ?? '')),
      event_date: localDatePart(r?.start_date),
      event_end_date: localDatePart(r?.end_date),
      url: httpsOr(r?.url, source.organizer_url),
      location: venue,
    };
  }));
}

/** The next page of a tribe feed, or null. Bounded by the caller. */
export function tribeNextPage(json: unknown): string | null {
  const n = (json as { next_rest_url?: unknown } | null)?.next_rest_url;
  return typeof n === 'string' && /^https:\/\//.test(n) ? n : null;
}

/** RFC 5545 VEVENTs. */
export function parseICal(source: RegionalSource, text: string): AdapterResult {
  const lines = text.replace(/\r\n/g, '\n').replace(/\n[ \t]/g, '').split('\n'); // unfold
  const events: Array<Record<string, { params: string; value: string }>> = [];
  let cur: Record<string, { params: string; value: string }> | null = null;
  for (const line of lines) {
    if (line === 'BEGIN:VEVENT') { cur = {}; continue; }
    if (line === 'END:VEVENT') { if (cur) events.push(cur); cur = null; continue; }
    if (!cur) continue;
    const m = /^([A-Z-]+)((?:;[^:]*)?):(.*)$/.exec(line);
    if (m && !(m[1] in cur)) cur[m[1]] = { params: m[2] || '', value: m[3] };
  }
  const unescape = (s: string) => s.replace(/\\n/gi, ' ').replace(/\\([,;\\])/g, '$1').trim();
  const icalDate = (p?: { params: string; value: string }): string | null => {
    if (!p) return null;
    const m = /^(\d{4})(\d{2})(\d{2})(?:T(\d{2})(\d{2})(\d{2})(Z)?)?$/.exec(p.value.trim());
    if (!m) return null;
    const [, y, mo, d, hh, mi, ss, z] = m;
    if (z) return dateInZone(new Date(Date.UTC(+y, +mo - 1, +d, +hh, +mi, +ss)), source.timezone);
    return localDatePart(`${y}-${mo}-${d}`); // DATE, or TZID local time: the written date is the local date
  };
  return finish(source, events.map((e) => {
    const start = icalDate(e.DTSTART);
    let end = icalDate(e.DTEND);
    // A DATE-valued DTEND is exclusive (RFC 5545 §3.6.1).
    if (end && start && end > start && /VALUE=DATE(?!-)/.test(e.DTEND?.params || '') && !/T/.test(e.DTEND?.value || '')) end = addDays(end, -1);
    const url = httpsOr(e.URL?.value, source.organizer_url);
    return {
      external_id: e.UID?.value?.trim() || `${url}|${start}`,
      title: unescape(e.SUMMARY?.value || ''),
      event_date: start,
      event_end_date: end,
      url,
      location: e.LOCATION ? unescape(e.LOCATION.value) || null : null,
    };
  }));
}

/** The request URL for one window of a source's feed. Static pages have no feed. */
export function feedRequestUrl(source: RegionalSource, start: string, end: string): string | null {
  if (!source.feed_url || source.adapter === 'static_page') return null;
  const u = new URL(source.feed_url);
  if (source.adapter === 'ecenterdirect') {
    u.searchParams.set('source', 'conferences');
    u.searchParams.set('start', start);
    u.searchParams.set('end', end);
  } else if (source.adapter === 'tribe_rest') {
    u.searchParams.set('start_date', start);
    u.searchParams.set('end_date', end);
    u.searchParams.set('per_page', '50');
  }
  return u.toString();
}

/** Keep events that overlap [today, horizon]. A past event is never "next". */
export function inWindow(events: RegionalFeedEvent[], today: string, horizon: string): RegionalFeedEvent[] {
  return events.filter((e) => (e.event_end_date || e.event_date) >= today && e.event_date <= horizon);
}
