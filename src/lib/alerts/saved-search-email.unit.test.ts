/**
 * Guards the saved-search alert email (the live-card format). Asserts the pieces that carry meaning
 * or could mislead: set-aside mapping (never invent one), notice-type display, the ≤7-day urgency
 * pill, Due being date-ONLY (days-left lives only in the pill — no redundancy), posted-ago, agency
 * title-casing, and that every opportunity renders a card with its labeled fields + a link.
 */
import { describe, it, expect } from 'vitest';
import {
  buildEmail, agencyCase, SET_ASIDE_CHIP, noticeTypeLabel, postedAgo, syncedAgo, dateActivityChip,
} from './saved-search-email';

const soon = (days: number) => new Date(Date.now() + days * 86400000).toISOString();

describe('agencyCase', () => {
  it('title-cases a raw uppercase SAM agency, keeping of/and/the lowercase', () => {
    expect(agencyCase('DEPT OF DEFENSE')).toBe('Dept of Defense');
    expect(agencyCase('VETERANS AFFAIRS, DEPARTMENT OF')).toBe('Veterans Affairs, Department of');
  });
});

describe('SET_ASIDE_CHIP', () => {
  it('maps real SAM codes to short labels', () => {
    expect(SET_ASIDE_CHIP['8A']).toBe('8(a)');
    expect(SET_ASIDE_CHIP.SDVOSBC).toBe('SDVOSB');
    expect(SET_ASIDE_CHIP.WOSB).toBe('WOSB');
  });
});

describe('noticeTypeLabel', () => {
  it('displays the stored full label as-is (notice_type is NOT a code)', () => {
    expect(noticeTypeLabel('Solicitation')).toBe('Solicitation');
    expect(noticeTypeLabel('Sources Sought')).toBe('Sources Sought');
  });
  it('shortens the one long value to fit the chip', () => {
    expect(noticeTypeLabel('Combined Synopsis/Solicitation')).toBe('Combined Synopsis/Sol.');
  });
  it('empty → "" (no chip, never invented)', () => {
    expect(noticeTypeLabel('')).toBe('');
    expect(noticeTypeLabel(null)).toBe('');
  });
});

describe('postedAgo', () => {
  it('renders a relative posted string', () => {
    expect(postedAgo(soon(-1))).toBe('Posted 1 day ago');
    expect(postedAgo(soon(-3))).toBe('Posted 3 days ago');
    expect(postedAgo(soon(0))).toBe('Posted today');
  });
});

describe('syncedAgo', () => {
  it('renders a relative sync string — never "Posted"', () => {
    expect(syncedAgo(soon(-1))).toBe('Synced 1 day ago');
    expect(syncedAgo(soon(-3))).toBe('Synced 3 days ago');
    expect(syncedAgo(soon(0))).toBe('Synced today');
    expect(syncedAgo(soon(-1))).not.toMatch(/Posted/i);
  });
});

describe('dateActivityChip', () => {
  it('SAM cards keep Posted from a real posted_date', () => {
    expect(dateActivityChip({
      notice_type: 'Solicitation',
      posted_date: soon(-2),
    })).toBe('Posted 2 days ago');
  });

  it('Forecast cards use Synced from last_synced_at — never Posted', () => {
    const label = dateActivityChip({
      notice_type: 'Forecast · Q3 FY2026',
      posted_date: null,
      last_synced_at: soon(-2),
    });
    expect(label).toBe('Synced 2 days ago');
    expect(label).not.toMatch(/Posted/i);
  });

  it('Forecast with only synced_at also uses Synced', () => {
    expect(dateActivityChip({
      notice_type: 'Forecast',
      synced_at: soon(-1),
    })).toBe('Synced 1 day ago');
  });

  it('Forecast with neither posted nor synced omits the chip (no "Recently posted" lie)', () => {
    expect(dateActivityChip({
      notice_type: 'Forecast',
      posted_date: null,
      last_synced_at: null,
    })).toBeNull();
  });

  it('does not treat a Forecast sync clock as Posted even if posted_date is wrongly set', () => {
    // Defense in depth: notice_type wins — Forecast never calls postedAgo.
    const label = dateActivityChip({
      notice_type: 'Forecast · FY2027',
      posted_date: soon(-5),
      last_synced_at: soon(-2),
    });
    expect(label).toBe('Synced 2 days ago');
    expect(label).not.toMatch(/Posted/i);
  });
});

describe('buildEmail', () => {
  const opp = (over: Record<string, unknown> = {}) => ({
    title: 'Test Opportunity', department: 'DEPT OF DEFENSE', pop_state: 'FL', pop_city: 'jacksonville',
    naics_code: '541519', set_aside_code: '', notice_type: 'Solicitation', posted_date: soon(-2),
    response_deadline: soon(10), solicitation_number: 'ABC123', ui_link: 'https://getmindy.ai/opportunity-map', ...over,
  });

  it('subject counts the matches', () => {
    expect(buildEmail({ name: 'Cyber' }, [opp(), opp()]).subject).toBe('2 new matches in “Cyber”');
    expect(buildEmail({ name: 'Cyber' }, [opp()]).subject).toBe('1 new match in “Cyber”');
  });

  it('renders each opportunity with its grounded facts and a map deep-link', () => {
    // 2026-08-19: the labelled fact-cell card ("Set-aside"/"NAICS" as table cells) became an
    // editorial row — agency / title / meta / due. The CONTRACT is unchanged: every fact
    // still renders and the title still deep-links to the map. Assert facts, not markup.
    const { html } = buildEmail({ id: 's1', name: 'Cyber' }, [opp({ notice_id: 'abc123' })]);
    expect(html).toContain('NAICS 541519');
    expect(html).toContain('Full &amp; open');       // never a fabricated set-aside
    expect(html).toContain('Solicitation');
    expect(html).toContain('/opportunity-map?opp=abc123');
  });

  it('a ≤7-day deadline shows the red "N days left" pill; Due is date-ONLY (no redundant countdown)', () => {
    const urgent = buildEmail({ name: 'x' }, [opp({ response_deadline: soon(2) })]).html;
    expect(urgent).toContain('#e0322f');                  // live red used (pill + Due)
    expect(urgent).toContain('2 days left');              // countdown ONLY in the pill
    expect(urgent).not.toMatch(/· 2d/);                   // NOT appended to the Due value
    const calm = buildEmail({ name: 'x' }, [opp({ response_deadline: soon(20) })]).html;
    expect(calm).not.toMatch(/days left/);                // no pill when not urgent
  });

  it('no set_aside_code → "Full & open", never a fabricated set-aside', () => {
    const { html } = buildEmail({ name: 'x' }, [opp({ set_aside_code: '' })]);
    expect(html).toContain('Full &amp; open');
  });

  it('shows 3 opportunities as evidence and links the rest to the map', () => {
    // The MAP is the destination, not this email (Eric 2026-08-19). Three render as proof
    // that the watched market changed; working through matches is the map's job. Was 25.
    const many = Array.from({ length: 30 }, (_, i) => opp({ notice_id: `n${i}` }));
    const { html } = buildEmail({ id: 's1', name: 'Cyber' }, many);
    expect((html.match(/opportunity-map\?opp=/g) || []).length).toBe(3);
    expect(html).toContain('See this search on the map');
    // The link opens the WHOLE saved search, so it must not carry the new-only count.
    expect(html).not.toMatch(/See all \d+/);
  });

  it('high-volume Forecast summary (total > evidence): says the rows are EXAMPLES, not the complete set, in html AND text', () => {
    // Eric 2026-09-24: one summary email per completed interval — the COMPLETE count plus up to 3 examples, and the
    // reader must not mistake the 3 for everything that is new. `total` is the canonical Forecast engine's interval
    // count; the rendered rows are evidence only.
    const evidence = [opp({ notice_id: 'f1' }), opp({ notice_id: 'f2' }), opp({ notice_id: 'f3' })];
    const { subject, html, text } = buildEmail({ id: 's1', name: 'Cyber' }, evidence, [], { total: 1237 });
    expect(subject).toBe('1237 new matches in “Cyber”');
    expect((html.match(/opportunity-map\?opp=/g) || []).length).toBe(3);
    for (const body of [html, text]) {
      expect(body).toMatch(/3 examples/i);
      expect(body).toMatch(/not the complete set of 1,?237/i);
    }
    // Fewer than 3 examples still discloses, with the true number shown.
    const two = buildEmail({ id: 's1', name: 'Cyber' }, evidence.slice(0, 2), [], { total: 9 });
    expect(two.html).toMatch(/2 examples/i);
    expect(two.text).toMatch(/not the complete set of 9/i);
    // Everything is shown → no disclaimer (it would be false).
    expect(buildEmail({ name: 'x' }, evidence, [], { total: 3 }).html).not.toMatch(/examples/i);
    // Legacy callers (no total) are unchanged.
    expect(buildEmail({ id: 's1', name: 'Cyber' }, Array.from({ length: 30 }, () => opp())).html).not.toMatch(/examples/i);
  });

  it('text fallback lists each opp with agency/naics/set-aside/notice/due', () => {
    const { text } = buildEmail({ name: 'x' }, [opp({ set_aside_code: '8A', notice_type: 'Sources Sought' })]);
    expect(text).toContain('• Test Opportunity');
    expect(text).toContain('Dept of Defense');
    expect(text).toContain('NAICS 541519');
    expect(text).toContain('8(a)');
    expect(text).toContain('Sources Sought');
  });
});
