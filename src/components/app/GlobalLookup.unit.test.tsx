// @vitest-environment jsdom
/**
 * The contract panel opened from the top search bar must not live inside the app's top bar.
 *
 * That bar has `backdrop-blur`, and a backdrop filter makes every `position: fixed` descendant size itself to the bar
 * instead of the screen: a customer who looked up a contract number got an 80px strip (2026-12-23). jsdom has no
 * layout, so the test pins the cause: the panel is not a descendant of the blurred header.
 */
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import GlobalLookup from './GlobalLookup';

vi.mock('./awards/AwardDetailDrawer', async (importOriginal) => {
  const { default: Drawer } = await importOriginal<typeof import('./awards/AwardDetailDrawer')>();
  return { default: (props: Parameters<typeof Drawer>[0]) => <div data-testid="award">{props.piid}<Drawer {...props} /></div> };
});

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const PIID = '77344421F0104';
const DETAIL = {
  awardId: PIID, obligated: 1_000_000, ceiling: 1_300_000, parentIdvPiid: '47QSHA21D002K', popStart: '2019-10-01',
  popEnd: '2025-03-31', recipientName: 'ACME', recipientCity: 'LINCOLN', recipientState: 'RI',
  recipientCongressionalDistrict: '01', naicsDescription: 'Facilities', pscDescription: 'Maintenance', subawardCount: 0,
};
let host: HTMLElement;
let root: Root;

async function lookUp(value: string) {
  const input = host.querySelector('input')!;
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, value);
    input.dispatchEvent(new Event('input', { bubbles: true }));
  });
  await act(async () => { host.querySelector('form')!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true })); });
}

beforeEach(async () => {
  vi.stubEnv('TZ', 'America/New_York');
  vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ success: true, detail: DETAIL }))));
  document.body.innerHTML = '<header class="backdrop-blur"></header>';
  host = document.querySelector('header')!;
  root = createRoot(host);
  await act(async () => { root.render(<GlobalLookup email={null} />); });
});
afterEach(async () => { await act(async () => { root.unmount(); }); vi.unstubAllGlobals(); vi.unstubAllEnvs(); });

describe('the contract panel from the top search bar', () => {
  it('opens outside the blurred top bar, so it covers the screen', async () => {
    await lookUp(PIID);
    const award = document.querySelector('[data-testid="award"]');
    expect(award?.textContent).toContain(PIID);
    expect(award!.closest('header')).toBeNull();
  });

  // The light theme turns `text-white` back to real white under any `bg-black*` overlay, and maps slate-600 to a pale
  // grey: on this white panel the title was invisible and the captions nearly so (preview screenshot, 2026-12-24).
  it('uses readable text colors on the white panel', async () => {
    await lookUp(PIID);
    const title = [...document.querySelectorAll('h2')].find((h) => h.textContent === 'Contract lookup')!;
    const panel = title.closest('.fixed')!;
    expect(title.className).toContain('text-ink');
    expect(panel.textContent).toContain('the real prize size');
    expect(panel.innerHTML).not.toMatch(/text-white|text-slate-[67]00/);
  });

  // Preview screenshot, 2026-12-24: a contract that runs Oct 1 to Mar 31 showed Sep 30 to Mar 30, and the box labelled
  // Incumbent held only a city.
  it('shows the contract dates as recorded, and names the incumbent', async () => {
    expect(new Date('2019-10-01').getDate()).toBe(30); // guard: this test runs west of UTC
    await lookUp(PIID);
    const text = document.querySelector('[data-testid="award"]')!.textContent!;
    expect(text).not.toContain('Sep 30, 2019 → Mar 30, 2025');
    expect(text).toContain('Oct 1, 2019 → Mar 31, 2025');
    expect(text).toContain('IncumbentACMELINCOLN, RI · CD RI-01');
  });

  // Review of #3660 at 62299b8: a long company name was cut to "BROWN POINT FA…" in the Incumbent box.
  it('shows the whole incumbent name, wrapped rather than cut off', async () => {
    await lookUp(PIID);
    const name = [...document.querySelectorAll('[data-testid="award"] div')].find((d) => d.textContent === 'ACME')!;
    expect(name.className).not.toMatch(/\btruncate\b/);
    expect(name.className).toContain('break-words');
  });

  // Review of #3660 at 62299b8: a contract number shared by several awards opens a list to choose from. Under the
  // panel's bg-black overlay the light theme turns text-white back to real white, so the number and every company name
  // were white on a white card.
  it('keeps the list of awards that share a contract number readable', async () => {
    const candidate = (id: string, recipient: string) => ({
      generatedId: id, piid: PIID, parentPiid: `PARENT-${id}`, recipient, recipientUei: null, awardingAgency: 'GSA',
      awardingSubAgency: null, description: null, startDate: null, endDate: null, amount: null,
    });
    const choice = { success: false, ambiguous: true, capped: false, piid_matches: 2, candidates_total: 2,
      candidates: [candidate('CONT_A', 'ALPHA CO'), candidate('CONT_B', 'BETA CO')] };
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify(choice), { status: 409 })));
    await lookUp(PIID);
    for (let i = 0; i < 4; i++) await act(async () => { await new Promise((r) => setTimeout(r, 0)); });
    const chooser = document.querySelector('[data-testid="award-candidate-chooser"]')!;
    expect(chooser.textContent).toContain('ALPHA CO');
    const number = [...chooser.querySelectorAll('span')].find((e) => e.textContent === PIID)!;
    const names = [...chooser.querySelectorAll('div')].filter((e) => e.textContent === 'ALPHA CO' || e.textContent === 'BETA CO');
    expect(names).toHaveLength(2);
    for (const el of [number, ...names]) {
      expect(el.className).toContain('text-ink');
      expect(el.className).not.toMatch(/\btext-white\b/);
    }
  });

  it('Close removes it and clears the search box', async () => {
    await lookUp(PIID);
    await act(async () => { (document.querySelector('button[aria-label="Close"]') as HTMLButtonElement).click(); });
    expect(document.querySelector('[data-testid="award"]')).toBeNull();
    expect(host.querySelector('input')!.value).toBe('');
  });
});
