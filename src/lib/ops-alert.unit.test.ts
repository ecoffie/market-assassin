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

describe('htmlToSlack — "what to do" survives', () => {
  it('keeps link URLs as Slack <url|label>, absolutising site-relative hrefs', async () => {
    const { htmlToSlack } = await import('./ops-alert');
    expect(htmlToSlack('<p>See <a href="https://getmindy.ai/admin/health?x=1&amp;y=2">View Full Status</a></p>'))
      .toBe('See <https://getmindy.ai/admin/health?x=1&y=2|View Full Status>');
    expect(htmlToSlack('<a href="/api/cron/health-check">run it</a>')).toBe('<https://getmindy.ai/api/cron/health-check|run it>');
  });
  it('drops non-http hrefs to their label and escapes text so it cannot forge links or mentions', async () => {
    const { htmlToSlack } = await import('./ops-alert');
    expect(htmlToSlack('<a href="javascript:alert(1)">click</a>')).toBe('click');
    expect(htmlToSlack('<p>count &lt; 5 &amp; <b>a</b> <!channel></p>')).toBe('count &lt; 5 &amp; a');
    expect(htmlToSlack('<pre>a &lt;b&gt;</pre>')).toBe('a &lt;b&gt;');
  });
  it('turns line-ending tags into newlines and list items into bullets', async () => {
    const { htmlToSlack } = await import('./ops-alert');
    expect(htmlToSlack('<ul><li>one</li><li>two</li></ul>')).toBe('• one\n• two');
  });
});

describe('truncateBody', () => {
  it('marks a cut body and never splits a link', async () => {
    const { truncateBody } = await import('./ops-alert');
    expect(truncateBody('short', 100)).toBe('short');
    const cut = truncateBody(`${'x'.repeat(80)} <https://getmindy.ai/a|label> tail`, 100);
    expect(cut.endsWith('… (truncated)')).toBe(true);
    expect(cut).not.toMatch(/<https:[^>]*$/m);
    expect(cut.length).toBeLessThanOrEqual(100);
  });
});

describe('ops channel — no SEO / leads fallback', () => {
  it('reads only SLACK_OPS_CHANNEL and SLACK_OPS_WEBHOOK_URL', async () => {
    const { opsTarget } = await import('./ops-alert');
    expect(opsTarget({ SLACK_BOT_TOKEN: 't', SEO_SLACK_CHANNEL: '#seo', SLACK_LEAD_WEBHOOK_URL: 'https://hooks/leads' } as NodeJS.ProcessEnv))
      .toEqual({ token: 't', channel: null, webhook: null });
    expect(opsTarget({ SLACK_BOT_TOKEN: 't', SLACK_OPS_CHANNEL: '#ops', SLACK_OPS_WEBHOOK_URL: 'https://hooks/ops' } as NodeJS.ProcessEnv))
      .toEqual({ token: 't', channel: '#ops', webhook: 'https://hooks/ops' });
  });
  it('with SLACK_OPS_CHANNEL unset but SLACK_OPS_WEBHOOK_URL set: delivers through the ops webhook only (never #seo/#leads)', async () => {
    const saved = { ...process.env };
    const calls: string[] = [];
    const realFetch = globalThis.fetch;
    globalThis.fetch = (async (u: string) => { calls.push(String(u)); return new Response('ok', { status: 200 }); }) as typeof fetch;
    try {
      process.env.SLACK_BOT_TOKEN = 't'; process.env.SEO_SLACK_CHANNEL = '#seo'; process.env.SLACK_LEAD_WEBHOOK_URL = 'https://hooks/leads';
      process.env.SLACK_OPS_WEBHOOK_URL = 'https://hooks/ops';
      delete process.env.SLACK_OPS_CHANNEL; delete process.env.NEXT_PUBLIC_SUPABASE_URL;
      const { sendOpsAlert } = await import('./ops-alert');
      expect(await sendOpsAlert({ subject: 'x', html: 'y' })).toEqual({ ok: true });
      expect(calls).toEqual(['https://hooks/ops']);
    } finally {
      globalThis.fetch = realFetch;
      process.env = saved;
    }
  });
  it('with neither SLACK_OPS_CHANNEL nor SLACK_OPS_WEBHOOK_URL: sends NOTHING (no fetch) and reports it', async () => {
    const saved = { ...process.env };
    const calls: string[] = [];
    const realFetch = globalThis.fetch;
    globalThis.fetch = (async (u: string) => { calls.push(String(u)); return new Response('{"ok":true}'); }) as typeof fetch;
    try {
      process.env.SLACK_BOT_TOKEN = 't'; process.env.SEO_SLACK_CHANNEL = '#seo'; process.env.SLACK_LEAD_WEBHOOK_URL = 'https://hooks/leads';
      delete process.env.SLACK_OPS_CHANNEL; delete process.env.SLACK_OPS_WEBHOOK_URL; delete process.env.NEXT_PUBLIC_SUPABASE_URL;
      const { sendOpsAlert } = await import('./ops-alert');
      expect(await sendOpsAlert({ subject: 'x', html: 'y' })).toEqual({ ok: false, error: 'SLACK_OPS_CHANNEL unset' });
      expect(calls).toEqual([]);
    } finally {
      globalThis.fetch = realFetch;
      process.env = saved;
    }
  });
});
