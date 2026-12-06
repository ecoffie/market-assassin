// @vitest-environment jsdom
/**
 * RecordActionCard (#2679 review, Grok MRR):
 * - item 2: own account only. In a client workspace (Coach Mode) the record routes write to the CLIENT's records
 *   (resolveActiveWorkspace in /api/app/mindy-actions and /api/pipeline), so the card refuses at render and at click
 *   time, and makes no request at all.
 * - item 3: a pursuit removed elsewhere. remove → the route's safe no-op line ("nothing to remove"); set_stage → the
 *   route's 404 → "not found … Nothing was changed", no records-changed announcement.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { act } from 'react';
import { createRoot } from 'react-dom/client';

const fetchMock = vi.fn();
const ws = { id: null as string | null };
vi.mock('../authHeaders', () => ({ authedFetch: (...a: unknown[]) => fetchMock(...a) }));
vi.mock('../activeWorkspace', () => ({ activeWorkspaceFor: () => ws.id }));
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const P = '11111111-1111-4111-8111-111111111111';
const json = (status: number, body: unknown) => ({ ok: status < 300, status, json: async () => body });

beforeEach(() => {
  ws.id = null;
  fetchMock.mockReset();
  document.body.innerHTML = '';
});

async function mount(name: string, args: Record<string, unknown>) {
  const { RecordActionCard } = await import('./RecordActionCard');
  const { parseRecordAction } = await import('@/lib/app/record-writes');
  const action = parseRecordAction({ type: 'action', id: 'r1', name, args, needs_confirm: true })!;
  const el = document.createElement('div');
  document.body.appendChild(el);
  await act(async () => { createRoot(el).render(<RecordActionCard action={action} email="pro@example.com" />); });
  const q = (s: string) => el.querySelector(s) as HTMLElement | null;
  const click = async (s: string) => { await act(async () => { q(s)!.click(); }); await act(async () => { await new Promise((r) => setTimeout(r, 10)); }); };
  return { el, q, click };
}

describe('RecordActionCard: own account only (Coach Mode)', () => {
  it('in a client workspace it refuses at render: no confirm button, no request', async () => {
    ws.id = 'client-workspace-1';
    const t = await mount('pursuits.add', { kind: 'opportunity', notice_id: 'abc123def' });
    expect(t.q('[data-testid="record-action"]')?.getAttribute('data-state')).toBe('coach');
    expect(t.q('[data-testid="record-action-confirm"]')).toBeNull();
    expect(t.el.textContent).toMatch(/only in your own account/);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('switching into a client workspace after the card appeared is caught at click time: no request', async () => {
    const changed = vi.fn();
    window.addEventListener('mindy:records-changed', changed);
    const t = await mount('pursuits.set_stage', { pursuit_id: P, stage: 'bidding' });
    expect(t.q('[data-testid="record-action-confirm"]')).not.toBeNull();
    ws.id = 'client-workspace-1';
    await t.click('[data-testid="record-action-confirm"]');
    expect(t.q('[data-testid="record-action"]')?.getAttribute('data-state')).toBe('coach');
    expect(fetchMock).not.toHaveBeenCalled();
    expect(changed).not.toHaveBeenCalled();
    window.removeEventListener('mindy:records-changed', changed);
  });
});

describe('RecordActionCard: a pursuit removed elsewhere', () => {
  it('remove → one request; the route\'s safe no-op line is shown ("nothing to remove")', async () => {
    fetchMock.mockResolvedValue(json(200, { ok: true, already: true, message: 'That item is not in My Pursuits (nothing to remove).' }));
    const t = await mount('pursuits.remove', { pursuit_id: P });
    await t.click('[data-testid="record-action-confirm"]');
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(fetchMock.mock.calls[0][0]).toBe('/api/app/mindy-actions');
    expect(t.el.textContent).toContain('That item is not in My Pursuits (nothing to remove).');
  });

  it('set_stage → the route\'s 404 reads "not found … Nothing was changed" and announces no change', async () => {
    const changed = vi.fn();
    window.addEventListener('mindy:records-changed', changed);
    fetchMock.mockResolvedValue(json(404, { error: 'Not found' }));
    const t = await mount('pursuits.set_stage', { pursuit_id: P, stage: 'bidding' });
    await t.click('[data-testid="record-action-confirm"]');
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(t.q('[data-testid="record-action-error"]')?.textContent).toBe('That pursuit was not found in your pipeline. Nothing was changed.');
    expect(changed).not.toHaveBeenCalled();
    window.removeEventListener('mindy:records-changed', changed);
  });
});
