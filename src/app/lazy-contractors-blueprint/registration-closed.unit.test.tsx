/**
 * Owner, 2026-11-28: close the registration page after the live event, and show the Mindy video
 * there to send people on to Mindy. After 6:00 PM ET Nov 28 the page shows "Registration is
 * closed" (no form), the register route refuses with 410 and the "started" route tags nobody.
 */
import { describe, it, expect, vi, afterEach } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { NextRequest } from 'next/server';

const registerContactForEvent = vi.fn(async () => ({ success: true, contactId: 'c1' }));
vi.mock('@/lib/ghl/event-registration', () => ({
  registerContactForEvent,
  changeContactTags: vi.fn(async () => ({ success: true })),
  countContactsByTag: vi.fn(async () => 600),
}));

const at = (iso: string) => { vi.useFakeTimers({ toFake: ['Date'] }); vi.setSystemTime(new Date(iso)); };
afterEach(() => { vi.useRealTimers(); registerContactForEvent.mockClear(); });

describe('Lazy Contractor\'s Blueprint after registration closes', () => {
  it('the page shows "Registration is closed" with the Mindy video and no form', async () => {
    at('2026-11-28T23:30:00Z');
    const { default: Page } = await import('./page');
    const html = renderToStaticMarkup(await Page());
    expect(html).toContain('Registration is closed.');
    expect(html).toContain('data-lcb-closed-video');
    expect(html).toContain('youtube-nocookie.com/embed/DxFM8EZBlUI');
    expect(html).toContain('href="/lazy-contractors-blueprint/claim"');
    expect(html).not.toContain('<form');
    expect(html).not.toContain('already registered');
  });

  it('after the credit claim window (Dec 1 05:00Z) the claim button is gone; trial and video stay', async () => {
    at('2026-12-06T15:00:00Z');
    const { default: Page } = await import('./page');
    const html = renderToStaticMarkup(await Page());
    expect(html).toContain('Registration is closed.');
    expect(html).not.toContain('href="/lazy-contractors-blueprint/claim"');
    expect(html).not.toContain('you can still claim');
    expect(html).toContain('href="/pricing"');
    expect(html).toContain('youtube-nocookie.com/embed/DxFM8EZBlUI');
  });

  it('search and share metadata stop advertising a live event once closed', async () => {
    const { generateMetadata } = await import('./page');
    at('2026-11-28T14:00:00Z');
    expect(String(generateMetadata().title)).toContain('Free Live Event');
    at('2026-12-06T15:00:00Z');
    const m = generateMetadata();
    expect(String(m.title)).toContain('Registration Closed');
    expect(m.description).toContain('Registration is closed');
    expect(m.description).not.toContain('Live attendees get');
    expect(m.openGraph?.description).toBe(m.description);
  });

  it('before closing, the page is the normal registration page', async () => {
    at('2026-11-28T14:00:00Z');
    const { default: Page } = await import('./page');
    const html = renderToStaticMarkup(await Page());
    expect(html).not.toContain('Registration is closed.');
  });

  it('the register route refuses with 410 and writes nothing', async () => {
    at('2026-11-28T23:30:00Z');
    const { POST } = await import('@/app/api/events/lazy-contractors-blueprint/register/route');
    const res = await POST(new NextRequest('https://getmindy.ai/api/events/lazy-contractors-blueprint/register', {
      method: 'POST', body: JSON.stringify({ firstName: 'Ann', email: 'ann@example.com', phone: '5555550100' }),
    }));
    expect(res.status).toBe(410);
    expect(registerContactForEvent).not.toHaveBeenCalled();
  });

  it('the "started" route tags nobody', async () => {
    at('2026-11-28T23:30:00Z');
    const { POST } = await import('@/app/api/events/lazy-contractors-blueprint/started/route');
    const res = await POST(new NextRequest('https://getmindy.ai/api/events/lazy-contractors-blueprint/started', {
      method: 'POST', body: JSON.stringify({ firstName: 'Ann', email: 'ann@example.com' }),
    }));
    expect(res.status).toBe(200);
    expect(registerContactForEvent).not.toHaveBeenCalled();
  });
});
