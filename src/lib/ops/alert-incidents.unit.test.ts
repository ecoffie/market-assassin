import { describe, expect, it } from 'vitest';
import type { IncidentStore } from '@/lib/cron/watchdog-incidents';
import {
  incidentKey, needsPermanentFix, raiseAlert, recoverAbsent, recoverAlert, renderDigest,
  type AlertCondition, type OpsIncidentRow, type SendFn,
} from './alert-incidents';

function memStore() {
  const rows = new Map<string, OpsIncidentRow>();
  const store = {
    async list(source: string) { return [...rows.values()].filter((r) => r.source === source).map((r) => ({ ...r })); },
    async insertIfAbsent(row: OpsIncidentRow) { if (rows.has(row.incident_key)) return false; rows.set(row.incident_key, { ...row }); return true; },
    async compareAndSet(key: string, v: number, patch: Partial<OpsIncidentRow>) {
      const cur = rows.get(key);
      if (!cur || cur.version !== v) return false;
      rows.set(key, { ...cur, ...patch });
      return true;
    },
  };
  return { rows, store: store as unknown as IncidentStore };
}
function sender(ok = true) {
  const sent: Array<{ subject: string; html: string; alertKey: string; incidentKey: string }> = [];
  const send: SendFn = async (m) => { sent.push(m); return { ok }; };
  return { sent, send };
}
const at = (iso: string) => new Date(iso);
const C: AlertCondition = { key: 'credential:SAM_API_KEY', type: 'credential_rejected', owner: 'platform', severity: 'page', title: 'SAM_API_KEY rejected (401)', todo: 'Rotate the key: scripts/ops/rotate-key.ts SAM_API_KEY' };

describe('raiseAlert: one incident per condition', () => {
  it('opens once and pages once; an unchanged re-fire updates the same incident silently', async () => {
    const m = memStore(); const s = sender();
    const r1 = await raiseAlert(C, { store: m.store, send: s.send, now: at('2026-11-29T12:00:00Z') });
    const r2 = await raiseAlert(C, { store: m.store, send: s.send, now: at('2026-11-30T12:00:00Z') });
    expect([r1.event, r2.event]).toEqual(['opened', 'seen']);
    expect(s.sent).toHaveLength(1);
    expect(s.sent[0].html).toContain('What to do:');
    expect(m.rows.size).toBe(1);
    const row = m.rows.get(incidentKey(C.key))!;
    expect(row).toMatchObject({ status: 'open', observations: 2, owner_workstream: 'platform', severity: 'page', notify_pending: null, last_notified_event: 'opened' });
  });

  it('a material change (signature) re-notifies; counters must not be in the signature', async () => {
    const m = memStore(); const s = sender();
    await raiseAlert(C, { store: m.store, send: s.send, now: at('2026-11-29T12:00:00Z') });
    const r = await raiseAlert({ ...C, title: 'SAM_API_KEY rejected (403)' }, { store: m.store, send: s.send, now: at('2026-11-29T15:00:00Z') });
    expect(r.event).toBe('changed');
    expect(s.sent.map((x) => x.subject)).toEqual(['New: SAM_API_KEY rejected (401)', 'Changed: SAM_API_KEY rejected (403)']);
  });

  it('digest and log severities never post', async () => {
    const m = memStore(); const s = sender();
    const r = await raiseAlert({ ...C, key: 'dod-lag', severity: 'digest', title: 'DoD data 95 days behind', todo: 'Expected ~90-day publication delay; no action' }, { store: m.store, send: s.send, now: at('2026-11-29T12:00:00Z') });
    expect(r).toMatchObject({ event: 'opened', notified: false });
    expect(s.sent).toHaveLength(0);
  });

  it('refuses a condition that cannot say what to do', async () => {
    const m = memStore(); const s = sender();
    await expect(raiseAlert({ ...C, todo: '' }, { store: m.store, send: s.send, now: at('2026-11-29T12:00:00Z') })).rejects.toThrow(/what to do/);
  });

  it('a failed post is retried on the next observation, not lost', async () => {
    const m = memStore(); const bad = sender(false); const good = sender(true);
    await raiseAlert(C, { store: m.store, send: bad.send, now: at('2026-11-29T12:00:00Z') });
    expect(m.rows.get(incidentKey(C.key))!.notify_pending).toBe('opened');
    const r = await raiseAlert(C, { store: m.store, send: good.send, now: at('2026-11-29T13:00:00Z') });
    expect(r).toMatchObject({ event: 'seen', notified: true });
    expect(good.sent[0].subject).toBe('New: SAM_API_KEY rejected (401)');
    expect(m.rows.get(incidentKey(C.key))!.notify_pending).toBeNull();
  });
});

describe('recovery closes the loop', () => {
  it('closes as self_recovered with ONE recovered message; a second recover is a no-op', async () => {
    const m = memStore(); const s = sender();
    await raiseAlert(C, { store: m.store, send: s.send, now: at('2026-11-29T12:00:00Z') });
    const r = await recoverAlert(C.key, { store: m.store, send: s.send, now: at('2026-11-29T18:00:00Z') });
    const again = await recoverAlert(C.key, { store: m.store, send: s.send, now: at('2026-11-29T19:00:00Z') });
    expect(r).toEqual({ recovered: true, notified: true, resolution: 'self_recovered' });
    expect(again.recovered).toBe(false);
    expect(s.sent.map((x) => x.subject)).toEqual(['New: SAM_API_KEY rejected (401)', 'Recovered: SAM_API_KEY rejected (401)']);
    expect(m.rows.get(incidentKey(C.key))).toMatchObject({ status: 'resolved', resolved_at: '2026-11-29T18:00:00.000Z' });
  });

  it('a linked fix PR closes as fix_pr', async () => {
    const m = memStore(); const s = sender();
    await raiseAlert(C, { store: m.store, send: s.send, now: at('2026-11-29T12:00:00Z') });
    const k = incidentKey(C.key);
    m.rows.set(k, { ...m.rows.get(k)!, fix_pr: 'https://github.com/ecoffie/market-assassin/pull/1' });
    expect((await recoverAlert(C.key, { store: m.store, send: s.send, now: at('2026-11-29T18:00:00Z') })).resolution).toBe('fix_pr');
  });

  it('recoverAbsent closes only the keys under the prefix that are no longer failing', async () => {
    const m = memStore(); const s = sender();
    const d = { store: m.store, send: s.send, now: at('2026-11-29T12:00:00Z') };
    await raiseAlert({ ...C, key: 'credential:A', title: 'A' }, d);
    await raiseAlert({ ...C, key: 'credential:B', title: 'B' }, d);
    await raiseAlert({ ...C, key: 'url:x', title: 'X' }, d);
    expect(await recoverAbsent('credential:', new Set(['credential:B']), d)).toEqual(['credential:A']);
    expect(m.rows.get(incidentKey('credential:B'))!.status).toBe('open');
    expect(m.rows.get(incidentKey('url:x'))!.status).toBe('open');
  });
});

describe('repeat offenders become work', () => {
  it('3 openings in 7 days with no fix PR = needs a permanent fix (in the alert and the digest); a fix PR clears it', async () => {
    const m = memStore(); const s = sender();
    for (const day of ['2026-11-23', '2026-11-25', '2026-11-27']) {
      await raiseAlert(C, { store: m.store, send: s.send, now: at(`${day}T12:00:00Z`) });
      await recoverAlert(C.key, { store: m.store, send: s.send, now: at(`${day}T18:00:00Z`) });
    }
    const row = m.rows.get(incidentKey(C.key))!;
    expect(row.fired_at).toHaveLength(3);
    expect(needsPermanentFix(row, at('2026-11-28T12:00:00Z'))).toBe(true);
    expect(s.sent.find((x) => x.subject === 'Back again: SAM_API_KEY rejected (401)' && x.html.includes('Needs a permanent fix'))).toBeTruthy();
    const digest = renderDigest([...m.rows.values()], [], at('2026-11-28T12:00:00Z'), false)!;
    expect(digest.html).toContain('Needs a permanent fix (1)');
    expect(needsPermanentFix({ ...row, fix_pr: 'https://github.com/ecoffie/market-assassin/pull/9' }, at('2026-11-28T12:00:00Z'))).toBe(false);
    expect(needsPermanentFix(row, at('2026-12-02T13:00:00Z'))).toBe(false); // the first opening left the window
  });
});

describe('digest', () => {
  const base = { source: 'ops-alert', kind: 't', job_name: null, signature: null, processing_counts: {}, notified_counts: {}, suppression_counts: {}, last_notified_at: null, last_notified_event: null, notify_pending: null, notify_attempts: 0, version: 1 };
  const NOW = at('2026-11-30T13:00:00Z');
  it('a quiet day posts nothing; the weekly summary always posts', () => {
    expect(renderDigest([], [], NOW, false)).toBeNull();
    const w = renderDigest([], [], NOW, true)!;
    expect(w.html).toContain('Last 7 days');
    expect(w.html).toContain('Mean time to resolve: n/a');
  });
  it('lists open incidents with owner and what to do; weekly counts sent, opened/closed, MTTR and fix-PR closures', () => {
    const rows = [
      { ...base, incident_key: 'ops:a', status: 'open', last_detail: 'A broken', owner_workstream: 'data-core', severity: 'page', todo: 'run X', opened_at: '2026-11-29T13:00:00Z', last_seen_at: '2026-11-30T12:00:00Z', resolved_at: null, observations: 3 },
      { ...base, incident_key: 'ops:b', status: 'resolved', last_detail: 'B broken', owner_workstream: 'platform', severity: 'page', todo: 'run Y', opened_at: '2026-11-28T13:00:00Z', last_seen_at: '2026-11-28T17:00:00Z', resolved_at: '2026-11-28T17:00:00Z', observations: 1, resolution: 'fix_pr', fix_pr: 'https://github.com/ecoffie/market-assassin/pull/7' },
    ] as OpsIncidentRow[];
    const fires = [{ alert_key: 'a', ok: true, sent_at: '2026-11-29T13:00:00Z' }, { alert_key: 'a', ok: false, sent_at: '2026-11-29T13:00:00Z' }, { alert_key: 'b', ok: true, sent_at: '2026-11-28T13:00:00Z' }];
    const d = renderDigest(rows, fires, NOW, true)!;
    expect(d.html).toContain('Open incidents (1)');
    expect(d.html).toContain('→ run X');
    expect(d.html).toContain('data-core');
    expect(d.html).toContain('Alerts sent: 2 (1 failed to deliver)');
    expect(d.html).toContain('Incidents opened: 2 · closed: 1');
    expect(d.html).toContain('Mean time to resolve: 4h');
    expect(d.html).toContain('Closed by a fix PR: 1 (B broken)');
  });
});
