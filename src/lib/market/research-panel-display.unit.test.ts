import { describe, it, expect } from 'vitest';
import {
  agenciesToReviewDisplay,
  agencySearchKey,
  statusForSearch,
  formatKnownCount,
  fpdsEmptyCardMessage,
  knownCount,
  teamingEmptyMessage,
} from './research-panel-display';

describe('knownCount — absent is not zero', () => {
  it('a report section the server did not include renders as unknown, not 0', () => {
    // Free report / no-session request: primeContractor + idvContracts both absent.
    expect(knownCount(undefined, undefined)).toBeNull();
    expect(formatKnownCount(knownCount(undefined, undefined))).toBe('—');
  });
  it('keeps the old a || b precedence for real numbers', () => {
    expect(knownCount(25, 7)).toBe(25);
    expect(knownCount(0, 7)).toBe(7);
    expect(knownCount(undefined, 20)).toBe(20);
  });
  it('a reported zero is a real zero', () => {
    expect(knownCount(0, undefined)).toBe(0);
    expect(formatKnownCount(knownCount(0, 0))).toBe('0');
  });
});

describe('agenciesToReviewDisplay — never "…" forever', () => {
  const base = { sportKeywordActive: true, tmrRowCount: 0, tmrRowsKey: 'search-B' as string | null, searchKey: 'search-B', tableMounted: true, fallbackCount: 0 };
  it('waits while the authoritative fetch is in flight or about to start', () => {
    expect(agenciesToReviewDisplay({ ...base, status: 'loading' })).toBe('…');
    expect(agenciesToReviewDisplay({ ...base, status: 'idle' })).toBe('…');
  });
  it('a failed, impossible or abandoned fetch in Sport keyword mode is unknown, not a spinner', () => {
    expect(agenciesToReviewDisplay({ ...base, status: 'error' })).toBe('—');
    expect(agenciesToReviewDisplay({ ...base, status: 'skipped' })).toBe('—');
    expect(agenciesToReviewDisplay({ ...base, status: 'interrupted' })).toBe('—');
  });
  it('a settled EMPTY keyword search is 0, never the unrelated fallback count', () => {
    expect(agenciesToReviewDisplay({ ...base, status: 'ok', fallbackCount: 41 })).toBe('0');
  });
  it('with no table on screen nothing will start, so idle is unknown (Reports view)', () => {
    expect(agenciesToReviewDisplay({ ...base, status: 'idle', tableMounted: false })).toBe('—');
  });
  it('a settled result with rows shows the count', () => {
    expect(agenciesToReviewDisplay({ ...base, status: 'ok', tmrRowCount: 86, fallbackCount: 41 })).toBe('41');
  });
  it('outside Sport keyword mode the fallback chain still applies once not loading', () => {
    expect(agenciesToReviewDisplay({ ...base, status: 'error', sportKeywordActive: false, fallbackCount: 7 })).toBe('7');
  });
});

describe('agenciesToReviewDisplay — a count only ever comes from the CURRENT search', () => {
  // Search A returned 86 rows; the keyword changed to B and the user switched to
  // Reports before B settled, so B is interrupted while tmrRows still holds A's rows.
  const stale = { sportKeywordActive: true, tmrRowCount: 86, tmrRowsKey: 'search-A', searchKey: 'search-B', tableMounted: false, fallbackCount: 41 };
  it("the previous market's rows are not shown for the new search", () => {
    expect(agenciesToReviewDisplay({ ...stale, status: 'interrupted' })).toBe('—');
    expect(agenciesToReviewDisplay({ ...stale, status: 'idle' })).toBe('—');
    expect(agenciesToReviewDisplay({ ...stale, status: 'loading' })).toBe('…');
  });
  it('rows from the current search do count', () => {
    expect(agenciesToReviewDisplay({ ...stale, tmrRowsKey: 'search-B', status: 'ok' })).toBe('41');
  });
});

describe('statusForSearch — an outcome belongs to one search', () => {
  const a = agencySearchKey(['u@x.com', '484230', 'trucking']);
  const b = agencySearchKey(['u@x.com', '484230', 'hauling']);
  it('applies to the same search, survives a view switch (it is just state)', () => {
    expect(statusForSearch({ key: a, status: 'error' }, a)).toBe('error');
  });
  it('is not applied to a different search', () => {
    expect(statusForSearch({ key: a, status: 'error' }, b)).toBe('idle');
    expect(statusForSearch(null, a)).toBe('idle');
  });
});

describe('empty-state copy distinguishes failure / not-included from no data', () => {
  it('FPDS card', () => {
    expect(fpdsEmptyCardMessage(true)).not.toMatch(/No data/);
    expect(fpdsEmptyCardMessage(true)).toMatch(/failed/);
    // The page Refresh does not re-run the leaderboards; the card carries its own Retry.
    expect(fpdsEmptyCardMessage(true)).not.toMatch(/Refresh/);
    expect(fpdsEmptyCardMessage(false)).toBe('No data for this NAICS + filter.');
  });
  it('Teaming card', () => {
    expect(teamingEmptyMessage(false)).toMatch(/not included/);
    expect(teamingEmptyMessage(true)).toMatch(/Build the report/);
  });
});

describe('stateSetKey (2026-12-05)', () => {
  it('is order-, case- and duplicate-insensitive, and empty for no states', async () => {
    const { stateSetKey } = await import('./research-panel-display');
    expect(stateSetKey(['ga', 'FL', ' fl '])).toBe('FL,GA');
    expect(stateSetKey(['FL', 'GA'])).toBe(stateSetKey(['GA', 'FL']));
    expect(stateSetKey([])).toBe('');
    expect(stateSetKey(undefined)).toBe('');
    expect(stateSetKey(['FL'])).not.toBe(stateSetKey(['GA']));
  });
});
