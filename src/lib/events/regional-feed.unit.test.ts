import { describe, it, expect, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { decodeEntities, feedRequestUrl, inWindow, parseECenterDirect, parseICal, parseTribeEvents, type RegionalSource } from './regional-adapters';
import { nextSourceHealth, planRegionalSync, readRegionalSource, regionalFeedCoverage, type FetchLike, type StoredRegionalEvent } from './regional-sync';
import seed from '@/data/regional-event-sources.seed.json';
import catalog from '@/data/regional-events-catalog.json';

// Fixtures are trimmed copies of the registered organizers' own public feeds (read 2026-11-29).
const FIX = join(__dirname, '__fixtures__', 'regional');
const fx = (f: string) => JSON.parse(readFileSync(join(FIX, f), 'utf8'));

const SOURCES = (seed as { sources: RegionalSource[] }).sources;
const src = (id: string) => SOURCES.find((s) => s.id === id)!;

describe('eCenterDirect adapter (Virginia APEX feed shape)', () => {
  const r = parseECenterDirect(src('va-apex-ecenterdirect'), fx('ecenterdirect-va.json'));

  it('keeps the local date as written, builds the detail URL, and excludes the center\'s third-party "LOCAL EVENT" listings', () => {
    expect(r.excluded).toBe(1);
    expect(r.dropped_no_date).toBe(0);
    expect(r.events[0]).toEqual({
      external_id: '5247',
      title: 'In-Person Only: Finding Government Contracting Opportunities (Virginia Beach)',
      event_date: '2026-12-01', event_end_date: '2026-12-01',
      url: 'https://virginiaapex.ecenterdirect.com/events/5247', location: null,
    });
    expect(r.events.some((e) => /^LOCAL EVENT/i.test(e.title))).toBe(false);
  });

  it('an evening event keeps its LOCAL date (never the UTC date of the instant)', () => {
    const late = parseECenterDirect(src('va-apex-ecenterdirect'), [{ id: 1, allDay: false, title: 'Late webinar', start: '2026-12-01T21:00:00-0500', end: '2026-12-01T22:00:00-0500' }]);
    expect(late.events[0].event_date).toBe('2026-12-01'); // 02:00Z on Dec 2
  });

  it('an all-day event\'s exclusive end is turned inclusive; a missing start is dropped, not guessed', () => {
    const r2 = parseECenterDirect(src('va-apex-ecenterdirect'), [
      { id: 2, allDay: true, title: 'Two-day expo', start: '2026-12-08', end: '2026-12-10' },
      { id: 3, allDay: false, title: 'No date', start: '', end: '' },
      { id: 4, allDay: false, title: 'Bad date', start: '2026-02-30T10:00:00-0500', end: '' },
    ]);
    expect(r2.events).toHaveLength(1);
    expect(r2.events[0]).toMatchObject({ event_date: '2026-12-08', event_end_date: '2026-12-09' });
    expect(r2.dropped_no_date).toBe(2);
  });
});

describe('The Events Calendar REST adapter (CT APEX feed shape)', () => {
  it('decodes HTML entities, keeps the local start date, empty venue → null location', () => {
    const r = parseTribeEvents(src('ct-apex-tribe'), fx('tribe-ct.json'));
    expect(r.events[0]).toMatchObject({
      external_id: '2119',
      title: '2026 Hands-On Certification Clinics for Small Business Certification & SAM',
      event_date: '2026-12-02', event_end_date: '2026-12-02', location: null,
    });
    expect(r.events[0].url).toMatch(/^https:\/\/ctapex\.org\/event\//);
  });

  it('a venue object becomes "venue, city, state"; a non-https url falls back to the organizer page', () => {
    const r = parseTribeEvents(src('ct-apex-tribe'), { events: [{ id: 9, title: 'Expo', start_date: '2026-12-09 09:00:00', end_date: '2026-12-09 17:00:00', url: 'http://x', venue: { venue: 'Convention Center', city: 'Hartford', stateprovince: 'CT' } }] });
    expect(r.events[0]).toMatchObject({ location: 'Convention Center, Hartford, CT', url: 'https://ctapex.org/events' });
  });
});

describe('iCal adapter', () => {
  const s: RegionalSource = { ...src('ct-apex-tribe'), adapter: 'ical', feed_url: 'https://example.org/cal.ics', timezone: 'America/Chicago' };
  const ics = [
    'BEGIN:VCALENDAR',
    'BEGIN:VEVENT', 'UID:a1', 'SUMMARY:Matchmaker\\, Spring', 'DTSTART;VALUE=DATE:20261210', 'DTEND;VALUE=DATE:20261212', 'URL:https://example.org/e/a1', 'LOCATION:Austin\\, TX', 'END:VEVENT',
    'BEGIN:VEVENT', 'UID:a2', 'SUMMARY:Evening UTC', 'DTSTART:20261211T030000Z', 'END:VEVENT',
    'BEGIN:VEVENT', 'UID:a3', 'SUMMARY:Local TZID', 'DTSTART;TZID=America/Chicago:20261212T090000', 'END:VEVENT',
    'BEGIN:VEVENT', 'UID:a4', 'SUMMARY:No start', 'END:VEVENT',
    'END:VCALENDAR',
  ].join('\r\n');
  const r = parseICal(s, ics);

  it('DATE events with an exclusive DTEND, UTC instants converted to the source timezone, TZID local dates as written', () => {
    expect(r.events.map((e) => [e.external_id, e.event_date, e.event_end_date])).toEqual([
      ['a1', '2026-12-10', '2026-12-11'],
      ['a2', '2026-12-10', null], // 03:00Z Dec 11 = 21:00 Dec 10 in Chicago
      ['a3', '2026-12-12', null],
    ]);
    expect(r.events[0]).toMatchObject({ title: 'Matchmaker, Spring', location: 'Austin, TX', url: 'https://example.org/e/a1' });
    expect(r.dropped_no_date).toBe(1);
  });
});

describe('helpers', () => {
  it('feed URLs carry the window; static pages have none', () => {
    expect(feedRequestUrl(src('va-apex-ecenterdirect'), '2026-11-29', '2027-03-29')).toBe('https://virginiaapex.ecenterdirect.com/events/feed?source=conferences&start=2026-11-29&end=2027-03-29');
    expect(feedRequestUrl(src('ct-apex-tribe'), '2026-11-29', '2027-03-29')).toBe('https://ctapex.org/wp-json/tribe/events/v1/events?start_date=2026-11-29&end_date=2027-03-29&per_page=50');
    expect(feedRequestUrl(src('dc-apex'), '2026-11-29', '2027-03-29')).toBeNull();
  });
  it('a past event is never in the window; a multi-day event still running is', () => {
    const e = (d: string, end: string | null = null) => ({ external_id: d, title: 't', event_date: d, event_end_date: end, url: 'https://x', location: null });
    expect(inWindow([e('2026-11-28'), e('2026-11-27', '2026-11-29'), e('2027-04-01')], '2026-11-29', '2027-03-29').map((x) => x.external_id)).toEqual(['2026-11-27']);
  });
  it('decodeEntities', () => {
    expect(decodeEntities('A &#038; B &amp; C&nbsp;<b>D</b> &rsquo;')).toBe('A & B & C D ’');
  });
});

describe('readRegionalSource (injected fetch, no network)', () => {
  const ok = (body: unknown): Awaited<ReturnType<FetchLike>> => ({ ok: true, status: 200, json: async () => body, text: async () => String(body) });

  it('reads one window, filters to it, and reports requests', async () => {
    const fetchImpl = vi.fn(async () => ok(fx('ecenterdirect-va.json')));
    const out = await readRegionalSource(src('va-apex-ecenterdirect'), { fetchImpl, today: '2026-11-29', horizon: '2027-03-29' });
    expect(out.ok).toBe(true);
    expect(fetchImpl).toHaveBeenCalledTimes(1);
    if (out.ok === true) expect(out.result.events.length).toBe(3);
  });

  it('follows tribe pagination and refuses a feed with too many pages (no partial read)', async () => {
    let n = 0;
    const fetchImpl = vi.fn(async () => ok({ events: [{ id: ++n, title: `E${n}`, start_date: '2026-12-02 09:00:00', end_date: '2026-12-02 10:00:00', url: `https://ctapex.org/event/${n}` }], next_rest_url: 'https://ctapex.org/wp-json/tribe/events/v1/events?page=next' }));
    const out = await readRegionalSource(src('ct-apex-tribe'), { fetchImpl, today: '2026-11-29', horizon: '2027-03-29' });
    expect(out).toMatchObject({ ok: false, requests: 5 });
  });

  it('an HTTP error is a failed read (never "no events"); a static page is skipped without a request', async () => {
    const fetchImpl = vi.fn(async () => ({ ...ok(null), ok: false, status: 503 }));
    expect(await readRegionalSource(src('md-apex-ecenterdirect'), { fetchImpl, today: '2026-11-29', horizon: '2027-03-29' })).toEqual({ ok: false, requests: 1, error: 'HTTP 503' });
    const none = vi.fn();
    expect(await readRegionalSource(src('dc-apex'), { fetchImpl: none as unknown as FetchLike, today: '2026-11-29', horizon: '2027-03-29' })).toEqual({ ok: 'skipped', reason: 'static_page' });
    expect(none).not.toHaveBeenCalled();
  });
});

describe('planRegionalSync', () => {
  const ev = (id: string, date: string, title = id) => ({ external_id: id, title, event_date: date, event_end_date: null, url: `https://x/${id}`, location: null });
  const st = (id: string, date: string, removed_at: string | null = null, title = id): StoredRegionalEvent => ({ ...ev(id, date, title), removed_at });
  const base = { sourceId: 's', today: '2026-11-29', horizon: '2027-03-29', nowIso: '2026-11-29T12:00:00.000Z' };

  it('new / changed / unchanged / returned / removed — removal only inside the window that was read', () => {
    const plan = planRegionalSync({
      ...base,
      stored: [
        st('same', '2026-12-05'), st('retitled', '2026-12-06', null, 'old title'), st('back', '2026-12-07', '2026-11-20T00:00:00Z'),
        st('gone', '2026-12-08'), st('aged-out', '2026-11-20'), st('beyond', '2027-05-01'), st('already-removed', '2026-12-09', '2026-11-25T00:00:00Z'),
      ],
      fetched: [ev('same', '2026-12-05'), ev('retitled', '2026-12-06', 'new title'), ev('back', '2026-12-07'), ev('fresh', '2026-12-10')],
    });
    expect(plan.counts).toEqual({ new: 1, changed: 1, unchanged: 1, returned: 1, removed: 1 });
    expect(plan.removals).toEqual(['gone']);
    expect(plan.upserts.every((u) => u.removed_at === null && u.last_seen_at === base.nowIso && u.source_id === 's')).toBe(true);
  });
});

describe('source health and coverage', () => {
  const prev = { last_ok_at: '2026-11-28T00:00:00Z', last_error: null, last_event_count: 4, consecutive_failures: 0 };
  it('a failure keeps the last OK clock and counts up; success resets', () => {
    const f = nextSourceHealth(prev, { ok: false, error: 'HTTP 503', requests: 1 }, '2026-11-29T00:00:00Z');
    expect(f).toEqual({ ...prev, last_error: 'HTTP 503', consecutive_failures: 1 });
    expect(nextSourceHealth(f, { ok: true, requests: 1, result: { events: [], dropped_no_date: 0, excluded: 0 } }, '2026-11-30T00:00:00Z'))
      .toEqual({ last_ok_at: '2026-11-30T00:00:00Z', last_error: null, last_event_count: 0, consecutive_failures: 0 });
  });
  it('covered / stale / not_covered from the registry; 3 straight failures = stale, never "no events"', () => {
    const reg = [
      { state: 'VA', enabled: true, adapter: 'ecenterdirect', consecutive_failures: 0 },
      { state: 'MD', enabled: true, adapter: 'ecenterdirect', consecutive_failures: 3 },
      { state: 'TX', enabled: false, adapter: 'ical', consecutive_failures: 0 },
      { state: 'DC', enabled: true, adapter: 'static_page', consecutive_failures: 0 },
    ];
    expect(regionalFeedCoverage(['va', 'MD', 'TX', 'DC', 'AZ'], reg)).toEqual({ covered: ['VA', 'DC'], stale: ['MD'], not_covered: ['TX', 'AZ'] });
  });
});

describe('seed registry', () => {
  it('covers exactly the hand-kept catalog states, https only, feed present unless static, organizer pages match the catalog', () => {
    const states = [...new Set(SOURCES.map((s) => s.state))].sort();
    expect(states).toEqual([...(catalog as { covered_states: string[] }).covered_states].sort());
    for (const s of SOURCES) {
      expect(s.organizer_url, s.id).toMatch(/^https:\/\//);
      if (s.adapter === 'static_page') expect(s.feed_url, s.id).toBeNull();
      else expect(s.feed_url, s.id).toMatch(/^https:\/\//);
    }
    const catalogUrls = new Set((catalog as { rows: Array<{ url: string }> }).rows.map((r) => r.url));
    for (const s of SOURCES) expect(catalogUrls.has(s.organizer_url), s.id).toBe(true);
  });
  it('the migration allows exactly the adapters and kinds the code knows', () => {
    const sql = readFileSync(join(process.cwd(), 'supabase/migrations/20261129_regional_events.sql'), 'utf8');
    expect(sql).toMatch(/adapter IN \('ecenterdirect', 'tribe_rest', 'ical', 'static_page'\)/);
    expect(sql).toMatch(/kind IN \('apex', 'matchmaker', 'industry_day', 'conference'\)/);
    expect(sql).toMatch(/event_date\s+date NOT NULL/);
    const code = sql.split('\n').filter((l) => !l.trim().startsWith('--')).join('\n');
    expect(code).not.toMatch(/^\s*(DROP|DELETE|TRUNCATE|UPDATE|INSERT)\b/im); // additive DDL only, no data written
    // Server-only: RLS on AND the Supabase default client grants revoked (verify-migration's strict privilege check).
    for (const t of ['regional_event_sources', 'regional_events']) expect(code).toMatch(new RegExp(`ALTER TABLE ${t} ENABLE ROW LEVEL SECURITY;`));
    expect(code).toMatch(/REVOKE ALL ON regional_event_sources, regional_events FROM PUBLIC, anon, authenticated;/);
    expect(code).toMatch(/GRANT SELECT, INSERT, UPDATE, DELETE ON regional_event_sources, regional_events TO service_role;/);
  });
});
