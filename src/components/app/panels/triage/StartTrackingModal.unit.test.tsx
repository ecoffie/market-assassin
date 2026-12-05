// @vitest-environment jsdom
/**
 * Start Tracking triage modal (Market Research → All Agencies → "Start Tracking →").
 * Production defects 2026-12-05 (light theme):
 *  1. The office-name heading rendered invisibly. The overlay carries `bg-black/70`, and
 *     the light theme (src/components/theme/mi-light.css) resets `--color-white` to real
 *     #ffffff under any `bg-black*` element so text on dark scrims stays white. That reset
 *     is INHERITED by the whole modal, so every `text-white` inside the white card was
 *     white-on-white. Content text must use the ink tokens.
 *  2. `text-slate-600` captions (light theme maps slate-600 to #cfd5dc) were near-invisible.
 * (Saved-target provenance was de-scoped from this branch; see the follow-up note.)
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';

const authedFetch = vi.fn();
vi.mock('../../authHeaders', () => ({
  authedFetch: (...args: unknown[]) => authedFetch(...args),
}));

import StartTrackingModal, { type TriageAgencyCard } from './StartTrackingModal';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const FEMA: TriageAgencyCard = {
  id: 'r1',
  name: 'FEMA REGION 2',
  contractingOffice: 'FEMA REGION 2',
  subAgency: 'Federal Emergency Management Agency',
  parentAgency: 'Department of Homeland Security',
  officeId: '70FA20',
  location: 'PR',
  totalSpending: 401_000,
  setAsideSpending: 120_000,
  contractCount: 7,
  satRatio: 0.4,
  satContractCount: 3,
  painPointCount: 2,
  openOppCount: 1,
  upcomingEventCount: 0,
};

let root: Root;
let host: HTMLDivElement;
beforeEach(() => {
  authedFetch.mockReset();
  authedFetch.mockResolvedValue(Response.json({ success: true, action: 'track' }));
  host = document.createElement('div');
  document.body.appendChild(host);
  root = createRoot(host);
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
});

function render(props: Partial<Parameters<typeof StartTrackingModal>[0]> = {}) {
  act(() => {
    root.render(
      <StartTrackingModal
        open
        onClose={() => undefined}
        email="user@example.com"
        naicsCode="541512, 541611"
        agencies={[FEMA]}
        {...props}
      />,
    );
  });
}

/** Classes of every element whose class list contains `text-white`, minus solid colored buttons. */
function whiteTextOutsideSolidButtons(): string[] {
  const out: string[] = [];
  host.querySelectorAll<HTMLElement>('[class*="text-white"]').forEach((el) => {
    const solid = el.closest('[class*="bg-emerald-600"], [class*="bg-emerald-500"]');
    if (!solid) out.push(el.className);
  });
  return out;
}

describe('StartTrackingModal — light-theme legibility', () => {
  it('renders the office name as a visible (ink-colored) heading', () => {
    render();
    const heading = host.querySelector('[data-testid="triage-office-heading"]');
    expect(heading?.textContent).toBe('FEMA REGION 2');
    expect(heading?.className).toContain('text-ink');
    expect(heading?.className).not.toContain('text-white');
  });

  it('falls back through name → sub-agency when the office field is blank', () => {
    render({ agencies: [{ ...FEMA, contractingOffice: '  ', name: '' }] });
    expect(host.querySelector('[data-testid="triage-office-heading"]')?.textContent)
      .toBe('Federal Emergency Management Agency');
  });

  it('uses no text-white on the white card (the bg-black scrim re-whites it in light theme)', () => {
    render();
    expect(whiteTextOutsideSolidButtons()).toEqual([]);
    expect(host.innerHTML).not.toMatch(/text-slate-600/);
    // Total spend value is readable
    expect(host.querySelector('[data-testid="triage-total-spend"]')?.className).toContain('text-ink');
  });
});

describe('StartTrackingModal — rollup total and tracking name (2026-12-05)', () => {
  const ROLLUP: TriageAgencyCard = {
    ...FEMA, id: 'cat:FEMA', contractingOffice: 'Federal Emergency Management Agency', name: 'Federal Emergency Management Agency',
    totalSpending: 900_000_000, savedTotalSpending: 41_800_000,
    trackingName: 'Federal Emergency Management Agency (all offices)', target_snapshot: 'signed-token',
  };

  it('shows the tier-specific amount Track will save, not the merged ranking figure', () => {
    render({ agencies: [ROLLUP] });
    expect(host.querySelector('[data-testid="triage-total-spend"]')?.textContent).toBe('$41.8M');
  });

  it('without a tier amount shows the existing figure', () => {
    render({ agencies: [{ ...ROLLUP, savedTotalSpending: null }] });
    expect(host.querySelector('[data-testid="triage-total-spend"]')?.textContent).toBe('$900.0M');
  });

  it('Track sends the stable tracking name and the row snapshot', async () => {
    render({ agencies: [ROLLUP] });
    const btn = Array.from(host.querySelectorAll('button')).find((b) => b.textContent?.startsWith('Track'))!;
    await act(async () => { btn.click(); });
    const body = JSON.parse(authedFetch.mock.calls[0][2].body);
    expect(body.office_name).toBe('Federal Emergency Management Agency (all offices)');
    expect(body.track_payload.target_snapshot).toBe('signed-token');
  });
});
