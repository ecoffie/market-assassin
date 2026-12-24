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
  awardId: PIID, obligated: 1_000_000, ceiling: 1_300_000, parentIdvPiid: '47QSHA21D002K', popStart: '2019-09-30',
  popEnd: '2020-09-29', recipientName: 'ACME', recipientCity: 'LINCOLN', recipientState: 'RI',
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
  vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ success: true, detail: DETAIL }))));
  document.body.innerHTML = '<header class="backdrop-blur"></header>';
  host = document.querySelector('header')!;
  root = createRoot(host);
  await act(async () => { root.render(<GlobalLookup email={null} />); });
});
afterEach(async () => { await act(async () => { root.unmount(); }); vi.unstubAllGlobals(); });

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

  it('Close removes it and clears the search box', async () => {
    await lookUp(PIID);
    await act(async () => { (document.querySelector('button[aria-label="Close"]') as HTMLButtonElement).click(); });
    expect(document.querySelector('[data-testid="award"]')).toBeNull();
    expect(host.querySelector('input')!.value).toBe('');
  });
});
