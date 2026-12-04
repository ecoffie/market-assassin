import { describe, expect, it, vi, beforeEach } from 'vitest';
import { NextRequest } from 'next/server';

const ghl = vi.hoisted(() => ({
  findContactByEmail: vi.fn(),
  registerContactForEvent: vi.fn(async () => ({ ok: true, contactId: 'new' })),
  changeContactTags: vi.fn(async () => {}),
  addContactNote: vi.fn(async () => {}),
}));
vi.mock('@/lib/ghl/event-registration', () => ghl);
vi.mock('@/lib/rate-limit', () => ({
  checkRateLimit: vi.fn(async () => ({ allowed: true, remaining: 19, limit: 20, resetAt: 0 })),
  getClientIP: () => '1.2.3.4',
}));

import { POST } from './route';

const post = (body: unknown) =>
  POST(new NextRequest('https://getmindy.ai/api/live-demo/lead', { method: 'POST', body: JSON.stringify(body) }));

describe('POST /api/live-demo/lead', () => {
  beforeEach(() => vi.clearAllMocks());

  it('creates a new contact tagged for the tour and each chosen area, with the search in a note', async () => {
    ghl.findContactByEmail.mockResolvedValue(null);
    const res = await post({ email: 'Pat@Acme.com', areas: ['ai', 'find', 'bogus'], q: 'janitorial', state: 'FL' });
    expect((await res.json()).saved).toBe(true);
    const [reg, opts] = ghl.registerContactForEvent.mock.calls[0] as unknown as [{ email: string; firstName: string }, { tags: string[]; note: string }];
    expect(reg.email).toBe('pat@acme.com');
    expect(reg.firstName).toBe('');
    expect(opts.tags).toEqual(['live-demo-tour', 'live-demo-find', 'live-demo-ai']);
    expect(opts.note).toContain('Searched for: janitorial in FL');
  });

  it('an existing contact only gets tags and a note: its name and fields are never rewritten', async () => {
    ghl.findContactByEmail.mockResolvedValue({ id: 'c1', tags: [] });
    await post({ email: 'pat@acme.com', areas: ['compete'] });
    expect(ghl.changeContactTags).toHaveBeenCalledWith('c1', ['live-demo-tour', 'live-demo-compete'], 'add');
    expect(ghl.registerContactForEvent).not.toHaveBeenCalled();
  });

  it('never uses an event-registration workflow tag', async () => {
    ghl.findContactByEmail.mockResolvedValue(null);
    await post({ email: 'pat@acme.com', areas: ['find', 'compete', 'ai', 'proposal'] });
    const [, opts] = ghl.registerContactForEvent.mock.calls[0] as unknown as [unknown, { tags: string[] }];
    for (const t of opts.tags) expect(t.startsWith('live-demo-')).toBe(true);
  });

  it('requires a valid email and at least one area', async () => {
    expect((await post({ email: 'nope', areas: ['find'] })).status).toBe(400);
    expect((await post({ email: 'a@b.co', areas: [] })).status).toBe(400);
  });

  it('a GHL failure does not block the tour', async () => {
    ghl.findContactByEmail.mockResolvedValue(null);
    ghl.registerContactForEvent.mockResolvedValueOnce({ ok: false, error: 'boom' } as never);
    const data = await (await post({ email: 'a@b.co', areas: ['find'] })).json();
    expect(data).toEqual({ success: true, saved: false });
  });

  it('the honeypot answers success without writing', async () => {
    await post({ email: 'a@b.co', areas: ['find'], website: 'x' });
    expect(ghl.findContactByEmail).not.toHaveBeenCalled();
  });
});
