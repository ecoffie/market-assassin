// @vitest-environment jsdom
/**
 * The app's award drawer shows a DoD-announced award that the award copy does not hold, labelled
 * "Announced by DoD; not in our copy of the award record". An award it does not hold reads "Not in the copy as of
 * <date>", never a "no record" zero; a stored one is dated.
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
const LABEL = 'Announced by DoD; not in our copy of the award record';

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

  it('an award not in the copy: shows the route\'s dated sentence, not "no record"', async () => {
    const error = 'Not in the copy as of 2026-12-08. Announced Defense awards could not be checked right now.';
    reply(404, { success: false, not_in_copy: true, as_of: '2026-12-08', announced_check: 'unavailable', error });
    act(() => root.render(<AwardDetailDrawer piid="SP470126D0035" email="u@example.com" />));
    await flush();
    expect(host.querySelector('[data-testid="award-not-in-copy"]')?.textContent).toContain(error);
  });

  it('a stored award: dated, names the holder, and shows no $0 for a field the row does not hold', async () => {
    const detail = { obligated: null, ceiling: 0, ceilingSource: 'not_reported', parentIdvId: null, parentIdvPiid: null, popStart: '2023-09-01', popEnd: '2027-08-31', popPotentialEnd: '2027-08-31', recipientName: 'CITADEL FEDERAL SOLUTIONS LLC', recipientCity: '', recipientState: '', recipientCongressionalDistrict: '', naicsDescription: '', pscDescription: '', fundingAccount: null, usaSpendingUrl: '' };
    reply(200, { success: true, detail, as_of: '2026-12-08T09:20:00+00:00', copy_note: 'Another award may share the number.' });
    act(() => root.render(<AwardDetailDrawer piid="36C24823P1623" email="u@example.com" />));
    await flush();
    expect(host.querySelector('[data-testid="award-as-of"]')?.textContent).toBe('As of 2026-12-08. Another award may share the number.');
    expect(host.textContent).toContain('CITADEL FEDERAL SOLUTIONS LLC');
    expect(host.textContent).not.toMatch(/\$0|USASpending couldn/);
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
