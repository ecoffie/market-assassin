// @vitest-environment jsdom
/** Outcome Loop step 1, customer side (PRD §8): wording, links, off-when-flag-off, suggestion never saves. */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { act } from 'react';
import { createRoot } from 'react-dom/client';

const fetchMock = vi.fn();
vi.mock('../authHeaders', () => ({ authedFetch: (...a: unknown[]) => fetchMock(...a) }));
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const P = '3f2504e0-4f89-41d3-9a0c-0305e82c3301';
const json = (status: number, body: unknown) => ({ ok: status < 300, status, json: async () => body });
const award = (over: Record<string, unknown> = {}) => ({ award_id: 'n1', recipient_name: 'Other Firm LLC', recipient_uei: 'ZZZZZZZZ9999', amount: 1250000, url: 'https://sam.gov/opp/n1/view', evidence_class: 'CONFIRMED', ...over });

async function mount(outcome: unknown, stage = 'tracking', status = 200) {
  fetchMock.mockReset();
  fetchMock.mockResolvedValue(json(status, status < 300 ? { success: true, outcome } : { success: false }));
  const { PursuitOutcomeBadge } = await import('./PursuitOutcomeBadge');
  const onSuggest = vi.fn();
  const el = document.createElement('div');
  document.body.appendChild(el);
  await act(async () => { createRoot(el).render(<PursuitOutcomeBadge email="pro@example.com" pursuitId={P} stage={stage} onSuggestStage={onSuggest} />); });
  await act(async () => {});
  return { el, onSuggest, text: () => el.textContent || '' };
}

describe('PursuitOutcomeBadge', () => {
  beforeEach(() => { document.body.innerHTML = ''; });

  it('asks for THIS pursuit only; renders nothing when the feature is off (404)', async () => {
    const t = await mount(null, 'tracking', 404);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(fetchMock.mock.calls[0]![0]).toBe(`/api/app/pursuit-outcome?email=pro%40example.com&pursuit_id=${P}`);
    expect(t.el.querySelector('[data-testid="pursuit-outcome"]')).toBeNull();
  });

  it('awarded_other names the firm, links the record, never says Lost, and offers no stage change', async () => {
    const t = await mount({ outcome: 'awarded_other', evidence_class: 'CONFIRMED', awards: [award()], reason: null, checked_at: '2026-11-29T12:00:00Z' });
    expect(t.el.querySelector('[data-testid="pursuit-outcome-headline"]')?.textContent).toBe('Awarded to Other Firm LLC');
    expect(t.el.querySelector('a')?.getAttribute('href')).toBe('https://sam.gov/opp/n1/view');
    expect(t.text()).not.toMatch(/lost/i);
    expect(t.el.querySelector('[data-testid="pursuit-outcome-suggest"]')).toBeNull();
    expect(t.text()).toMatch(/Checked 2026-11-29/);
  });

  it('won suggests "Mark as Won?" and the click only fills the Stage field (no request)', async () => {
    const t = await mount({ outcome: 'won', evidence_class: 'CONFIRMED', awards: [award({ recipient_name: 'Me Inc' })], reason: null, checked_at: '2026-11-29T12:00:00Z' });
    expect(t.el.querySelector('[data-testid="pursuit-outcome-headline"]')?.textContent).toBe('Awarded to you');
    const btn = t.el.querySelector('[data-testid="pursuit-outcome-suggest"]') as HTMLButtonElement;
    expect(btn.textContent).toBe('Mark as Won?');
    await act(async () => { btn.click(); });
    expect(t.onSuggest).toHaveBeenCalledWith('won');
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('lost (Submitted) suggests "Mark as Lost?"; no_award_yet and not_established read honestly', async () => {
    const l = await mount({ outcome: 'lost', evidence_class: 'CONFIRMED', awards: [award()], reason: null, checked_at: '2026-11-29T12:00:00Z' }, 'submitted');
    expect(l.el.querySelector('[data-testid="pursuit-outcome-suggest"]')?.textContent).toBe('Mark as Lost?');
    const n = await mount({ outcome: 'no_award_yet', evidence_class: 'NONE', awards: [], reason: null, checked_at: '2026-11-29T12:00:00Z' });
    expect(n.text()).toMatch(/^No award found yet/);
    expect(n.text()).not.toMatch(/lost/i);
    const u = await mount({ outcome: 'not_established', evidence_class: 'NONE', awards: [], reason: 'source_unavailable', checked_at: '2026-11-29T12:00:00Z' });
    expect(u.text()).toMatch(/Outcome not established.*could not be checked right now/);
  });
});
