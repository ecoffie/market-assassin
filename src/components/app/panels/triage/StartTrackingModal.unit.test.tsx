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
 *  3. Track dropped the search provenance (source_naics / source_psc) that the drawer's
 *     save sends and that the target list uses server-side for SAT / opp enrichment.
 *     Provenance must be the codes that actually filtered the rows (TMR effective_scope),
 *     never the form NAICS — a keyword search records null, so enrichment uses the profile.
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
        sourceNaics="541512, 541611"
        sourcePsc={null}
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

async function clickTrack() {
  const track = Array.from(host.querySelectorAll('button')).find((b) => b.textContent?.startsWith('Track'));
  await act(async () => { track!.click(); });
  return JSON.parse(String((authedFetch.mock.calls[0] as [string, string, RequestInit])[2].body));
}

describe('StartTrackingModal — Track carries the card through', () => {
  it('keyword search: provenance is null even though the form/dismissal NAICS is set', async () => {
    render({ naicsCode: '561720', sourceNaics: null, sourcePsc: null });
    const body = await clickTrack();
    expect(body.naics).toBe('561720'); // dismissal profile scope is kept separately
    expect(body.track_payload.source_naics).toBeNull();
    expect(body.track_payload.source_psc).toBeNull();
  });

  it('plain NAICS search: sends every stored field plus the search provenance', async () => {
    render();
    const track = Array.from(host.querySelectorAll('button')).find((b) => b.textContent?.startsWith('Track'));
    await act(async () => { track!.click(); });
    expect(authedFetch).toHaveBeenCalledTimes(1);
    const [url, email, init] = authedFetch.mock.calls[0] as [string, string, RequestInit];
    expect(url).toBe('/api/app/triage');
    expect(email).toBe('user@example.com');
    const body = JSON.parse(String(init.body));
    expect(body).toMatchObject({
      action: 'track',
      naics: '541512, 541611',
      office_name: 'FEMA REGION 2',
      agency_name: 'Department of Homeland Security',
      sub_agency_name: 'Federal Emergency Management Agency',
    });
    expect(body.track_payload).toEqual({
      office_code: '70FA20',
      location: 'PR',
      set_aside_spending: 120_000,
      contract_count: 7,
      sat_ratio: 0.4,
      pain_point_count: 2,
      open_opp_count: 1,
      upcoming_event_count: 0,
      source_naics: '541512, 541611',
      source_psc: null,
    });
  });
});
