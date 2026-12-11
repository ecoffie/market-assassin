/**
 * Customer call, 2026-12-11: after the Mindy Day claim window closed (Dec 1 05:00Z) the claim page
 * still read "Open through Monday" and promised "we'll add 1,000 credits right away", and the closed
 * panel said the bonus was "for live attendees only" (any signed-in account could claim). The
 * closed page now says when the window closed and points to the trial and pricing.
 */
import { describe, it, expect, vi, afterEach } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';

const at = (iso: string) => { vi.useFakeTimers({ toFake: ['Date'] }); vi.setSystemTime(new Date(iso)); };
afterEach(() => { vi.useRealTimers(); });

async function render(): Promise<string> {
  const { default: Page } = await import('./page');
  return renderToStaticMarkup(Page());
}

describe('Mindy Day claim page', () => {
  it('after the window closes: no open promise, the close date, and next steps', async () => {
    at('2031-03-01T12:00:00Z');
    const html = await render();
    expect(html).not.toContain('Open through Monday');
    expect(html).not.toMatch(/add\s*(<!-- -->)?\s*1,000\s*(<!-- -->)?\s*credits/);
    expect(html).not.toContain('live attendees only');
    expect(html).toContain('closed on Monday, November 30, 2026');
    expect(html).toContain('href="/pricing#plans"');
    expect(html).toContain('Start a 14-day free trial');
    expect(html).toContain('href="/pricing"');
    expect(html).toContain('See pricing');
  });

  it('while open: the open copy is unchanged', async () => {
    at('2026-11-29T15:00:00Z');
    const html = await render();
    expect(html).toContain('Open through Monday');
    expect(html).toMatch(/we&#x27;ll add\s*(<!-- -->)?\s*1,000\s*(<!-- -->)?\s*credits to your account right away/);
    expect(html).not.toContain('closed on');
  });
});
