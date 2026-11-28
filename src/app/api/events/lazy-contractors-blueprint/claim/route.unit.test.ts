import { describe, it, expect, vi, beforeEach } from 'vitest';
import { NextRequest } from 'next/server';

const ghl = vi.hoisted(() => ({
  findContactByEmail: vi.fn(),
  registerContactForEvent: vi.fn(async () => ({ ok: true, contactId: 'new' })),
  updateContactFields: vi.fn(async () => {}),
  addContactNote: vi.fn(async () => {}),
  changeContactTags: vi.fn(async () => {}),
}));
const credits = vi.hoisted(() => ({ applyCreditOnce: vi.fn(async () => ({ applied: true, newBalance: 1000 })) }));

vi.mock('@/lib/ghl/event-registration', () => ghl);
vi.mock('@/lib/mcp/credits', () => credits);
vi.mock('@/lib/mcp/session-identity', () => ({ resolveMcpEmail: vi.fn(async () => 'someone@example.com') }));
vi.mock('@/lib/events/lazy-contractors-blueprint', async (orig) => ({
  ...(await orig<typeof import('@/lib/events/lazy-contractors-blueprint')>()),
  lazyBlueprintClaimState: () => 'open',
}));

import { POST } from './route';

const body = { name: 'Pat Doe', sells: 'janitorial services', years: 'Less than 1 year', bids: 'Never' };
const call = () =>
  POST(new NextRequest('https://getmindy.ai/api/events/lazy-contractors-blueprint/claim', { method: 'POST', body: JSON.stringify(body) }));

describe('Mindy Day claim — open to any signed-in account', () => {
  beforeEach(() => { vi.clearAllMocks(); });

  it('grants credits to a signed-in account that never registered for the event', async () => {
    ghl.findContactByEmail.mockResolvedValue(null);
    const res = await call();
    const data = await res.json();
    expect(res.status).toBe(200);
    expect(data.success).toBe(true);
    expect(credits.applyCreditOnce).toHaveBeenCalledWith('lcb-2026-claim:someone@example.com', 'someone@example.com', 1000, 'event_bonus');
    // A GHL contact is created with the claim tag only (no event-registration workflows).
    expect(ghl.registerContactForEvent).toHaveBeenCalledTimes(1);
    const [, opts] = ghl.registerContactForEvent.mock.calls[0] as unknown as [unknown, { tags: string[] }];
    expect(opts.tags).toEqual(['mindy-day-bonus-claimed']);
  });

  it('grants credits to an existing contact without the event tag and updates that contact', async () => {
    ghl.findContactByEmail.mockResolvedValue({ id: 'c1', tags: ['newsletter'] });
    const data = await (await call()).json();
    expect(data.success).toBe(true);
    expect(ghl.changeContactTags).toHaveBeenCalledWith('c1', ['mindy-day-bonus-claimed'], 'add');
    expect(ghl.registerContactForEvent).not.toHaveBeenCalled();
  });

  it('still grants when the GHL lookup itself fails', async () => {
    ghl.findContactByEmail.mockRejectedValue(new Error('ghl down'));
    const data = await (await call()).json();
    expect(data.success).toBe(true);
  });
});
