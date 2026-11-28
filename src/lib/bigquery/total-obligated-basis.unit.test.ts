/**
 * D2 (Agent 4, 2026-11-28): teaming totals did not match USAspending (LIM $20.57M vs $19.07M, Summit $24.7M vs $7.9M)
 * and the tool never said what its total covered. Every path now states window + scope.
 */
import { describe, it, expect, vi } from 'vitest';
import { totalObligatedBasis } from './recipients';
import { awardRowStatus } from '@/lib/usaspending/award-status';
import { mapAwardRow } from '@/lib/usaspending/awards-search';

describe('totalObligatedBasis — one sentence per query path', () => {
  it('no-NAICS path is COMPANY-WIDE, all years, all NAICS', () => {
    expect(totalObligatedBasis({ source: 'recipients' })).toMatch(/COMPANY-WIDE.*ALL fiscal years and ALL NAICS/);
  });
  it('NAICS paths are all years under that NAICS, not company-wide', () => {
    expect(totalObligatedBasis({ source: 'players_canonical' }, { naics: '541512' })).toMatch(/ALL fiscal years.*NAICS 541512 only.*Not company-wide/);
    expect(totalObligatedBasis({ source: 'top50_rollup' }, { naics: '561720' })).toMatch(/top-50 rollup/);
  });
  it('agency path states the fiscal-year window and that it is NET of deobligations', () => {
    expect(totalObligatedBasis({ source: 'awards_scan' }, { agency: 'Department of Veterans Affairs', minFy: 2024, maxFy: 2026, state: 'GA' }))
      .toMatch(/Net obligations \(deobligations included\) on contract awards only \(IDV-level obligations excluded\), each transaction counted once, federal FY2024–FY2026, on awards from Department of Veterans Affairs to firms in GA/);
  });
  it('an unknown source never claims a window', () => {
    expect(totalObligatedBasis({ source: 'x' })).toMatch(/window not stated/);
  });
});

describe('awardRowStatus — a holder is current only while its own award runs (Del Sur SDAC JV ended 2024-08-31)', () => {
  const NOW = new Date('2026-11-28T15:00:00Z');
  it('ended / current / not_started / unknown', () => {
    expect(awardRowStatus('2019-09-01', '2024-08-31', NOW)).toBe('ended');
    expect(awardRowStatus('2025-01-01', '2026-11-28', NOW)).toBe('current'); // end date inclusive
    expect(awardRowStatus('2027-01-01', '2028-01-01', NOW)).toBe('not_started');
    expect(awardRowStatus(null, null, NOW)).toBe('unknown');
  });
  it('award-search rows carry award_status', () => {
    vi.useFakeTimers(); vi.setSystemTime(NOW);
    try {
      expect(mapAwardRow({ 'Award ID': 'X1', 'Start Date': '2019-09-01', 'End Date': '2024-08-31' }).award_status).toBe('ended');
      expect(mapAwardRow({ 'Award ID': 'X2' }).award_status).toBe('unknown');
    } finally { vi.useRealTimers(); }
  });
});
