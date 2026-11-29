/**
 * Ask Mindy Phase B: the customer's own email settings, changed from a chat card (settings.set_alerts,
 * settings.set_briefings, settings.stop_emails; registry in src/lib/chat/app-actions/registry.ts).
 *
 * The one write path is the existing POST /api/alerts/preferences, the route the Settings page uses. This module:
 * - parses the action event again on the client (anything unknown renders nothing);
 * - reads the CURRENT settings (GET, the same route) and plans the write against them at click time;
 * - posts ONLY the email-setting fields the action touches, never the profile, targeting or delivery fields;
 * - builds the Undo patch that puts those same fields back as they were.
 *
 * Alerts are one PAIR on the server: setting `frequency` also sets alerts_enabled, and turning alerts on while paused
 * restores a cadence. So any alerts write is undone by restoring {frequency, alertsEnabled} together, which the route
 * applies in that order, so the result is exact. Briefing fields are independent and restore one by one.
 */

export const SETTINGS_ACTIONS = ['settings.set_alerts', 'settings.set_briefings', 'settings.stop_emails'] as const;
export type SettingsActionName = (typeof SETTINGS_ACTIONS)[number];

/** The values POST /api/alerts/preferences accepts (mirrors ALERT_FREQUENCIES / BRIEFING_FREQUENCIES in the registry). */
export const ALERT_FREQ = ['daily', 'weekdays', 'weekends', 'mwf', 'tth', 'weekly', 'paused'] as const;
export const BRIEFING_FREQ = ['daily', 'weekly', 'paused'] as const;

/** The card's button label. Agent 1's WRITE_CONFIRM_HINTS tells the model to say "Click <label>": keep them in step. */
export const SETTINGS_BUTTON: Record<SettingsActionName, string> = {
  'settings.set_alerts': 'Change',
  'settings.set_briefings': 'Change',
  'settings.stop_emails': 'Stop emails',
};

export interface SettingsAction {
  id: string;
  name: SettingsActionName;
  args: { frequency?: string; enabled?: boolean; scope?: 'alerts' | 'briefings' | 'all' };
}

/** Client-side re-validation of a streamed action event (the server already validated it; this never trusts it). */
export function parseSettingsAction(evt: unknown): SettingsAction | null {
  if (!evt || typeof evt !== 'object') return null;
  const e = evt as Record<string, unknown>;
  if (e.type !== 'action' || typeof e.id !== 'string' || !e.id || e.id.length > 80) return null;
  if (!(SETTINGS_ACTIONS as readonly string[]).includes(e.name as string)) return null;
  if (e.needs_confirm !== true) return null;
  const name = e.name as SettingsActionName;
  const raw = (e.args && typeof e.args === 'object' ? e.args : {}) as Record<string, unknown>;
  if (name === 'settings.stop_emails') {
    if (raw.scope !== 'alerts' && raw.scope !== 'briefings' && raw.scope !== 'all') return null;
    return { id: e.id, name, args: { scope: raw.scope } };
  }
  const allowed: readonly string[] = name === 'settings.set_alerts' ? ALERT_FREQ : BRIEFING_FREQ;
  const args: SettingsAction['args'] = {};
  if (raw.frequency != null) { if (!allowed.includes(raw.frequency as string)) return null; args.frequency = raw.frequency as string; }
  if (raw.enabled != null) { if (typeof raw.enabled !== 'boolean') return null; args.enabled = raw.enabled; }
  if (!Object.keys(args).length) return null;
  if (args.enabled === false && args.frequency != null && args.frequency !== 'paused') return null;
  return { id: e.id, name, args };
}

/** What the preferences GET returns for email settings. null = the route didn't say (unknown, never a default). */
export interface EmailSettings {
  alertsEnabled: boolean | null;
  frequency: string | null;
  briefingsEnabled: boolean | null;
  briefingFrequency: string | null;
}

export type SettingsPatch = Partial<{ frequency: string; alertsEnabled: boolean; briefingFrequency: string; briefingsEnabled: boolean }>;

const FREQ_LABEL: Record<string, string> = { daily: 'daily', weekdays: 'weekdays', weekends: 'weekends', mwf: 'Mon/Wed/Fri', tth: 'Tue/Thu', weekly: 'weekly', paused: 'off' };

function stateLabel(enabled: boolean | null, freq: string | null): string {
  if (enabled === false || freq === 'paused') return 'off';
  if (freq && FREQ_LABEL[freq]) return FREQ_LABEL[freq];
  if (enabled === true) return 'on';
  return 'unknown';
}

export const alertsLabel = (s: Pick<EmailSettings, 'alertsEnabled' | 'frequency'>) => stateLabel(s.alertsEnabled, s.frequency);
export const briefingsLabel = (s: Pick<EmailSettings, 'briefingsEnabled' | 'briefingFrequency'>) => stateLabel(s.briefingsEnabled, s.briefingFrequency);

export interface SettingsLine { what: 'Alerts' | 'Briefings'; before: string; after: string }

export interface SettingsPlan {
  /** Fields to POST (email is added by the poster). Empty = nothing to change. */
  patch: SettingsPatch;
  /** Fields that put the touched settings back. null = some touched value is unknown, so no Undo is offered. */
  undo: SettingsPatch | null;
  lines: SettingsLine[];
  /** True when every touched setting is already what was asked: the card says so and posts nothing. */
  noop: boolean;
}

/** Plan one action against the current settings. Pure: the card calls it again with a fresh read at click time. */
export function planSettingsWrite(action: SettingsAction, cur: EmailSettings): SettingsPlan {
  const patch: SettingsPatch = {};
  let alerts = false;
  let briefings = false;
  const a = action.args;
  if (action.name === 'settings.set_alerts') {
    alerts = true;
    if (a.frequency != null) patch.frequency = a.frequency;
    if (a.enabled != null) patch.alertsEnabled = a.enabled;
  } else if (action.name === 'settings.set_briefings') {
    briefings = true;
    if (a.frequency != null) patch.briefingFrequency = a.frequency;
    if (a.enabled != null) patch.briefingsEnabled = a.enabled;
  } else {
    if (a.scope === 'alerts' || a.scope === 'all') { alerts = true; patch.alertsEnabled = false; }
    if (a.scope === 'briefings' || a.scope === 'all') { briefings = true; patch.briefingsEnabled = false; }
  }

  // Predict the result the same way the route computes it.
  const nextAlerts = { alertsEnabled: cur.alertsEnabled, frequency: cur.frequency };
  if (patch.frequency !== undefined) { nextAlerts.frequency = patch.frequency; nextAlerts.alertsEnabled = patch.frequency !== 'paused'; }
  if (patch.alertsEnabled !== undefined) {
    nextAlerts.alertsEnabled = patch.alertsEnabled;
    // Turning on while paused: the server restores a cadence we can't know here ("on").
    if (patch.alertsEnabled && patch.frequency === undefined && (cur.frequency ?? 'paused') === 'paused') nextAlerts.frequency = null;
  }
  const nextBrief = {
    briefingsEnabled: patch.briefingsEnabled !== undefined ? patch.briefingsEnabled : cur.briefingsEnabled,
    briefingFrequency: patch.briefingFrequency !== undefined ? patch.briefingFrequency : cur.briefingFrequency,
  };

  const lines: SettingsLine[] = [];
  if (alerts) lines.push({ what: 'Alerts', before: alertsLabel(cur), after: alertsLabel(nextAlerts) });
  if (briefings) lines.push({ what: 'Briefings', before: briefingsLabel(cur), after: briefingsLabel(nextBrief) });

  // Only fields that change are posted. An unknown current value (null) always counts as a change.
  const posted: SettingsPatch = {};
  // A frequency is posted when it differs, or when alerts are not on and it would turn them on
  // ("make my alerts daily" while they are off at daily).
  if (patch.frequency !== undefined && (patch.frequency !== cur.frequency || (patch.frequency !== 'paused' && cur.alertsEnabled !== true))) posted.frequency = patch.frequency;
  // On/off is posted when it differs, when turning on a paused row (the server restores a cadence), or alongside a
  // posted frequency so the requested on/off is explicit.
  if (patch.alertsEnabled !== undefined && (patch.alertsEnabled !== cur.alertsEnabled || (patch.alertsEnabled && cur.frequency === 'paused') || posted.frequency !== undefined)) posted.alertsEnabled = patch.alertsEnabled;
  if (patch.briefingFrequency !== undefined && patch.briefingFrequency !== cur.briefingFrequency) posted.briefingFrequency = patch.briefingFrequency;
  if (patch.briefingsEnabled !== undefined && patch.briefingsEnabled !== cur.briefingsEnabled) posted.briefingsEnabled = patch.briefingsEnabled;

  const noop = Object.keys(posted).length === 0;

  let undo: SettingsPatch | null = {};
  const touchesAlerts = posted.frequency !== undefined || posted.alertsEnabled !== undefined;
  if (touchesAlerts) {
    if (cur.frequency == null || cur.alertsEnabled == null) undo = null;
    else { undo.frequency = cur.frequency; undo.alertsEnabled = cur.alertsEnabled; }
  }
  if (undo && posted.briefingFrequency !== undefined) {
    if (cur.briefingFrequency == null) undo = null; else undo.briefingFrequency = cur.briefingFrequency;
  }
  if (undo && posted.briefingsEnabled !== undefined) {
    if (cur.briefingsEnabled == null) undo = null; else undo.briefingsEnabled = cur.briefingsEnabled;
  }
  if (noop) undo = null;
  return { patch: posted, undo, lines, noop };
}

export function confirmLine(lines: SettingsLine[]): string {
  return lines.map((l) => `${l.what}: ${l.before} → ${l.after}`).join(' · ');
}

type Fetcher = (url: string, email: string, init?: RequestInit) => Promise<Response>;

const bool = (v: unknown): boolean | null => (typeof v === 'boolean' ? v : null);
const str = (v: unknown): string | null => (typeof v === 'string' && v ? v : null);

/** GET the customer's current email settings. null when the read failed (the card then refuses to write). */
export async function readEmailSettings(fetcher: Fetcher, email: string): Promise<EmailSettings | null> {
  try {
    const res = await fetcher(`/api/alerts/preferences?email=${encodeURIComponent(email)}`, email);
    if (!res.ok) return null;
    const j = (await res.json().catch(() => null)) as { data?: Record<string, unknown> } | null;
    const d = j?.data;
    if (!d || typeof d !== 'object') return null;
    return { alertsEnabled: bool(d.alertsEnabled), frequency: str(d.frequency), briefingsEnabled: bool(d.briefingsEnabled), briefingFrequency: str(d.briefingFrequency) };
  } catch {
    return null;
  }
}

/** POST only `patch` (plus the account email). Returns true on success. */
export async function postEmailSettings(fetcher: Fetcher, email: string, patch: SettingsPatch): Promise<boolean> {
  if (!Object.keys(patch).length) return true;
  try {
    const res = await fetcher('/api/alerts/preferences', email, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email, ...patch }),
    });
    return res.ok;
  } catch {
    return false;
  }
}

/** Tell open panels (Settings, the targeting notice) to re-read. The same event the Settings page sends after a save. */
export function announceSettingsSaved(): void {
  try { window.dispatchEvent(new CustomEvent('mindy:settings-saved', { detail: { source: 'ask-mindy' } })); } catch { /* no window */ }
}
