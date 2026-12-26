/**
 * Sibling unit tests for `scanAgencyScopedStats` (`src/lib/mi-dashboard/agency-stats.ts`).
 * Exercises every branch: empty table, urgent/non-urgent counts, null department/notice_type,
 * error propagation, exactTotal exhaustion across >25,000 excluded rows, null exactTotal
 * partial-page exhaustion, and safety-ceiling truncation detection.
 */
import { describe, it, expect } from 'vitest';
import { scanAgencyScopedStats, type StatsScanRow } from './agency-stats';

const URGENT_ISO = new Date(Date.now() + 2 * 24 * 60 * 60 * 1000).toISOString();
const LATER_ISO = new Date(Date.now() + 20 * 24 * 60 * 60 * 1000).toISOString();
const SEVEN_DAYS_ISO = new Date(Date.now() + 7 * 24 * 60 * 60 * 1000).toISOString();

describe('scanAgencyScopedStats', () => {
  it('handles empty result set cleanly', async () => {
    const res = await scanAgencyScopedStats({
      sevenDaysFromNowIso: SEVEN_DAYS_ISO,
      matchesAgency: () => true,
      fetchPage: async () => ({ rows: [], exactTotal: 0 }),
    });
    expect(res).toEqual({
      complete: true,
      truncated: false,
      scannedRows: 0,
      totalActive: 0,
      urgentCount: 0,
      typeCounts: {},
      agencyCounts: {},
    });
  });

  it('propagates query errors instead of returning partial or zero stats', async () => {
    await expect(
      scanAgencyScopedStats({
        sevenDaysFromNowIso: SEVEN_DAYS_ISO,
        matchesAgency: () => true,
        fetchPage: async () => ({ rows: [], error: new Error('statement timeout') }),
      }),
    ).rejects.toThrow('statement timeout');
  });

  it('aggregates urgent/non-urgent, notice_type, and null department when exactTotal is null (partial-page exhaustion)', async () => {
    const rows: StatsScanRow[] = [
      { department: 'DEPT OF DEFENSE', sub_tier: 'DEPT OF THE NAVY', notice_type: 'Solicitation', response_deadline: URGENT_ISO },
      { department: 'GENERAL SERVICES ADMINISTRATION', sub_tier: null, notice_type: 'Solicitation', response_deadline: URGENT_ISO },
      { department: null, sub_tier: 'NIH', notice_type: null, response_deadline: LATER_ISO },
    ];
    const res = await scanAgencyScopedStats({
      sevenDaysFromNowIso: SEVEN_DAYS_ISO,
      matchesAgency: (d) => d !== 'DEPT OF DEFENSE',
      pageSize: 10,
      fetchPage: async () => ({ rows, exactTotal: null }),
    });
    expect(res.complete).toBe(true);
    if (res.complete) {
      expect(res.totalActive).toBe(2);
      expect(res.urgentCount).toBe(1);
      expect(res.typeCounts).toEqual({ Solicitation: 1 });
      expect(res.agencyCounts).toEqual({
        'GENERAL SERVICES ADMINISTRATION': 1,
        Unknown: 1,
      });
    }
  });

  it('scans past 25,000 excluded rows to exhaustion when exactTotal is known and finds trailing match', async () => {
    const total = 25_001;
    const dod: StatsScanRow = {
      department: 'DEPT OF DEFENSE',
      sub_tier: 'DEPT OF THE ARMY',
      notice_type: 'Solicitation',
      response_deadline: LATER_ISO,
    };
    const nasa: StatsScanRow = {
      department: 'NATIONAL AERONAUTICS AND SPACE ADMINISTRATION',
      sub_tier: null,
      notice_type: 'Sources Sought',
      response_deadline: URGENT_ISO,
    };
    const res = await scanAgencyScopedStats({
      sevenDaysFromNowIso: SEVEN_DAYS_ISO,
      matchesAgency: (d) => d === 'NATIONAL AERONAUTICS AND SPACE ADMINISTRATION',
      fetchPage: async (from, to, includeExactCount) => {
        const end = Math.min(to + 1, total);
        const page: StatsScanRow[] = [];
        for (let i = from; i < end; i++) page.push(i === total - 1 ? nasa : dod);
        return { rows: page, exactTotal: includeExactCount ? total : null };
      },
    });
    expect(res.complete).toBe(true);
    expect(res.truncated).toBe(false);
    if (res.complete) {
      expect(res.scannedRows).toBe(total);
      expect(res.totalActive).toBe(1);
      expect(res.urgentCount).toBe(1);
      expect(res.typeCounts).toEqual({ 'Sources Sought': 1 });
      expect(res.agencyCounts).toEqual({
        'NATIONAL AERONAUTICS AND SPACE ADMINISTRATION': 1,
      });
    }
  });

  it('returns truncated:true instead of a false zero when safety ceiling is hit before exhaustion', async () => {
    const dod: StatsScanRow = {
      department: 'DEPT OF DEFENSE',
      sub_tier: null,
      notice_type: 'Solicitation',
      response_deadline: LATER_ISO,
    };
    const nasa: StatsScanRow = {
      department: 'NATIONAL AERONAUTICS AND SPACE ADMINISTRATION',
      sub_tier: null,
      notice_type: 'Solicitation',
      response_deadline: LATER_ISO,
    };
    const corpus = [dod, dod, dod, dod, nasa];
    const res = await scanAgencyScopedStats({
      sevenDaysFromNowIso: SEVEN_DAYS_ISO,
      matchesAgency: (d) => d === 'NATIONAL AERONAUTICS AND SPACE ADMINISTRATION',
      pageSize: 2,
      maxScanRows: 4,
      fetchPage: async (from, to, includeExactCount) => ({
        rows: corpus.slice(from, to + 1),
        exactTotal: includeExactCount ? corpus.length : null,
      }),
    });
    expect(res).toEqual({
      complete: false,
      truncated: true,
      scannedRows: 4,
      exactTotal: 5,
    });
  });
});
