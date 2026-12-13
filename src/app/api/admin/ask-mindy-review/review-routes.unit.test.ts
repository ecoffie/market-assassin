/**
 * W4-1: every /api/admin/ask-mindy-review route accepts only a named admin's own session (Supabase or 2FA).
 * The shared ADMIN_PASSWORD names no person, so a label could not be attributed: it gets 403, and nothing is read.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { NextRequest } from 'next/server';

const h = vi.hoisted(() => ({ adminAuth: vi.fn(), db: vi.fn() }));
vi.mock('@/lib/admin-identity', () => ({ verifyAdminAuth: h.adminAuth }));
vi.mock('@/lib/chat/eval/review-db', () => ({ supabaseReviewDb: h.db }));

import { GET as queue } from './queue/route';
import { POST as labels } from './labels/route';
import { GET as exportLabels } from './export/route';

const BASE = 'https://getmindy.ai/api/admin/ask-mindy-review';
const emptyDb = () => {
  const ok = () => Promise.resolve({ data: [], error: null });
  return { evidenceAnswers: ok, answersByIds: ok, sessions: ok, questions: ok, sampleResults: ok, labels: ok, insertLabel: vi.fn(), supersede: vi.fn() };
};

beforeEach(() => {
  h.adminAuth.mockReset();
  h.db.mockReset().mockImplementation(emptyDb);
});

const calls = () => [
  queue(new NextRequest(`${BASE}/queue?password=shared`)),
  labels(new NextRequest(`${BASE}/labels?password=shared`, { method: 'POST', body: JSON.stringify({ message_id: '00000000-0000-4000-8000-000000000001', verdict: 'pass' }), headers: { 'content-type': 'application/json' } })),
  exportLabels(new NextRequest(`${BASE}/export?password=shared`)),
];

describe('ask-mindy-review routes: session/2FA only', () => {
  it('the shared admin password gets 403 on queue, labels and export, and no data is read', async () => {
    h.adminAuth.mockResolvedValue({ ok: true, actorEmail: 'admin', method: 'password' });
    for (const res of await Promise.all(calls())) expect(res.status).toBe(403);
    expect(h.db).not.toHaveBeenCalled();
    expect(h.adminAuth).toHaveBeenCalledWith(expect.anything(), 'shared');
  });

  it('no auth gets 401', async () => {
    h.adminAuth.mockResolvedValue({ ok: false, actorEmail: 'admin', method: 'none' });
    for (const res of await Promise.all(calls())) expect(res.status).toBe(401);
    expect(h.db).not.toHaveBeenCalled();
  });

  it('a signed-in admin session (or 2FA) reaches the queue and the export', async () => {
    for (const method of ['session', '2fa'] as const) {
      h.adminAuth.mockResolvedValue({ ok: true, actorEmail: 'reviewer@govcongiants.com', method });
      const q = await queue(new NextRequest(`${BASE}/queue`, { headers: { authorization: 'Bearer jwt' } }));
      expect(q.status).toBe(200);
      expect(await q.json()).toMatchObject({ success: true, data: { items: [] } });
      const ex = await exportLabels(new NextRequest(`${BASE}/export`, { headers: { authorization: 'Bearer jwt' } }));
      expect(ex.status).toBe(200);
      expect(await ex.json()).toEqual([]);
    }
  });
});
