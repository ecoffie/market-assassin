// @vitest-environment jsdom
/**
 * The app's award drawer shows a DoD-announced award that USASpending has not published yet, labelled
 * "Announced by DoD; not yet in the federal award record", and says plainly when the announcements could not be checked.
 * Never a "no record" zero.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
const authedFetch = vi.hoisted(() => vi.fn());
vi.mock('@/components/app/authHeaders', () => ({ authedFetch }));

import AwardDetailDrawer from './AwardDetailDrawer';

const award = {
  contract_number: 'SP4701-26-D-0035', contract_numbers: ['SP4701-26-D-0035'],
  contractors: [{ name: 'SAP National Security Services', location: null, small_business: false }],
  multiple_award: false, announced_amount_usd: 903000000, shared_ceiling_usd: null, announcement_date: '2026-09-30',
  component: 'DEFENSE LOGISTICS AGENCY', contracting_activity: 'Defense Logistics Agency Information Operations', action: 'award',
  modification_number: null, description: 'cloud services', work_locations: null, completion_date: '2027-09-29', competed: false,
  offers_received: null, obligated_at_award_usd: null, parse_status: 'parsed',
};
const LABEL = 'Announced by DoD; not yet in the federal award record';

let root: Root;
let host: HTMLDivElement;
beforeEach(() => { vi.useFakeTimers({ toFake: ['Date'] }); vi.setSystemTime(new Date('2026-12-11T15:00:00Z')); authedFetch.mockReset(); host = document.createElement('div'); document.body.appendChild(host); root = createRoot(host); });
afterEach(() => { act(() => root.unmount()); host.remove(); vi.useRealTimers(); });
const flush = async () => { for (let i = 0; i < 4; i++) await act(async () => { await new Promise((r) => setTimeout(r, 0)); }); };
const reply = (status: number, body: unknown) => authedFetch.mockResolvedValue({ status, json: async () => body });

describe('AwardDetailDrawer — announced awards', () => {
  it('asks for announced awards on a PIID lookup and shows the announced award with its label', async () => {
    reply(200, { success: true, detail: null, announced: { award, related: [], result_state: 'results', incomplete_reason: null, label: LABEL } });
    act(() => root.render(<AwardDetailDrawer piid="SP470126D0035" email="u@example.com" />));
    await flush();
    expect(String(authedFetch.mock.calls[0][0])).toContain('piid=SP470126D0035&announced=1');
    expect(host.querySelector('[data-testid="award-announced-label"]')?.textContent).toBe(LABEL);
    expect(host.textContent).toContain('SAP National Security Services');
    expect(host.textContent).toContain('$903,000,000');
    expect(host.textContent).toContain('Defense Logistics Agency Information Operations');
    expect(host.textContent).toContain('not money obligated');
  });

  it('a multiple-award row shows one shared ceiling', async () => {
    reply(200, { success: true, detail: null, announced: { award: { ...award, multiple_award: true, announced_amount_usd: null, shared_ceiling_usd: 15000000000, contractors: [{ name: 'Alpha Co' }, { name: 'Beta Co' }] }, related: [], result_state: 'results', incomplete_reason: null, label: LABEL } });
    act(() => root.render(<AwardDetailDrawer piid="FA8903-27-D-0002" email="u@example.com" />));
    await flush();
    expect(host.textContent).toContain('Shared ceiling');
    expect(host.textContent).toContain('$15,000,000,000');
    expect(host.textContent).toContain('Alpha Co; Beta Co');
  });

  it('modification only: says only related actions are on file, no award amount', async () => {
    reply(200, { success: true, detail: null, announced: { award: null, related: [{ ...award, action: 'modification' }], result_state: 'partial', incomplete_reason: 'No award record or announced award for this contract number; only announced modifications or orders referencing it were found.', label: LABEL } });
    act(() => root.render(<AwardDetailDrawer piid="N00024-21-C-5100" email="u@example.com" />));
    await flush();
    expect(host.querySelector('[data-testid="award-announced-partial"]')?.textContent).toContain('only announced modifications or orders');
    expect(host.textContent).not.toContain('$903,000,000');
  });

  it('announcements could not be checked: says so, not "no record"', async () => {
    reply(404, { success: false, announced_check: 'unavailable', error: 'x' });
    act(() => root.render(<AwardDetailDrawer piid="SP470126D0035" email="u@example.com" />));
    await flush();
    expect(host.querySelector('[data-testid="award-announced-unchecked"]')?.textContent).toContain('couldn’t be checked right now');
  });

  it('an award id lookup does not ask for announcements', async () => {
    reply(404, { success: false });
    act(() => root.render(<AwardDetailDrawer awardId="CONT_AWD_X" email="u@example.com" />));
    await flush();
    expect(String(authedFetch.mock.calls[0][0])).not.toContain('announced=1');
  });

  it('an announced-only lookup shows unmatched corrections too (Codex P2)', async () => {
    const unmatched = [{ announced_on: '2025-10-29', text: 'CORRECTION: ... The correct amount is $50,000,000.', correct_contract_number: null, replaced_contract_number: null }];
    reply(200, { success: true, detail: null, announced: { award: null, related: [], result_state: 'partial', incomplete_reason: 'Only announced modifications.', label: LABEL, unmatched_corrections: unmatched } });
    act(() => root.render(<AwardDetailDrawer piid="SPE60227D0456" email="u@example.com" />));
    await flush();
    expect(host.querySelector('[data-testid="award-announcement-unmatched-corrections"]')?.textContent).toMatch(/DoD correction, 2025-10-29/);
  });

  it('announced-only shared list shows each award\'s attached correction (Codex P2)', async () => {
    const corr = [{ announced_on: '2025-10-29', text: 'CORRECTION: ... The correct amount is $50,000,000.', correct_contract_number: null, replaced_contract_number: null }];
    reply(200, { success: true, detail: null, announced: { award: null, related: [], result_state: 'partial', incomplete_reason: 'shared', label: LABEL,
      shared: [{ description: 'award A', announcement_date: '2025-10-23', corrections: corr, contractors: [] }, { description: 'award B', announcement_date: '2025-10-24', contractors: [] }] } });
    act(() => root.render(<AwardDetailDrawer piid="SPE60227D0456" email="u@example.com" />));
    await flush();
    const shared = host.querySelector('[data-testid="award-announced-shared"]');
    expect(shared?.textContent).toMatch(/DoD correction, 2025-10-29/);
  });

  it('announced-only: a correction attached to a related modification is shown (Codex P2)', async () => {
    const corr = [{ announced_on: '2025-11-03', text: 'CORRECTION: ... The correct amount is $15,000,000.', correct_contract_number: null, replaced_contract_number: null }];
    reply(200, { success: true, detail: null, announced: { award: null, related: [{ ...award, description: 'modification P00004', action: 'modification', corrections: corr }], result_state: 'partial', incomplete_reason: 'Only announced modifications.', label: LABEL } });
    act(() => root.render(<AwardDetailDrawer piid="N00024-21-C-5100" email="u@example.com" />));
    await flush();
    const box = host.querySelector('[data-testid="award-announcement-related-corrections"]');
    expect(box?.textContent).toContain('modification P00004');
    expect(box?.textContent).toMatch(/DoD correction, 2025-11-03: .*correct amount is \$15,000,000/);
  });
});
