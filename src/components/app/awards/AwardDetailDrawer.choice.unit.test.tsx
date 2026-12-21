// @vitest-environment jsdom
/**
 * Reviewer B on #3471: a choice made for one shared contract number never carries over to another PIID on a mounted
 * drawer, and an upstream outage (503) reads as "couldn't be reached", not "not on file".
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
const authedFetch = vi.hoisted(() => vi.fn());
vi.mock('@/components/app/authHeaders', () => ({ authedFetch }));

import AwardDetailDrawer from './AwardDetailDrawer';

const candidate = (id: string, recipient: string) => ({
  generatedId: id, piid: 'SHARED1', parentPiid: `PARENT-${id}`, recipient, recipientUei: null,
  awardingAgency: 'Department of Health and Human Services', awardingSubAgency: 'National Institutes of Health',
  description: null, startDate: null, endDate: null, amount: null,
});
const choice = { success: false, ambiguous: true, capped: false, piid_matches: 2, candidates_total: 2, candidates: [candidate('CONT_A', 'ALPHA CO'), candidate('CONT_B', 'BETA CO')] };

let root: Root;
let host: HTMLDivElement;
beforeEach(() => { authedFetch.mockReset(); host = document.createElement('div'); document.body.appendChild(host); root = createRoot(host); });
afterEach(() => { act(() => root.unmount()); host.remove(); });
const flush = async () => { for (let i = 0; i < 4; i++) await act(async () => { await new Promise((r) => setTimeout(r, 0)); }); };
const urls = () => authedFetch.mock.calls.map((c) => String(c[0]));

describe('AwardDetailDrawer — shared contract numbers', () => {
  it('a choice made for one PIID does not carry over when the drawer is given another PIID', async () => {
    authedFetch.mockImplementation(async (url: string) => (String(url).includes('id=CONT_A')
      ? { status: 200, json: async () => ({ success: false, error: 'x' }) }
      : { status: 409, json: async () => choice }));
    act(() => root.render(<AwardDetailDrawer piid="SHARED1" email="u@example.com" />));
    await flush();
    const button = [...host.querySelectorAll('button')].find((b) => b.textContent?.includes('ALPHA CO'));
    expect(button).toBeTruthy();
    act(() => { button!.click(); });
    await flush();
    expect(urls().some((u) => u.includes('id=CONT_A'))).toBe(true);

    authedFetch.mockClear();
    act(() => root.render(<AwardDetailDrawer piid="OTHER2" email="u@example.com" />));
    await flush();
    // The new PIID is looked up by its own number, never by the award chosen for SHARED1.
    expect(urls()[0]).toContain('piid=OTHER2');
    expect(urls().some((u) => u.includes('CONT_A'))).toBe(false);
  });

  it('a 503 from the route reads "couldn\'t be reached", with a retry, not "not on file"', async () => {
    authedFetch.mockResolvedValue({ status: 503, json: async () => ({ success: false, unavailable: true, error: 'USASpending could not be reached. Try again.' }) });
    act(() => root.render(<AwardDetailDrawer awardId="CONT_X" email="u@example.com" />));
    await flush();
    expect(host.querySelector('[data-testid="award-detail-unavailable"]')?.textContent).toContain('couldn’t be reached');
    expect(host.textContent).not.toContain('isn’t on file');
  });
});

describe('AwardCandidateChooser is honest about hidden candidates (Codex on #3471)', () => {
  it('says how many are shown when the list is shorter than the total', async () => {
    const { default: AwardCandidateChooser } = await import('./AwardCandidateChooser');
    act(() => root.render(<AwardCandidateChooser piid="SHARED1" choice={{ ...choice, candidates_total: 3 }} onChoose={() => {}} />));
    expect(host.querySelector('[data-testid="award-candidate-chooser"]')?.textContent).toContain('Showing 2 of 3');
  });
  it('says nothing extra when every candidate is listed', async () => {
    const { default: AwardCandidateChooser } = await import('./AwardCandidateChooser');
    act(() => root.render(<AwardCandidateChooser piid="SHARED1" choice={choice} onChoose={() => {}} />));
    expect(host.querySelector('[data-testid="award-candidate-chooser"]')?.textContent).not.toContain('Showing');
  });
});
