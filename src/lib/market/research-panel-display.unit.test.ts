import { describe, it, expect } from 'vitest';
import {
  agenciesToReviewDisplay,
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
  const base = { sportKeywordActive: true, tmrRowCount: 0, fallbackCount: 0 };
  it('waits while the authoritative fetch is in flight or about to start', () => {
    expect(agenciesToReviewDisplay({ ...base, status: 'loading' })).toBe('…');
    expect(agenciesToReviewDisplay({ ...base, status: 'idle' })).toBe('…');
  });
  it('a failed or impossible fetch in Sport keyword mode is unknown, not a spinner', () => {
    expect(agenciesToReviewDisplay({ ...base, status: 'error' })).toBe('—');
    expect(agenciesToReviewDisplay({ ...base, status: 'skipped' })).toBe('—');
  });
  it('a settled result shows the count', () => {
    expect(agenciesToReviewDisplay({ ...base, status: 'ok', tmrRowCount: 86, fallbackCount: 41 })).toBe('41');
    expect(agenciesToReviewDisplay({ ...base, status: 'ok' })).toBe('0');
  });
  it('outside Sport keyword mode the fallback chain still applies once not loading', () => {
    expect(agenciesToReviewDisplay({ status: 'error', sportKeywordActive: false, tmrRowCount: 0, fallbackCount: 7 })).toBe('7');
  });
});

describe('empty-state copy distinguishes failure / not-included from no data', () => {
  it('FPDS card', () => {
    expect(fpdsEmptyCardMessage(true)).not.toMatch(/No data/);
    expect(fpdsEmptyCardMessage(true)).toMatch(/failed/);
    expect(fpdsEmptyCardMessage(false)).toBe('No data for this NAICS + filter.');
  });
  it('Teaming card', () => {
    expect(teamingEmptyMessage(false)).toMatch(/not included/);
    expect(teamingEmptyMessage(true)).toMatch(/Build the report/);
  });
});
