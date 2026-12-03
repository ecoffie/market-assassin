// @vitest-environment jsdom
/**
 * Phase B settings card: confirm line before → after, re-read at click time, only the touched fields posted, Undo
 * restores them, Settings told to re-read, own account only.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { act } from 'react';
import { createRoot } from 'react-dom/client';

const fetchMock = vi.fn();
const ws = { id: null as string | null };
vi.mock('../authHeaders', () => ({ authedFetch: (...a: unknown[]) => fetchMock(...a) }));
vi.mock('../activeWorkspace', () => ({ activeWorkspaceFor: () => ws.id }));
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const json = (status: number, body: unknown) => ({ ok: status < 300, status, json: async () => body });
let server: { alertsEnabled: boolean; frequency: string; briefingsEnabled: boolean; briefingFrequency: string };
const posts: Array<Record<string, unknown>> = [];

beforeEach(() => {
  ws.id = null;
  posts.length = 0;
  server = { alertsEnabled: true, frequency: 'daily', briefingsEnabled: true, briefingFrequency: 'daily' };
  fetchMock.mockReset();
  fetchMock.mockImplementation(async (url: string, _email: string, init?: RequestInit) => {
    if (init?.method === 'POST') {
      const b = JSON.parse(String(init.body));
      posts.push(b);
      if (b.frequency !== undefined) { server.frequency = b.frequency; server.alertsEnabled = b.frequency !== 'paused'; }
      if (b.alertsEnabled !== undefined) server.alertsEnabled = b.alertsEnabled;
      if (b.briefingsEnabled !== undefined) server.briefingsEnabled = b.briefingsEnabled;
      if (b.briefingFrequency !== undefined) server.briefingFrequency = b.briefingFrequency;
      return json(200, { success: true });
    }
    if (String(url).startsWith('/api/alerts/preferences')) return json(200, { success: true, data: { ...server, naicsCodes: ['541512'] } });
    return json(404, {});
  });
});

async function mount(name: string, args: Record<string, unknown>) {
  const { SettingsActionCard } = await import('./SettingsActionCard');
  const { parseSettingsAction } = await import('@/lib/app/settings-writes');
  const action = parseSettingsAction({ type: 'action', id: 'x1', name, args, needs_confirm: true })!;
  const openSettings = vi.fn();
  const el = document.createElement('div');
  document.body.appendChild(el);
  await act(async () => { createRoot(el).render(<SettingsActionCard action={action} email="pat@example.com" onOpenSettings={openSettings} />); });
  await act(async () => {});
  const q = (s: string) => el.querySelector(s) as HTMLElement | null;
  const click = async (s: string) => { await act(async () => { q(s)!.click(); }); await act(async () => {}); };
  return { el, q, click, openSettings };
}

describe('SettingsActionCard', () => {
  it('"Not now" writes nothing and leaves settings unchanged', async () => {
    const saved = vi.fn();
    window.addEventListener('mindy:settings-saved', saved);
    const t = await mount('settings.stop_emails', { scope: 'all' });
    expect(t.q('[data-testid="settings-action-dismiss"]')?.textContent?.trim()).toBe('Not now');
    await t.click('[data-testid="settings-action-dismiss"]');
    expect(posts).toEqual([]);
    expect(server).toMatchObject({ alertsEnabled: true, briefingsEnabled: true, frequency: 'daily' });
    expect(t.q('[data-testid="settings-action"]')?.getAttribute('data-state')).toBe('dismissed');
    expect(t.q('[data-testid="settings-action-confirm"]')).toBeNull();
    expect(saved).not.toHaveBeenCalled();
    window.removeEventListener('mindy:settings-saved', saved);
  });

  it('shows before → after and the exact button label; nothing is written until the click', async () => {
    const t = await mount('settings.set_alerts', { frequency: 'weekly' });
    expect(t.q('[data-testid="settings-action-line"]')?.textContent).toBe('Alerts: daily → weekly');
    expect(t.q('[data-testid="settings-action-confirm"]')?.textContent).toBe('Change');
    expect(posts).toEqual([]);
  });

  it('click re-reads current settings, posts ONLY the touched field, tells Settings to re-read; Undo restores it', async () => {
    const saved = vi.fn();
    window.addEventListener('mindy:settings-saved', saved);
    const t = await mount('settings.set_alerts', { frequency: 'weekly' });
    const readsBefore = fetchMock.mock.calls.filter((c) => !(c[2] as RequestInit | undefined)?.method).length;
    await t.click('[data-testid="settings-action-confirm"]');
    const readsAfter = fetchMock.mock.calls.filter((c) => !(c[2] as RequestInit | undefined)?.method).length;
    expect(readsAfter).toBe(readsBefore + 1);
    expect(posts).toEqual([{ email: 'pat@example.com', frequency: 'weekly' }]);
    expect(t.q('[data-testid="settings-action"]')?.getAttribute('data-state')).toBe('done');
    expect(t.el.textContent).toContain('Done: Alerts: daily → weekly.');
    expect(saved).toHaveBeenCalledTimes(1);
    await t.click('[data-testid="settings-action-undo"]');
    expect(posts[1]).toEqual({ email: 'pat@example.com', frequency: 'daily', alertsEnabled: true });
    expect(server).toMatchObject({ frequency: 'daily', alertsEnabled: true });
    expect(t.q('[data-testid="settings-action"]')?.getAttribute('data-state')).toBe('undone');
    expect(saved).toHaveBeenCalledTimes(2);
    window.removeEventListener('mindy:settings-saved', saved);
  });

  it('a change made elsewhere after the card appeared is planned against the fresh read (no stale overwrite)', async () => {
    const t = await mount('settings.set_briefings', { frequency: 'weekly' });
    expect(t.q('[data-testid="settings-action-line"]')?.textContent).toBe('Briefings: daily → weekly');
    server.briefingFrequency = 'weekly'; // the customer changed it in Settings meanwhile
    await t.click('[data-testid="settings-action-confirm"]');
    expect(posts).toEqual([]);
    expect(t.q('[data-testid="settings-action"]')?.getAttribute('data-state')).toBe('already');
  });

  it('Stop emails: exact label, plan note, both turned off, briefings and alerts restored by Undo', async () => {
    const t = await mount('settings.stop_emails', { scope: 'all' });
    expect(t.q('[data-testid="settings-action-confirm"]')?.textContent).toBe('Stop emails');
    expect(t.el.textContent).toContain('Your paid plan is not changed.');
    await t.click('[data-testid="settings-action-confirm"]');
    expect(posts[0]).toEqual({ email: 'pat@example.com', alertsEnabled: false, briefingsEnabled: false });
    await t.click('[data-testid="settings-action-undo"]');
    expect(server).toMatchObject({ alertsEnabled: true, briefingsEnabled: true, frequency: 'daily' });
  });

  it('in a client workspace (Coach Mode) it refuses, reads nothing and writes nothing', async () => {
    ws.id = 'w-9';
    const t = await mount('settings.stop_emails', { scope: 'all' });
    expect(t.q('[data-testid="settings-action"]')?.getAttribute('data-state')).toBe('coach');
    expect(t.q('[data-testid="settings-action-confirm"]')).toBeNull();
    expect(fetchMock).not.toHaveBeenCalled();
    await t.click('[data-testid="settings-action-open-settings"]');
    expect(t.openSettings).toHaveBeenCalled();
  });

  it('switching into a client workspace after the card appeared is caught at click time', async () => {
    const t = await mount('settings.set_alerts', { frequency: 'weekly' });
    ws.id = 'w-9';
    await t.click('[data-testid="settings-action-confirm"]');
    expect(posts).toEqual([]);
    expect(t.q('[data-testid="settings-action"]')?.getAttribute('data-state')).toBe('coach');
  });

  it('switching into a client workspace after a change was applied blocks Undo: the coach\'s values never reach the client row', async () => {
    const t = await mount('settings.set_alerts', { frequency: 'weekly' });
    await t.click('[data-testid="settings-action-confirm"]');
    expect(posts).toEqual([{ email: 'pat@example.com', frequency: 'weekly' }]);
    ws.id = 'w-9'; // the coach opens a client workspace in another tab
    await t.click('[data-testid="settings-action-undo"]');
    expect(posts).toHaveLength(1); // no restore patch was sent
    expect(server).toMatchObject({ frequency: 'weekly' });
    expect(t.q('[data-testid="settings-action"]')?.getAttribute('data-state')).toBe('coach');
  });

  it('an unreadable read never writes; a failed write says so and offers Settings', async () => {
    fetchMock.mockImplementation(async () => json(500, {}));
    const t = await mount('settings.set_alerts', { frequency: 'weekly' });
    expect(t.q('[data-testid="settings-action"]')?.getAttribute('data-state')).toBe('unreadable');
    expect(posts).toEqual([]);

    fetchMock.mockImplementation(async (_u: string, _e: string, init?: RequestInit) => (init?.method === 'POST' ? json(500, {}) : json(200, { data: server })));
    const u = await mount('settings.set_alerts', { frequency: 'weekly' });
    await u.click('[data-testid="settings-action-confirm"]');
    expect(u.q('[data-testid="settings-action"]')?.getAttribute('data-state')).toBe('failed');
    expect(u.el.textContent).toContain('not saved');
  });
});
