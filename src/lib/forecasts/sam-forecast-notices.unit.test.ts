import { describe, it, expect } from 'vitest';
import { FORECAST_NOTICE_TITLE, groupForecastNotices, type SamNoticeRow } from './sam-forecast-notices';

const row = (p: Partial<SamNoticeRow>): SamNoticeRow => ({
  notice_id: 'n', title: '', department: 'DEPT OF DEFENSE', sub_tier: null, office: null, posted_date: '2025-01-01', active: true, attachments: [], ...p,
});

describe('FORECAST_NOTICE_TITLE', () => {
  it.each([
    'USTRANSCOM Procurement Forecast FY27-FY28 Quarter 3 Rev1',
    'DCSA FY27 Procurement Forecast',
    "Millennium Challenge Corporation's (MCC) FY 2027 Business Forecast",
    'FY27 WTOPGA Notice - 374 CONS Annual Forecast',
    'NAVSEA Long Range Acquisition Estimate (LRAE)',
    'Forecast of Contracting Opportunities FY2027',
  ])('matches a forecast document: %s', (t) => expect(FORECAST_NOTICE_TITLE.test(t)).toBe(true));
  it.each([
    'Solicitation Notice: Environmental and Ship Motion Forecasting Follow-On (ESMF FO)',
    'Weather forecast support services',
    'DHS APFS Transition, Effective October 30, 2026',
  ])('ignores a solicitation for forecasting work or an unrelated notice: %s', (t) => expect(FORECAST_NOTICE_TITLE.test(t)).toBe(false));
});

describe('groupForecastNotices', () => {
  const rows: SamNoticeRow[] = [
    row({ notice_id: 'a', title: 'USTRANSCOM Procurement Forecast FY27-FY28 Quarter 3', sub_tier: 'US TRANSPORTATION COMMAND (USTRANSCOM)', posted_date: '2025-05-01', attachments: ['https://sam.gov/x'] }),
    row({ notice_id: 'b', title: 'USTRANSCOM Procurement Forecast FY27-FY28 Quarter 3 Rev1', sub_tier: 'US TRANSPORTATION COMMAND (USTRANSCOM)', posted_date: '2025-06-01', attachments: [{ url: 'https://sam.gov/y' }] }),
    row({ notice_id: 'c', title: 'Navy Long Range Acquisition Estimate', sub_tier: 'DEPT OF THE NAVY', attachments: [{ _no_attachments: true }] }),
    row({ notice_id: 'd', title: 'Ship Motion Forecasting', sub_tier: 'DEPT OF THE NAVY' }),
    row({ notice_id: 'e', title: 'MCC FY 2027 Business Forecast', department: 'MILLENNIUM CHALLENGE CORPORATION', sub_tier: null }),
  ];
  const cov = (a: string) => (/NAVY/.test(a) ? 'ok' : 'unestablished');
  const g = groupForecastNotices(rows, cov);
  it('groups by publisher (sub_tier, else department) and drops non-forecast titles', () => {
    expect(g.map((x) => x.publisher)).toEqual(['US TRANSPORTATION COMMAND (USTRANSCOM)', 'MILLENNIUM CHALLENGE CORPORATION', 'DEPT OF THE NAVY']);
    expect(g.find((x) => x.publisher === 'DEPT OF THE NAVY')!.notices.map((n) => n.noticeId)).toEqual(['c']);
  });
  it('lists gap publishers before covered ones, newest notice first', () => {
    expect(g[0].coverage).toBe('unestablished');
    expect(g[0].notices.map((n) => n.noticeId)).toEqual(['b', 'a']);
    expect(g[g.length - 1].coverage).toBe('ok');
  });
  it('counts real attachments only (the _no_attachments sentinel is not a file)', () => {
    expect(g[0].notices[0].attachments).toBe(1);
    expect(g.find((x) => x.publisher === 'DEPT OF THE NAVY')!.notices[0].attachments).toBe(0);
  });
});
