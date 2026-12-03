// @vitest-environment jsdom
/**
 * /live-demo welcome step (2026-11-30): GovDash's Navattic welcome — areas + "Select all" + work
 * email + "Start Tour", with the checklist rail filling in as areas are picked.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import LiveDemo from './LiveDemo';
import { LIVE_TOUR_STORAGE_KEY } from '@/lib/public-site/live-tour/storage-key';

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let root: Root; let host: HTMLDivElement;
const $ = <T extends Element>(s: string) => host.querySelector(s) as T;
function type(el: HTMLInputElement, v: string) {
  const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!;
  set.call(el, v); el.dispatchEvent(new Event('input', { bubbles: true }));
}
const submit = () => act(async () => { $('form').dispatchEvent(new Event('submit', { bubbles: true, cancelable: true })); });

describe('/live-demo welcome', () => {
  let assign: ReturnType<typeof vi.fn>;
  beforeEach(() => {
    host = document.createElement('div'); document.body.appendChild(host);
    root = createRoot(host);
    act(() => root.render(<LiveDemo />));
    sessionStorage.clear();
    globalThis.fetch = vi.fn(async () => new Response('{"success":true}')) as unknown as typeof fetch;
    assign = vi.fn();
    Object.defineProperty(window, 'location', { value: { ...window.location, assign }, configurable: true, writable: true });
  });
  afterEach(() => { act(() => root.unmount()); host.remove(); });

  it('shows the GovDash welcome: areas, Select all, work email, Start Tour, and an empty checklist', () => {
    expect(host.textContent).toContain('Welcome to Mindy!');
    expect(host.textContent).toContain('Choose area(s) of interest or select all for a full tour:');
    expect(host.querySelectorAll('.ld-area input[type=checkbox]')).toHaveLength(4);
    expect(host.textContent).toContain('Enter your work email to begin:');
    expect($('button[type=submit]').textContent).toBe('Start Tour');
    expect(host.textContent).toContain('Tasks will appear here');
    expect($('a.ld-demo').getAttribute('href')).toBe('https://calendly.com/admin-getmindy/30min');
  });

  it('the fine print does not promise "no sign-up" next to the required email box', () => {
    // The email is required to start, so the fine print must not say "No sign-up".
    expect($('#ld-email').hasAttribute('required')).toBe(true);
    expect($('.ld-fine').textContent).toBe('Real federal data. No password or card needed.');
    expect(host.textContent?.toLowerCase()).not.toContain('no sign-up');
  });

  it('Select all fills the checklist with every chapter and its step count', () => {
    act(() => { ($('.ld-all') as HTMLButtonElement).click(); });
    expect(host.textContent).not.toContain('Tasks will appear here');
    expect($('.ld-list').textContent).toContain('Find opportunities6 steps · <1 min');
    expect($('.ld-list').textContent).toContain('Win the proposal6 steps · <1 min');
  });

  it('the email is required to start', async () => {
    act(() => { ($('.ld-area input') as HTMLInputElement).click(); });
    act(() => type($('#ld-q'), 'janitorial'));
    await submit();
    expect($('[role=alert]').textContent).toContain('work email');
    expect(globalThis.fetch).not.toHaveBeenCalled();
    expect(assign).not.toHaveBeenCalled();
  });

  it('Start Tour saves the lead, writes the tour state and opens the first chapter', async () => {
    act(() => { ($('.ld-area input') as HTMLInputElement).click(); }); // Find opportunities
    act(() => type($('#ld-q'), 'janitorial'));
    act(() => type($('#ld-email'), 'pat@acme.com'));
    await submit();
    const [url, init] = (globalThis.fetch as unknown as ReturnType<typeof vi.fn>).mock.calls[0];
    expect(url).toBe('/api/live-demo/lead');
    expect(JSON.parse((init as RequestInit).body as string)).toMatchObject({ email: 'pat@acme.com', areas: ['find'], q: 'janitorial' });
    expect(JSON.parse(sessionStorage.getItem(LIVE_TOUR_STORAGE_KEY)!)).toMatchObject({ v: 1, areas: ['find'], q: 'janitorial', ci: 0, si: 0 });
    expect(assign).toHaveBeenCalledWith('/opportunity-map?q=janitorial&horizon=open,recompete,forecast&tour=1');
  });

  it('a failed lead write still starts the tour', async () => {
    globalThis.fetch = vi.fn(async () => { throw new Error('offline'); }) as unknown as typeof fetch;
    act(() => { (host.querySelectorAll('.ld-area input')[2] as HTMLInputElement).click(); }); // Ask Mindy
    act(() => type($('#ld-email'), 'pat@acme.com'));
    await submit();
    expect(assign).toHaveBeenCalledWith('/live-demo/play?ch=ai&tour=1');
  });
});
