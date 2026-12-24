// @vitest-environment jsdom
/**
 * Warehouse backup (2019-12-24): when live USAspending does not answer, the drawer shows the holder, the amount and the
 * end date from Mindy's weekly copy with its load date. Fields the copy lacks (ceiling) are blank, never $0.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
const authedFetch = vi.hoisted(() => vi.fn());
vi.mock('@/components/app/authHeaders', () => ({ authedFetch }));

import AwardDetailDrawer from './AwardDetailDrawer';

const warehouse = {
  state: 'found',
  award: {
    awardId: 'CONT_AWD_77344421F0104_7300_47QTCK18D0040_4732', piid: '77344421F0104', recipientName: 'ACME FEDERAL LLC', recipientUei: null,
    obligated: 1500000, popStart: '2021-09-30', popEnd: '2027-09-29', lastActionDate: '2019-11-02',
    awardingAgency: 'Department of the Interior', awardingSubAgency: null, awardingOffice: null,
    naicsDescription: null, pscDescription: null, description: null,
  },
  loaded_at: '2019-12-21T06:00:00Z',
  one_award_per_number: true,
  not_in_copy: ['ceiling', 'parent_vehicle', 'potential_end_date'],
  label: 'USAspending didn’t answer. From Mindy’s weekly copy of USAspending, loaded Dec 21, 2019.',
  note: 'Mindy’s copy keeps one award per contract number (the one with the most obligated). If other awards share this number, they are not shown here.',
};

let root: Root;
let host: HTMLDivElement;
beforeEach(() => { authedFetch.mockReset(); host = document.createElement('div'); document.body.appendChild(host); root = createRoot(host); });
afterEach(() => { act(() => root.unmount()); host.remove(); });
const flush = async () => { for (let i = 0; i < 4; i++) await act(async () => { await new Promise((r) => setTimeout(r, 0)); }); };
const tid = (id: string) => host.querySelector(`[data-testid="${id}"]`)?.textContent ?? null;

describe('AwardDetailDrawer — warehouse backup on a 503', () => {
  it('shows holder, amount, end date and the load date; ceiling blank, never $0', async () => {
    authedFetch.mockResolvedValue({ status: 503, json: async () => ({ success: false, unavailable: true, error: 'x', warehouse }) });
    act(() => root.render(<AwardDetailDrawer piid="77344421F0104" email="u@example.com" />));
    await flush();
    expect(tid('award-warehouse-label')).toContain('loaded Dec 21, 2019');
    expect(tid('award-warehouse-holder')).toBe('ACME FEDERAL LLC');
    expect(tid('award-warehouse-amount')).toBe('$1,500,000.00');
    expect(tid('award-warehouse-end')).toBe('Sep 29, 2027');
    expect(tid('award-warehouse-note')).toMatch(/one award per contract number/);
    // Eric 2026-12-24: the copy's amount is obligated to date, never a live ceiling; the newest transaction is shown.
    expect(tid('award-warehouse-amount-label')).toBe('Obligated to date');
    expect(tid('award-warehouse-amount-caption')).toMatch(/not the ceiling/);
    expect(tid('award-warehouse-last-action')).toBe('Nov 2, 2019');
    expect(host.textContent).not.toMatch(/\bceiling\b[^.]*\$1,500,000/i);
    expect(host.textContent).not.toMatch(/not found|isn’t on file/i);
    expect(host.textContent).not.toContain('$0');
  });

  it('a missing newest-transaction date reads "not reported", never a made-up date', async () => {
    const w = { ...warehouse, award: { ...warehouse.award, lastActionDate: null } };
    authedFetch.mockResolvedValue({ status: 503, json: async () => ({ success: false, unavailable: true, error: 'x', warehouse: w }) });
    act(() => root.render(<AwardDetailDrawer piid="77344421F0104" email="u@example.com" />));
    await flush();
    expect(tid('award-warehouse-last-action')).toBe('not reported');
  });

  it('a missing amount reads "not reported", never $0', async () => {
    const w = { ...warehouse, award: { ...warehouse.award, obligated: null } };
    authedFetch.mockResolvedValue({ status: 503, json: async () => ({ success: false, unavailable: true, error: 'x', warehouse: w }) });
    act(() => root.render(<AwardDetailDrawer piid="77344421F0104" email="u@example.com" />));
    await flush();
    expect(tid('award-warehouse-amount')).toBe('not reported');
  });

  it('forwards ?usaspending=skip from the page to the API (the server honours it only on a Preview)', async () => {
    window.history.pushState({}, '', '/app?usaspending=skip');
    authedFetch.mockResolvedValue({ status: 503, json: async () => ({ success: false, unavailable: true, skipped_on_preview: true, warehouse }) });
    act(() => root.render(<AwardDetailDrawer piid="77344421F0104" email="u@example.com" />));
    await flush();
    window.history.pushState({}, '', '/');
    expect(authedFetch.mock.calls[0][0]).toBe('/api/app/award-detail?piid=77344421F0104&announced=1&usaspending=skip');
    expect(tid('award-warehouse-holder')).toBe('ACME FEDERAL LLC');
  });

  it('without a warehouse award a 503 still reads "couldn’t be reached", never not found', async () => {
    authedFetch.mockResolvedValue({ status: 503, json: async () => ({ success: false, unavailable: true, warehouse: { state: 'not_in_warehouse', loaded_at: null } }) });
    act(() => root.render(<AwardDetailDrawer piid="N0001926C0001" email="u@example.com" />));
    await flush();
    expect(host.querySelector('[data-testid="award-detail-unavailable"]')).toBeTruthy();
    expect(host.querySelector('[data-testid="award-warehouse"]')).toBeNull();
  });
});
