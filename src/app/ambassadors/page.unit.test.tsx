/**
 * Codex on #2084: the public page hardcoded "5,000" while the metering read the cap from
 * AMBASSADOR_MONTHLY_CREDIT_CAP, so the published number could drift from the enforced one.
 * The page must render the same constant the metering enforces.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';

vi.mock('./AmbassadorForm', () => ({ default: () => null }));

afterEach(() => { vi.unstubAllEnvs(); vi.resetModules(); });

async function renderWithCap(cap: string | undefined) {
  if (cap !== undefined) vi.stubEnv('AMBASSADOR_MONTHLY_CREDIT_CAP', cap);
  vi.resetModules();
  const { default: Page } = await import('./page');
  const { AMBASSADOR_MONTHLY_CREDIT_CAP } = await import('@/lib/ambassadors/store');
  return { html: renderToStaticMarkup(<Page />), enforced: AMBASSADOR_MONTHLY_CREDIT_CAP };
}

describe('/ambassadors page cap', () => {
  it('shows 5,000 by default, the number the metering enforces', async () => {
    const { html, enforced } = await renderWithCap(undefined);
    expect(enforced).toBe(5000);
    expect(html).toContain('up to 5,000 credits a month');
    expect(html).toContain('fair-use limit is 5,000 credits a month');
  });

  it('follows the enforced cap, never a hardcoded copy', async () => {
    const { html, enforced } = await renderWithCap('7000');
    expect(enforced).toBe(7000);
    expect(html).toContain('up to 7,000 credits a month');
    expect(html).toContain('fair-use limit is 7,000 credits a month');
    expect(html).not.toContain('5,000');
  });
});
