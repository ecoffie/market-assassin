/**
 * POST /api/app/billing/pro-addon-checkout: auth, validation and fail-closed behaviour. The
 * ownership / concurrency logic itself is covered in src/lib/billing/pro-addon-checkout.unit.test.ts.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { NextRequest } from 'next/server';

const h = vi.hoisted(() => ({
  verifyUserOwnsEmail: vi.fn(),
  getLinkedEmails: vi.fn(),
  createProAddonCheckout: vi.fn(),
}));

vi.mock('@/lib/api-auth', () => ({ verifyUserOwnsEmail: (...a: unknown[]) => h.verifyUserOwnsEmail(...a) }));
vi.mock('@/lib/mindy/linked-emails', () => ({ getLinkedEmails: (...a: unknown[]) => h.getLinkedEmails(...a) }));
vi.mock('@/lib/stripe', () => ({ getStripe: () => ({ marker: 'stripe' }) }));
vi.mock('@/lib/billing/pro-addon-checkout', () => ({ createProAddonCheckout: (...a: unknown[]) => h.createProAddonCheckout(...a) }));

import { POST } from './route';

const post = (body: unknown) => POST(new NextRequest('https://getmindy.ai/api/app/billing/pro-addon-checkout', {
  method: 'POST',
  headers: { 'content-type': 'application/json' },
  body: JSON.stringify(body),
}));

beforeEach(() => {
  vi.clearAllMocks();
  vi.stubEnv('STRIPE_SECRET_KEY', 'sk_test_fake');
  h.verifyUserOwnsEmail.mockResolvedValue({ authenticated: true, email: 'buyer@example.com' });
  h.getLinkedEmails.mockResolvedValue(['buyer@example.com']);
  h.createProAddonCheckout.mockResolvedValue({ ok: true, url: 'https://checkout.stripe.com/c/pay/cs_1', reused: false });
});

describe('/api/app/billing/pro-addon-checkout', () => {
  it('returns the Stripe URL after a complete linked-email read', async () => {
    const res = await post({ email: 'Buyer@Example.com', addon: 'mid', billing: 'monthly' });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ success: true, url: 'https://checkout.stripe.com/c/pay/cs_1' });
    expect(h.getLinkedEmails).toHaveBeenCalledWith('buyer@example.com', { requireComplete: true });
    expect(h.createProAddonCheckout).toHaveBeenCalledWith(
      { marker: 'stripe' },
      expect.objectContaining({ callerEmail: 'buyer@example.com', emails: ['buyer@example.com'], annual: false, addon: expect.objectContaining({ id: 'mid' }) }),
    );
  });

  it('401 and nothing else when the caller does not own the email', async () => {
    h.verifyUserOwnsEmail.mockResolvedValue({ authenticated: false, error: 'nope' });
    const res = await post({ email: 'victim@example.com', addon: 'mid', billing: 'monthly' });
    expect(res.status).toBe(401);
    expect(h.getLinkedEmails).not.toHaveBeenCalled();
    expect(h.createProAddonCheckout).not.toHaveBeenCalled();
  });

  it('400 for a missing email, an unknown add-on or an unknown billing period', async () => {
    expect((await post({ addon: 'mid', billing: 'monthly' })).status).toBe(400);
    expect((await post({ email: 'buyer@example.com', addon: 'agency', billing: 'monthly' })).status).toBe(400);
    expect((await post({ email: 'buyer@example.com', addon: 'mid', billing: 'weekly' })).status).toBe(400);
    expect(h.createProAddonCheckout).not.toHaveBeenCalled();
  });

  it('503 (no Stripe call) when the linked-email lookup throws or returns nothing', async () => {
    h.getLinkedEmails.mockRejectedValueOnce(new Error('db down'));
    const thrown = await post({ email: 'buyer@example.com', addon: 'mid', billing: 'monthly' });
    expect(thrown.status).toBe(503);
    expect((await thrown.json()).code).toBe('ownership_unverified');

    h.getLinkedEmails.mockResolvedValueOnce([]);
    expect((await post({ email: 'buyer@example.com', addon: 'mid', billing: 'monthly' })).status).toBe(503);
    expect(h.createProAddonCheckout).not.toHaveBeenCalled();
  });

  it('503 when Stripe is not configured', async () => {
    vi.stubEnv('STRIPE_SECRET_KEY', '');
    expect((await post({ email: 'buyer@example.com', addon: 'mid', billing: 'monthly' })).status).toBe(503);
    expect(h.createProAddonCheckout).not.toHaveBeenCalled();
  });

  it('passes the 409 already-owned refusal through, with no URL', async () => {
    h.createProAddonCheckout.mockResolvedValue({ ok: false, code: 'addon_already_active', httpStatus: 409, message: 'You already have this add-on.' });
    const res = await post({ email: 'buyer@example.com', addon: 'mid', billing: 'annual' });
    expect(res.status).toBe(409);
    const body = await res.json();
    expect(body).toMatchObject({ success: false, code: 'addon_already_active' });
    expect(body.url).toBeUndefined();
    expect(h.createProAddonCheckout).toHaveBeenCalledWith({ marker: 'stripe' }, expect.objectContaining({ annual: true }));
  });
});
