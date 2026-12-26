// @vitest-environment jsdom
/**
 * UeiPrompt: inline (never a modal), hidden when a UEI is on file, confirms the SAM legal name before saving, saves
 * through the Vault identity PUT with only { uei }, never saves an unconfirmed UEI, remembers a dismissal, and never
 * turns "unavailable" into "not found".
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { act } from 'react';
import { createRoot } from 'react-dom/client';

// Dates here are fixed: the clock is frozen so they never age.
vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-12-26T12:00:00Z') });

const fetchMock = vi.fn();
vi.mock('../authHeaders', () => ({ authedFetch: (...a: unknown[]) => fetchMock(...a) }));
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const EMAIL = 'pro@example.com';
const json = (status: number, body: unknown) => ({ ok: status < 300, status, json: async () => body });

type Route = (url: string, init?: RequestInit) => ReturnType<typeof json>;
function routes(handlers: { status?: Route; check?: Route; save?: Route; suggest?: Route; confirm?: Route }) {
  fetchMock.mockReset();
  fetchMock.mockImplementation(async (url: string, _email: string, init?: RequestInit) => {
    if (url.startsWith('/api/app/uei-check') && url.includes('&uei=')) return (handlers.check ?? (() => json(500, {})))(url, init);
    if (url.startsWith('/api/app/uei-check')) return (handlers.status ?? (() => json(200, { success: true, has_uei: false, as_client: false })))(url, init);
    if (url === '/api/app/vault/identity') return (handlers.save ?? (() => json(200, { success: true })))(url, init);
    if (url.startsWith('/api/app/uei-suggest')) return (handlers.suggest ?? (() => json(200, { success: true, kind: 'none', can_confirm: true })))(url, init);
    if (url === '/api/app/uei-confirm') return (handlers.confirm ?? (() => json(500, {})))(url, init);
    throw new Error(`unexpected ${url}`);
  });
}

async function mount(context: 'market-map' | 'pursuit-outcome' = 'market-map') {
  const { UeiPrompt } = await import('./UeiPrompt');
  const el = document.createElement('div');
  document.body.appendChild(el);
  await act(async () => { createRoot(el).render(<UeiPrompt email={EMAIL} context={context} now={() => Date.UTC(2026, 10, 29)} />); });
  await act(async () => {});
  const q = (id: string) => el.querySelector(`[data-testid="${id}"]`) as HTMLElement | null;
  const type = async (v: string) => {
    const input = q('uei-prompt-input') as HTMLInputElement;
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!;
    await act(async () => { setter.call(input, v); input.dispatchEvent(new Event('input', { bubbles: true })); });
  };
  const click = async (id: string) => { await act(async () => { q(id)!.click(); }); await act(async () => {}); };
  return { el, q, type, click };
}

describe('UeiPrompt', () => {
  beforeEach(() => { document.body.innerHTML = ''; window.localStorage.clear(); });

  it('renders nothing when a UEI is already on file, or the status is unknown', async () => {
    routes({ status: () => json(200, { success: true, has_uei: true, as_client: false }) });
    expect((await mount()).q('uei-prompt')).toBeNull();
    routes({ status: () => json(503, { success: false }) });
    expect((await mount()).q('uei-prompt')).toBeNull();
  });

  it('is an inline section, not a dialog, with the ask and the reason', async () => {
    routes({});
    const t = await mount('pursuit-outcome');
    const box = t.q('uei-prompt')!;
    expect(box.tagName).toBe('SECTION');
    expect(box.getAttribute('role')).toBeNull();
    expect(box.textContent).toMatch(/Add your UEI so Mindy can tell you when you win/);
    expect(box.textContent).toMatch(/how it knows an award went to you/);
  });

  it('checks the format locally before asking the server', async () => {
    routes({});
    const t = await mount();
    await t.type('ABC123');
    await t.click('uei-prompt-check');
    expect(t.q('uei-prompt-error')!.textContent).toMatch(/has 6/);
    expect(fetchMock.mock.calls.some((c) => String(c[0]).includes('&uei='))).toBe(false);
  });

  it('shows the SAM legal name, and saves only { uei } through the Vault identity PUT after "Yes"', async () => {
    const save = vi.fn(() => json(200, { success: true }));
    routes({ check: () => json(200, { success: true, resolution: 'found', legal_name: 'Acme Federal LLC', source: 'local_registry', as_of: '2026-11-20' }), save });
    const t = await mount();
    await t.type('abc123def456');
    await t.click('uei-prompt-check');
    expect(t.q('uei-prompt-legal-name')!.textContent).toBe('Acme Federal LLC');
    expect(save).not.toHaveBeenCalled(); // nothing saved before confirmation
    await t.click('uei-prompt-save');
    const call = fetchMock.mock.calls.find((c) => c[0] === '/api/app/vault/identity')!;
    expect((call[2] as RequestInit).method).toBe('PUT');
    expect(JSON.parse(String((call[2] as RequestInit).body))).toEqual({ email: EMAIL, profile: { uei: 'ABC123DEF456' } });
    expect(t.q('uei-prompt')!.textContent).toMatch(/UEI saved/);
  });

  it('a UEI the copy does not hold is dated, never "not registered", and not saved', async () => {
    routes({ check: () => json(200, { success: true, resolution: 'not_found', as_of: '2026-11-30T04:00:00Z' }) });
    const t = await mount();
    await t.type('ABC123DEF456');
    await t.click('uei-prompt-check');
    expect(t.q('uei-prompt-error')!.textContent).toMatch(/^Not in the copy of SAM\.gov as of 2026-11-30\./);
    expect(t.q('uei-prompt-error')!.textContent).not.toMatch(/not registered|no registration/i);
    expect(t.q('uei-prompt-save')).toBeNull();
  });

  it('when SAM cannot be checked it says so (not "not found") and saves nothing', async () => {
    routes({ check: () => json(200, { success: true, resolution: 'unavailable' }) });
    const t = await mount();
    await t.type('ABC123DEF456');
    await t.click('uei-prompt-check');
    expect(t.q('uei-prompt-unavailable')!.textContent).toMatch(/We couldn’t check SAM right now\. Try again later\./);
    expect(t.el.textContent).not.toMatch(/no registration/);
    expect(t.el.textContent).not.toMatch(/without confirming/i);
    expect(t.q('uei-prompt-save')).toBeNull();
    expect(fetchMock.mock.calls.some((c) => c[0] === '/api/app/vault/identity')).toBe(false);
  });

  it('"Not now" hides it and is remembered for this account', async () => {
    routes({});
    const t = await mount();
    await t.click('uei-prompt-dismiss');
    expect(t.q('uei-prompt')).toBeNull();
    expect(JSON.parse(window.localStorage.getItem('mindy_uei_prompt:pro@example.com')!).dismissals).toBe(1);
    expect((await mount()).q('uei-prompt')).toBeNull(); // same day: stays hidden
  });

  describe('"Is this your company?"', () => {
    const ACME = { uei: 'ACME00000001', legal_name: 'Acme Federal LLC', dba_name: null, city: 'Tampa', state: 'FL', registration_active: true };

    it('shows the suggested company; "Yes, that’s us" confirms exactly that UEI through /api/app/uei-confirm', async () => {
      const bodies: unknown[] = [];
      routes({
        suggest: () => json(200, { success: true, kind: 'suggest', company: ACME, can_confirm: true }),
        confirm: (_u, init) => { bodies.push(JSON.parse(String(init?.body))); return json(200, { success: true, status: 'confirmed' }); },
      });
      const t = await mount();
      expect(t.q('uei-prompt')!.textContent).toMatch(/Is this your company\?/);
      expect(t.q('uei-prompt-suggest-name')!.textContent).toBe('Acme Federal LLC');
      expect(t.q('uei-prompt-suggest')!.textContent).toMatch(/Tampa, FL/);
      await t.click('uei-prompt-yes');
      expect(bodies).toEqual([{ email: EMAIL, action: 'yes', uei: 'ACME00000001' }]);
      expect(t.q('uei-prompt')!.textContent).toMatch(/UEI saved/);
    });

    it('"Not us" is recorded, then the next candidate or the manual entry shows (nothing saved)', async () => {
      const actions: string[] = [];
      let calls = 0;
      routes({
        suggest: () => (calls++ === 0 ? json(200, { success: true, kind: 'suggest', company: ACME, can_confirm: true }) : json(200, { success: true, kind: 'none', can_confirm: true })),
        confirm: (_u, init) => { actions.push(JSON.parse(String(init?.body)).action); return json(200, { success: true, status: 'rejected' }); },
      });
      const t = await mount();
      await t.click('uei-prompt-not-us');
      expect(actions).toEqual(['not_us']);
      expect(t.q('uei-prompt-input')).not.toBeNull();
      expect(t.q('uei-prompt-suggest')).toBeNull();
    });

    it('a short list lets them pick theirs; "None of these" goes to manual entry without saving', async () => {
      const B = { ...ACME, uei: 'BETA00000002', legal_name: 'Beta Corp' };
      const bodies: Array<{ uei: string }> = [];
      routes({
        suggest: () => json(200, { success: true, kind: 'choose', companies: [ACME, B], can_confirm: true }),
        confirm: (_u, init) => { bodies.push(JSON.parse(String(init?.body))); return json(200, { success: true }); },
      });
      const t = await mount();
      expect(t.q('uei-prompt')!.textContent).toMatch(/Is your company one of these\?/);
      await t.click('uei-prompt-none');
      expect(bodies).toEqual([]);
      expect(t.q('uei-prompt-input')).not.toBeNull();
    });

    it('no suggestion, an unknown result, or confirm columns not ready keeps today’s manual flow', async () => {
      routes({ suggest: () => json(200, { success: true, kind: 'unknown' }) });
      expect((await mount()).q('uei-prompt-input')).not.toBeNull();
      routes({ suggest: () => json(200, { success: true, kind: 'suggest', company: ACME, can_confirm: false }) });
      const t = await mount();
      expect(t.q('uei-prompt-suggest')).toBeNull();
      expect(t.q('uei-prompt-input')).not.toBeNull();
    });

    it('"Yes" when a different UEI is already on file says so, never "UEI saved"', async () => {
      routes({
        suggest: () => json(200, { success: true, kind: 'suggest', company: ACME, can_confirm: true }),
        confirm: () => json(409, { success: false, error: 'uei_already_set' }),
      });
      const t = await mount();
      await t.click('uei-prompt-yes');
      expect(t.q('uei-prompt')!.textContent).toMatch(/A UEI is already saved in your Vault/);
      expect(t.q('uei-prompt')!.textContent).not.toMatch(/UEI saved/);
    });

    it('a failed "Yes" keeps the suggestion with an error and saves nothing silently', async () => {
      routes({
        suggest: () => json(200, { success: true, kind: 'suggest', company: ACME, can_confirm: true }),
        confirm: () => json(503, { success: false, error: 'not_saved' }),
      });
      const t = await mount();
      await t.click('uei-prompt-yes');
      expect(t.q('uei-prompt-suggest')!.textContent).toMatch(/Couldn’t save that/);
      expect(t.q('uei-prompt')!.textContent).not.toMatch(/UEI saved/);
    });
  });
});

