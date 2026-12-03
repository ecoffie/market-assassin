import { describe, it, expect, vi } from 'vitest';
import { parseSettingsAction, planSettingsWrite, readEmailSettings, postEmailSettings, confirmLine, SETTINGS_BUTTON, type EmailSettings, type SettingsAction } from './settings-writes';

const evt = (name: string, args: unknown, extra: Record<string, unknown> = {}) => ({ type: 'action', id: 'a1', name, args, needs_confirm: true, ...extra });
const act = (name: SettingsAction['name'], args: SettingsAction['args']) => parseSettingsAction(evt(name, args))!;
const CUR: EmailSettings = { alertsEnabled: true, frequency: 'daily', briefingsEnabled: true, briefingFrequency: 'daily' };

describe('parseSettingsAction (client re-validation)', () => {
  it('accepts the three Phase B actions with valid args', () => {
    expect(parseSettingsAction(evt('settings.set_alerts', { frequency: 'mwf' }))).toEqual({ id: 'a1', name: 'settings.set_alerts', args: { frequency: 'mwf' } });
    expect(parseSettingsAction(evt('settings.set_briefings', { enabled: false }))?.args).toEqual({ enabled: false });
    expect(parseSettingsAction(evt('settings.stop_emails', { scope: 'all' }))?.args).toEqual({ scope: 'all' });
  });
  it('refuses anything else: unknown name, bad frequency, briefing-only values on alerts, empty, conflicting, no confirm flag', () => {
    expect(parseSettingsAction(evt('settings.delete_account', { scope: 'all' }))).toBeNull();
    expect(parseSettingsAction(evt('settings.set_alerts', { frequency: 'hourly' }))).toBeNull();
    expect(parseSettingsAction(evt('settings.set_briefings', { frequency: 'mwf' }))).toBeNull();
    expect(parseSettingsAction(evt('settings.set_alerts', {}))).toBeNull();
    expect(parseSettingsAction(evt('settings.set_alerts', { enabled: false, frequency: 'daily' }))).toBeNull();
    expect(parseSettingsAction(evt('settings.set_alerts', { enabled: 'no' }))).toBeNull();
    expect(parseSettingsAction(evt('settings.stop_emails', { scope: 'billing' }))).toBeNull();
    expect(parseSettingsAction(evt('settings.stop_emails', { scope: 'all' }, { needs_confirm: false }))).toBeNull();
    expect(parseSettingsAction({ type: 'deliverables' })).toBeNull();
  });
  it('button labels match what the model is told to say (WRITE_CONFIRM_HINTS)', () => {
    expect(SETTINGS_BUTTON).toEqual({ 'settings.set_alerts': 'Change', 'settings.set_briefings': 'Change', 'settings.stop_emails': 'Stop emails' });
  });
});

describe('planSettingsWrite: only touched fields, exact undo, before → after', () => {
  it('alerts daily → weekly posts frequency only; undo restores the alert pair', () => {
    const p = planSettingsWrite(act('settings.set_alerts', { frequency: 'weekly' }), CUR);
    expect(p.patch).toEqual({ frequency: 'weekly' });
    expect(p.undo).toEqual({ frequency: 'daily', alertsEnabled: true });
    expect(confirmLine(p.lines)).toBe('Alerts: daily → weekly');
    expect(p.noop).toBe(false);
  });
  it('briefings never touch alert fields, and alerts never touch briefing fields', () => {
    const b = planSettingsWrite(act('settings.set_briefings', { frequency: 'weekly' }), CUR);
    expect(b.patch).toEqual({ briefingFrequency: 'weekly' });
    expect(b.undo).toEqual({ briefingFrequency: 'daily' });
    expect(confirmLine(b.lines)).toBe('Briefings: daily → weekly');
    const a = planSettingsWrite(act('settings.set_alerts', { enabled: false }), CUR);
    expect(Object.keys(a.patch)).toEqual(['alertsEnabled']);
    expect(a.undo).toEqual({ frequency: 'daily', alertsEnabled: true });
    expect(confirmLine(a.lines)).toBe('Alerts: daily → off');
  });
  it('stop all emails turns both off and undo restores both; the plan is never touched', () => {
    const p = planSettingsWrite(act('settings.stop_emails', { scope: 'all' }), { ...CUR, frequency: 'mwf' });
    expect(p.patch).toEqual({ alertsEnabled: false, briefingsEnabled: false });
    expect(p.undo).toEqual({ frequency: 'mwf', alertsEnabled: true, briefingsEnabled: true });
    expect(confirmLine(p.lines)).toBe('Alerts: Mon/Wed/Fri → off · Briefings: daily → off');
  });
  it('already set: nothing posted, no undo', () => {
    const p = planSettingsWrite(act('settings.set_alerts', { frequency: 'daily' }), CUR);
    expect(p.noop).toBe(true);
    expect(p.patch).toEqual({});
    expect(p.undo).toBeNull();
    expect(planSettingsWrite(act('settings.stop_emails', { scope: 'briefings' }), { ...CUR, briefingsEnabled: false }).noop).toBe(true);
  });
  it('a requested field that is already set is not posted alongside one that changes', () => {
    const p = planSettingsWrite(act('settings.set_briefings', { frequency: 'weekly', enabled: true }), CUR);
    expect(p.patch).toEqual({ briefingFrequency: 'weekly' });
    expect(p.undo).toEqual({ briefingFrequency: 'daily' });
  });
  it('"make my alerts daily" while they are off at daily still turns them on', () => {
    const p = planSettingsWrite(act('settings.set_alerts', { frequency: 'daily' }), { ...CUR, alertsEnabled: false });
    expect(p.patch).toEqual({ frequency: 'daily' });
    expect(confirmLine(p.lines)).toBe('Alerts: off → daily');
    expect(p.undo).toEqual({ frequency: 'daily', alertsEnabled: false });
  });
  it('turning alerts on while paused: posted (the server restores a cadence), shown as "on", undo puts paused back', () => {
    const p = planSettingsWrite(act('settings.set_alerts', { enabled: true }), { ...CUR, alertsEnabled: true, frequency: 'paused' });
    expect(p.patch).toEqual({ alertsEnabled: true });
    expect(confirmLine(p.lines)).toBe('Alerts: off → on');
    expect(p.undo).toEqual({ frequency: 'paused', alertsEnabled: true });
  });
  it('an unknown current value is posted, shown as unknown, and offers no undo (never guessed)', () => {
    const p = planSettingsWrite(act('settings.set_alerts', { frequency: 'weekly' }), { ...CUR, frequency: null, alertsEnabled: null });
    expect(p.patch).toEqual({ frequency: 'weekly' });
    expect(confirmLine(p.lines)).toBe('Alerts: unknown → weekly');
    expect(p.undo).toBeNull();
  });
  it('a frequency with an explicit on/off sends both so the server result is exact', () => {
    const p = planSettingsWrite(act('settings.set_alerts', { frequency: 'paused', enabled: false }), CUR);
    expect(p.patch).toEqual({ frequency: 'paused', alertsEnabled: false });
  });
});

describe('read / post', () => {
  const res = (status: number, body: unknown) => ({ ok: status < 300, status, json: async () => body }) as unknown as Response;
  it('reads the four email fields from the preferences route; missing fields are null, not defaults', async () => {
    const f = vi.fn(async () => res(200, { data: { alertsEnabled: true, frequency: 'weekly', naicsCodes: ['1'] } }));
    expect(await readEmailSettings(f, 'pat@example.com')).toEqual({ alertsEnabled: true, frequency: 'weekly', briefingsEnabled: null, briefingFrequency: null });
    expect(f).toHaveBeenCalledWith('/api/alerts/preferences?email=pat%40example.com', 'pat@example.com');
    expect(await readEmailSettings(vi.fn(async () => res(401, {})), 'pat@example.com')).toBeNull();
    expect(await readEmailSettings(vi.fn(async () => { throw new Error('net'); }), 'pat@example.com')).toBeNull();
  });
  it('posts only the patch plus the email; an empty patch posts nothing', async () => {
    const f = vi.fn(async () => res(200, { success: true }));
    expect(await postEmailSettings(f, 'pat@example.com', { frequency: 'weekly' })).toBe(true);
    const [url, email, init] = f.mock.calls[0] as unknown as [string, string, RequestInit];
    expect(url).toBe('/api/alerts/preferences');
    expect(email).toBe('pat@example.com');
    expect(JSON.parse(String(init.body))).toEqual({ email: 'pat@example.com', frequency: 'weekly' });
    f.mockClear();
    expect(await postEmailSettings(f, 'pat@example.com', {})).toBe(true);
    expect(f).not.toHaveBeenCalled();
    expect(await postEmailSettings(vi.fn(async () => res(500, {})), 'pat@example.com', { frequency: 'weekly' })).toBe(false);
  });
});
