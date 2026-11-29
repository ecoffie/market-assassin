// @vitest-environment jsdom
/**
 * UeiPrompt: inline (never a modal), hidden when a UEI is on file, confirms the SAM legal name before saving, saves
 * through the Vault identity PUT with only { uei }, never saves an unconfirmed UEI, remembers a dismissal, and never
 * turns "unavailable" into "not found".
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { act } from 'react';
import { createRoot } from 'react-dom/client';

const fetchMock = vi.fn();
vi.mock('../authHeaders', () => ({ authedFetch: (...a: unknown[]) => fetchMock(...a) }));
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const EMAIL = 'pro@example.com';
const json = (status: number, body: unknown) => ({ ok: status < 300, status, json: async () => body });

type Route = (url: string, init?: RequestInit) => ReturnType<typeof json>;
function routes(handlers: { status?: Route; check?: Route; save?: Route }) {
  fetchMock.mockReset();
  fetchMock.mockImplementation(async (url: string, _email: string, init?: RequestInit) => {
    if (url.startsWith('/api/app/uei-check') && url.includes('&uei=')) return (handlers.check ?? (() => json(500, {})))(url, init);
    if (url.startsWith('/api/app/uei-check')) return (handlers.status ?? (() => json(200, { success: true, has_uei: false, as_client: false })))(url, init);
    if (url === '/api/app/vault/identity') return (handlers.save ?? (() => json(200, { success: true })))(url, init);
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

  it('a UEI SAM does not know is not saved', async () => {
    routes({ check: () => json(200, { success: true, resolution: 'not_found' }) });
    const t = await mount();
    await t.type('ABC123DEF456');
    await t.click('uei-prompt-check');
    expect(t.q('uei-prompt-error')!.textContent).toMatch(/no registration/);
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
});
