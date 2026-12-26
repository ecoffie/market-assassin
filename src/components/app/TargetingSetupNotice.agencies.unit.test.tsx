// @vitest-environment jsdom
/** The "only these agencies?" question: what the customer reads, what each answer sends, and what a failure says. */
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
const api = vi.hoisted(() => ({ offer: null as unknown, postOk: true, posts: [] as Record<string, unknown>[] }));
vi.mock('./authHeaders', () => ({
  authedFetch: async (_url: string, _email: string, init?: RequestInit) => {
    if (init?.method === 'POST') {
      api.posts.push(JSON.parse(String(init.body)));
      if (!api.postOk) return Response.json({ success: false, error: 'x' }, { status: 500 });
      api.offer = null;
      return Response.json({ success: true });
    }
    return Response.json({ success: true, state: 'targeted', alertsOn: true, notice: null, setupPath: '/x', storedNaics: [], typedCodeOffers: [], agencyConfirm: api.offer });
  },
}));
import TargetingSetupNotice from './TargetingSetupNotice';

const AG = ['GSA', 'DHS', 'DOE', 'HHS', 'NASA', 'DOI', 'DOJ', 'EPA', 'NOAA', 'IHS'];
let host: HTMLElement; let root: ReturnType<typeof createRoot>;
const mount = async () => {
  host = document.body.appendChild(document.createElement('div')); root = createRoot(host);
  await act(async () => { root.render(<TargetingSetupNotice email="c@example.com" surface="t" />); });
};
const click = (label: string) => act(async () => { [...host.querySelectorAll('button')].find((b) => b.textContent === label)!.click(); });
beforeEach(() => { api.posts = []; api.postOk = true; api.offer = { agencies: [...AG, 'IT services'], recognized: AG, unrecognized: ['IT services'] }; });
afterEach(() => { act(() => root.unmount()); host.remove(); });

describe('agency confirmation', () => {
  it('names every agency, says what each choice does, and sends nothing until they answer', async () => {
    await mount();
    const t = host.textContent!;
    expect(t).toContain('Should we show you only these 10 agencies?');
    for (const a of AG) expect(t).toContain(a);
    expect(t).toContain('We don’t recognize IT services');
    expect(t).toContain('other agencies are left out of your alerts, briefings and matched opportunities');
    expect(api.posts).toEqual([]);
  });
  it('"only these" sends back the exact list they saw, then the question goes away', async () => {
    await mount(); await click('Only show these agencies');
    expect(api.posts).toEqual([{ email: 'c@example.com', action: 'confirm_agencies', agencies: [...AG, 'IT services'] }]);
    expect(host.querySelector('[data-agency-confirm]')).toBeNull();
  });
  it('"others too" records only that', async () => {
    await mount(); await click('Keep showing others too');
    expect(api.posts).toEqual([{ email: 'c@example.com', action: 'keep_other_agencies' }]);
    expect(host.querySelector('[data-agency-confirm]')).toBeNull();
  });
  it('a failed save says nothing changed and keeps the question', async () => {
    api.postOk = false; await mount(); await click('Only show these agencies');
    expect(host.querySelector('[role=alert]')!.textContent).toContain('Nothing was changed');
    expect(host.querySelector('[data-agency-confirm]')).not.toBeNull();
  });
  it('nothing to ask renders nothing', async () => {
    api.offer = null; await mount();
    expect(host.innerHTML).toBe('');
  });
});
