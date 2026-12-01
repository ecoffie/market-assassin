import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import {
  alertText, alertsEnabled, alertsOffer, bayGlow, bayLabel, enableAlerts, nextAlert, notify, plaqueText, titleFor, waitingFrom,
} from '../../app/admin/orbital/needs-alert.js';

const root = join(__dirname, '../../..');
const scene = () => readFileSync(join(root, 'src/app/admin/orbital/orbital-scene.js'), 'utf8');
const batch = (items: Array<{ pr: string; title?: string }>, say: string | null = null) => ({ items, say, title: 'Morning batch' });

function memStore(init: Record<string, string> = {}) {
  const m = new Map(Object.entries(init));
  return { getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => void m.set(k, v), m };
}
function fakeNotification(permission: 'default' | 'granted' | 'denied', answer: 'granted' | 'denied' = 'granted') {
  const shown: Array<{ title: string; body: string }> = [];
  const N = Object.assign(function (this: unknown, title: string, o: { body: string }) { shown.push({ title, body: o.body }); } as unknown as { new (t: string, o: object): unknown }, {
    permission, requestPermission: vi.fn(async () => answer),
  });
  return { N, shown };
}

describe('approvals waiting come ONLY from a fresh Max (Grok Bot) batch row with items', () => {
  it('unreported or stale is null (never 0); a fresh heartbeat with no items is 0; items are counted', () => {
    expect(waitingFrom({ needs_you_reported: false, batch: batch([{ pr: '#1' }]) })).toBeNull(); // stale: row older than 24 h
    expect(waitingFrom({ needs_you_reported: false, batch: null })).toBeNull(); // never reported
    expect(waitingFrom({ needs_you_reported: true, batch: null })).toBeNull();
    expect(waitingFrom({ needs_you_reported: true, batch: batch([]) })).toBe(0);
    expect(waitingFrom({ needs_you_reported: true, batch: batch([{ pr: '#1' }, { pr: '#2' }]) })).toBe(2);
    expect(waitingFrom(null)).toBeNull();
  });
});

describe('merged or live batch items are not waiting on Eric', () => {
  it('Eric 2026-11-30: a batch of 15 with 14 merged counts 1, not 15', () => {
    const items = Array.from({ length: 15 }, (_, i) => ({ pr: '#' + (2800 + i) }));
    const merged = Array.from({ length: 14 }, (_, i) => ({ number: 2800 + i, in_prod: i % 2 === 0 }));
    expect(waitingFrom({ needs_you_reported: true, batch: { items }, gh: { merged } })).toBe(1);
  });
  it('all merged = 0 (nothing waiting), unreported stays null, and no GitHub data means nothing is excluded', () => {
    const items = [{ pr: '#2801' }, { pr: '#2802' }];
    expect(waitingFrom({ needs_you_reported: true, batch: { items }, gh: { merged: [{ number: 2801 }, { number: 2802 }] } })).toBe(0);
    expect(waitingFrom({ needs_you_reported: false, batch: { items }, gh: { merged: [] } })).toBeNull();
    expect(waitingFrom({ needs_you_reported: true, batch: { items } })).toBe(2);
  });
});

describe('alert only when the count INCREASES while the page is open', () => {
  it('the first snapshot records without alerting', () => {
    expect(nextAlert(null, 3, false)).toEqual({ alert: false, prev: 3 });
  });
  it('a rise alerts; the same or a lower count does not', () => {
    expect(nextAlert(1, 2, true)).toEqual({ alert: true, prev: 2 });
    expect(nextAlert(2, 2, true).alert).toBe(false);
    expect(nextAlert(2, 1, true).alert).toBe(false);
    expect(nextAlert(0, 0, true).alert).toBe(false);
    expect(nextAlert(0, 1, true).alert).toBe(true);
  });
  it('unreported never alerts and keeps the last count, so a feed blip at the same count does not re-alert', () => {
    const blip = nextAlert(2, null, true);
    expect(blip).toEqual({ alert: false, prev: 2 });
    expect(nextAlert(blip.prev, 2, true).alert).toBe(false);
  });
  it('unreported at load, then a fresh batch with items while open, alerts', () => {
    const first = nextAlert(null, null, false);
    expect(first.alert).toBe(false);
    expect(nextAlert(first.prev, 3, true).alert).toBe(true);
  });
});

describe('what Eric sees', () => {
  it('tab title is prefixed "(N) " only while approvals wait', () => {
    expect(titleFor('Mindy', 3)).toBe('(3) Needs you \u00b7 Mindy');
    expect(titleFor('Mindy', 0)).toBe('Mindy');
    expect(titleFor('Mindy', null)).toBe('Mindy');
  });
  it('the plaque shows the count and the first say-text; unreported stays "Not reported"', () => {
    expect(plaqueText(null, batch([{ pr: '#1' }]))).toBe('Not reported to Orbital yet');
    expect(plaqueText(0, batch([]))).toBe('None reported waiting');
    expect(plaqueText(2, batch([{ pr: '#2778', title: 'labels' }], 'merge #2778 and #2780'))).toBe('2 waiting · approve with Max (Grok Bot) · “merge #2778 and #2780”');
    expect(plaqueText(1, batch([{ pr: '#2778', title: 'labels' }]))).toContain('#2778 labels'); // no say: first item
    expect(plaqueText(1, batch([{ pr: '#1' }], 'x'.repeat(200))).length).toBeLessThan(110);
  });
  it('the channel label reads "Max (Grok Bot) · N waiting for Eric" only when N > 0', () => {
    expect(bayLabel(2)).toBe('Max (Grok Bot) · 2 waiting for Eric');
    expect(bayLabel(0)).toBe('Max (Grok Bot)');
    expect(bayLabel(null)).toBe('Max (Grok Bot)');
  });
  it('the channel rings glow gold and pulse slowly; steady under Reduce motion; off at 0 or unreported', () => {
    expect(bayGlow(0, false, 1)).toBeNull();
    expect(bayGlow(null, false, 1)).toBeNull();
    expect(bayGlow(2, true, 0)).toBe(bayGlow(2, true, 3.7)); // steady
    const a = bayGlow(2, false, 0)!, b = bayGlow(2, false, 1.25)!;
    expect(a).not.toBe(b); // pulses
    for (let t = 0; t < 6; t += 0.3) { const g = bayGlow(1, false, t)!; expect(g).toBeGreaterThanOrEqual(0.6); expect(g).toBeLessThanOrEqual(1.5); }
  });
  it('toast text names the count and points to Max (Grok Bot)', () => {
    expect(alertText(2, batch([{ pr: '#1' }], 'merge #1'))).toBe('2 waiting for your approval with Max (Grok Bot) · merge #1');
  });
});

describe('browser notifications: only after Eric clicks "Enable alerts" once', () => {
  it('nothing prompts or notifies until enableAlerts runs', () => {
    const { N, shown } = fakeNotification('default');
    const s = memStore();
    expect(alertsOffer(N)).toBe('default');
    expect(notify(N, s, 'x')).toBe(false);
    expect(N.requestPermission).not.toHaveBeenCalled();
    expect(shown).toHaveLength(0);
  });
  it('the click asks once; granted turns alerts on and later rises notify', async () => {
    const { N, shown } = fakeNotification('default', 'granted');
    const s = memStore();
    expect(await enableAlerts(N, s)).toBe(true);
    expect(N.requestPermission).toHaveBeenCalledTimes(1);
    (N as unknown as { permission: string }).permission = 'granted';
    expect(alertsEnabled(N, s)).toBe(true);
    expect(notify(N, s, '2 waiting')).toBe(true);
    expect(shown).toEqual([{ title: 'Mindy Orbital', body: '2 waiting' }]);
  });
  it('denied leaves alerts off; blocked or unsupported hides the button', async () => {
    const { N } = fakeNotification('default', 'denied');
    const s = memStore();
    expect(await enableAlerts(N, s)).toBe(false);
    expect(s.m.size).toBe(0);
    expect(alertsOffer(fakeNotification('denied').N)).toBe('blocked');
    expect(alertsOffer(null)).toBe('unsupported');
    expect(await enableAlerts(null, s)).toBe(false);
  });
  it('permission granted elsewhere is not enough without Eric’s click on this page', () => {
    const { N, shown } = fakeNotification('granted');
    expect(notify(N, memStore(), 'x')).toBe(false);
    expect(shown).toHaveLength(0);
  });
});

describe('the scene is wired to these rules', () => {
  const src = scene();
  it('imports needs-alert.js and drives the count from the raw state once per poll', () => {
    expect(src).toMatch(/import \* as NA from '\.\/needs-alert\.js';/);
    expect(src).toMatch(/onWaiting\(NA\.waitingFrom\(s\)\);/);
    expect(src).toMatch(/NA\.nextAlert\(waitPrev, total, waitPrimed\)/); // total = batch + a pending Mac prompt (mac-approval.unit.test.ts)
  });
  it('never prompts on its own: requestPermission lives only in needs-alert.js, and enableAlerts runs only from the button', () => {
    expect(src).not.toMatch(/requestPermission/);
    expect(src.match(/NA\.enableAlerts\(/g)).toHaveLength(1);
    expect(src).toMatch(/getElementById\('alertsBtn'\)\.onclick = async \(\) => \{ await NA\.enableAlerts\(/);
  });
  it('gold header pulses with a Reduce-motion guard, and the Max (Grok Bot) tag lights the same way', () => {
    expect(src).toMatch(/\.pill\.alert\{[^}]*animation:orbNeedsPulse/);
    expect(src).toMatch(/\.lab3d\.dock\.waiting\{[^}]*animation:orbNeedsPulse/);
    expect(src).toMatch(/\.reduced \*,\.reduced \*::before,\.reduced \*::after\{animation:none!important/);
    expect(src).toMatch(/@media \(prefers-reduced-motion:reduce\)\{\*,\*::before,\*::after\{animation:none!important/);
    expect(src).toMatch(/NA\.bayGlow\(WAITING, reduced, t\)/);
  });
  it('"Open Max (Grok Bot)" is server-provided and hidden when unset', () => {
    expect(src).toMatch(/id=\\"rbLink\\"[^>]*hidden>Open Max \(Grok Bot\)</);
    expect(src).toMatch(/if \(RELEASE_CHAT\) \{ rb\.href = RELEASE_CHAT; rb\.hidden = false; \} else \{ rb\.hidden = true;/);
  });
  it('clicking Max (Grok Bot) opens the waiting items with the button; a stale batch is not shown as waiting', () => {
    expect(src).toMatch(/function panelBay\(d\) \{\n\s+if \(typeof WAITING === 'number' && WAITING > 0\) \{[^\n]*batchCard\(d\);/);
    expect(src).toMatch(/!batch\.items\.length \|\| !\(typeof WAITING === 'number' && WAITING > 0\)\) return;/);
  });
  it('no feed clears the alert, and leaving the page restores the tab title', () => {
    expect(src).toMatch(/off\.hidden = false; WAITING = null; MAC = 'none'; renderWaiting\(\);/); // the Mac prompt clears too
    expect(src).toMatch(/stopped = true; document\.title = BASE_TITLE;/);
  });
});
