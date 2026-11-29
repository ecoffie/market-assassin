import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { recordAlertOutcome } from './ops-alert';

function store(fail: 'none' | 'insert' | 'throw' = 'none') {
  const inserts: Array<Record<string, unknown>> = [];
  const upserts: Array<Record<string, unknown>> = [];
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const client: any = {
    from(table: string) {
      return {
        insert: async (v: Record<string, unknown>) => {
          if (fail === 'throw') throw new Error('db down');
          inserts.push({ table, ...v });
          return { error: fail === 'insert' ? { message: 'relation does not exist' } : null };
        },
        upsert: async (v: Record<string, unknown>) => { upserts.push({ table, ...v }); return { error: null }; },
      };
    },
  };
  return { client, inserts, upserts };
}

const ARGS = { subject: 'X stale', html: '<p>x</p>', dedupe: { key: 'k1', fingerprint: 'fp1' } };

describe('recordAlertOutcome — the record of what was sent', () => {
  it('a delivered alert writes one fires row AND commits its dedupe state', async () => {
    const s = store();
    await recordAlertOutcome(ARGS, { ok: true, transport: 'bot', channel: '#ops' }, s.client);
    expect(s.inserts).toEqual([expect.objectContaining({ table: 'ops_alert_fires', alert_key: 'k1', subject: 'X stale', ok: true, transport: 'bot', channel: '#ops', error: null })]);
    expect(s.upserts).toEqual([expect.objectContaining({ table: 'ops_alert_state', alert_key: 'k1', fingerprint: 'fp1' })]);
  });

  it('a FAILED post is logged as failed and does NOT commit dedupe state (so the next run retries, not a 72h silence)', async () => {
    const s = store();
    await recordAlertOutcome(ARGS, { ok: false, error: 'channel_not_found', transport: 'bot', channel: '#ops' }, s.client);
    expect(s.inserts).toEqual([expect.objectContaining({ ok: false, error: 'channel_not_found' })]);
    expect(s.upserts).toHaveLength(0);
  });

  it('an alert with no dedupe key still records its fires row (alertKey or null)', async () => {
    const s = store();
    await recordAlertOutcome({ subject: 'S', html: '', alertKey: 'freshness:dibbs' }, { ok: true, transport: 'webhook', channel: 'webhook' }, s.client);
    expect(s.inserts[0]).toMatchObject({ alert_key: 'freshness:dibbs' });
    await recordAlertOutcome({ subject: 'S', html: '' }, { ok: true, transport: 'webhook', channel: 'webhook' }, s.client);
    expect(s.inserts[1]).toMatchObject({ alert_key: null });
    expect(s.upserts).toHaveLength(0);
  });

  it('never throws and never blocks: a missing table, a throwing client or no store at all are all skipped', async () => {
    await expect(recordAlertOutcome(ARGS, { ok: true, transport: 'bot', channel: '#ops' }, store('insert').client)).resolves.toBeUndefined();
    await expect(recordAlertOutcome(ARGS, { ok: true, transport: 'bot', channel: '#ops' }, store('throw').client)).resolves.toBeUndefined();
    await expect(recordAlertOutcome(ARGS, { ok: true, transport: 'bot', channel: '#ops' }, null)).resolves.toBeUndefined();
  });
});

describe('every shouldSendAlert caller commits through sendOpsAlert({ dedupe })', () => {
  // shouldSendAlert is read-only; a caller that gates on it without passing `dedupe` would re-send every run.
  function walk(dir: string, out: string[] = []): string[] {
    for (const f of readdirSync(dir)) {
      const p = join(dir, f);
      if (statSync(p).isDirectory()) walk(p, out);
      else if (/\.tsx?$/.test(f) && !/\.test\.tsx?$/.test(f)) out.push(p);
    }
    return out;
  }
  const callers = walk(join(process.cwd(), 'src')).filter((p) => !p.endsWith('ops-alert-dedup.ts') && /await shouldSendAlert\(/.test(readFileSync(p, 'utf8')));
  it('finds the callers', () => expect(callers.length).toBeGreaterThanOrEqual(8));
  it.each(callers.map((p) => [p.slice(process.cwd().length + 1)]))('%s passes dedupe to sendOpsAlert', (rel) => {
    const src = readFileSync(join(process.cwd(), rel), 'utf8');
    expect(src.split('await shouldSendAlert(').length - 1).toBeLessThanOrEqual(src.split('dedupe: {').length - 1);
  });
});
