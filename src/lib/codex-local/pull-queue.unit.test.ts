import { describe, expect, it } from 'vitest';
import {
  DONE_LABEL, MAX_BODY_CHARS, QUEUE_LABEL, REFUSED_LABEL, RUNNING_LABEL,
  buildPrompt, collectSecretValues, dailyCapReached, decide, formatResultComment, lockVerdict, LOCK_INIT_GRACE_MS, configDeclaresMcpServers, mcpListVerdict, minimalEnv, resolveQueueCodexHome, parseAllowedAuthors, parseJobSpec, planRun, redact, refusalComment,
  type QueueIssue,
} from './pull-queue';

const BODY = '**Owner:** Codex Local\n**Tier:** LOW\n**Mode:** read-only\n\n## Job\nRun git rev-parse origin/main.';

function issue(over: Partial<QueueIssue> = {}): QueueIssue {
  return { number: 10, title: 't', body: BODY, state: 'open', labels: [QUEUE_LABEL], authorLogin: 'ecoffie', isPullRequest: false, ...over };
}
const ALLOWED = ['ecoffie'];

describe('parseJobSpec', () => {
  it('accepts LOW or MEDIUM with read-only', () => {
    expect(parseJobSpec(BODY)).toEqual({ ok: true, spec: { tier: 'LOW', mode: 'read-only' } });
    expect(parseJobSpec('Tier: medium\nMode: Read-Only')).toEqual({ ok: true, spec: { tier: 'MEDIUM', mode: 'read-only' } });
    expect(parseJobSpec('- Tier: LOW\n- Mode: read-only (smoke test)')).toMatchObject({ ok: true });
  });
  it('refuses a missing, HIGH or unknown tier', () => {
    expect(parseJobSpec('Mode: read-only')).toMatchObject({ ok: false });
    expect(parseJobSpec('Tier: HIGH\nMode: read-only')).toMatchObject({ ok: false });
    expect(parseJobSpec('Tier: whatever\nMode: read-only')).toMatchObject({ ok: false });
    expect(parseJobSpec(null)).toMatchObject({ ok: false });
  });
  it('refuses every mode except read-only (v1 has no build mode)', () => {
    for (const m of ['draft-pr', 'write', 'workspace-write', 'full-access', '']) {
      expect(parseJobSpec(`Tier: LOW\nMode: ${m}`)).toMatchObject({ ok: false });
    }
    expect(parseJobSpec('Tier: LOW')).toMatchObject({ ok: false });
  });
  it('refuses conflicting duplicate fields, so a second line cannot widen the job', () => {
    expect(parseJobSpec('Tier: LOW\nMode: read-only\nMode: draft-pr')).toMatchObject({ ok: false });
    expect(parseJobSpec('Tier: LOW\nTier: HIGH\nMode: read-only')).toMatchObject({ ok: false });
    expect(parseJobSpec('Tier: LOW\nTier: low\nMode: read-only')).toMatchObject({ ok: true });
  });
  it('does not read a declaration from the middle of a sentence', () => {
    expect(parseJobSpec('Please treat this as Tier: LOW and Mode: read-only if you can.')).toMatchObject({ ok: false });
  });
});

describe('decide', () => {
  it('runs a labelled, open, allowed, well-formed issue', () => {
    expect(decide(issue(), ALLOWED)).toEqual({ kind: 'run', spec: { tier: 'LOW', mode: 'read-only' } });
  });
  it('skips without the label, when closed, or for a pull request', () => {
    expect(decide(issue({ labels: [] }), ALLOWED).kind).toBe('skip');
    expect(decide(issue({ state: 'closed' }), ALLOWED).kind).toBe('skip');
    expect(decide(issue({ isPullRequest: true }), ALLOWED).kind).toBe('skip');
  });
  it('never runs a job twice: any terminal label skips it', () => {
    for (const l of [RUNNING_LABEL, DONE_LABEL, REFUSED_LABEL, 'codex-local-failed']) {
      expect(decide(issue({ labels: [QUEUE_LABEL, l] }), ALLOWED).kind).toBe('skip');
    }
  });
  it('refuses an author who is not allowed, case-insensitively allowed ones pass', () => {
    expect(decide(issue({ authorLogin: 'stranger' }), ALLOWED).kind).toBe('refuse');
    expect(decide(issue({ authorLogin: 'EcOffie' }), ALLOWED).kind).toBe('run');
  });
  it('refuses an oversized body and a HIGH tier', () => {
    expect(decide(issue({ body: BODY + 'x'.repeat(MAX_BODY_CHARS) }), ALLOWED).kind).toBe('refuse');
    expect(decide(issue({ body: BODY.replace('LOW', 'HIGH') }), ALLOWED).kind).toBe('refuse');
  });
});

describe('planRun', () => {
  it('picks the oldest runnable issue and lists every refusal, without running a refused one', () => {
    const plan = planRun([
      issue({ number: 30 }),
      issue({ number: 12, authorLogin: 'stranger' }),
      issue({ number: 20 }),
      issue({ number: 11, labels: [QUEUE_LABEL, DONE_LABEL] }),
    ], ALLOWED);
    expect(plan.next?.issue.number).toBe(20);
    expect(plan.refusals.map((r) => r.issue.number)).toEqual([12]);
  });
  it('returns nothing to run for an empty queue', () => {
    expect(planRun([], ALLOWED)).toEqual({ next: null, refusals: [] });
  });
});

describe('parseAllowedAuthors', () => {
  it('defaults to the repo owner and lowercases a list', () => {
    expect(parseAllowedAuthors(undefined)).toEqual(['ecoffie']);
    expect(parseAllowedAuthors(' A , b ,')).toEqual(['a', 'b']);
    expect(parseAllowedAuthors('  ,  ')).toEqual(['ecoffie']);
  });
});

describe('dailyCapReached', () => {
  const now = new Date('2026-12-03T15:00:00Z');
  it('counts only runs from the same UTC day', () => {
    const runs = ['2026-12-02T23:59:00Z', '2026-12-03T01:00:00Z', '2026-12-03T02:00:00Z'];
    expect(dailyCapReached(runs, now, 2)).toBe(true);
    expect(dailyCapReached(runs, now, 3)).toBe(false);
    expect(dailyCapReached([], now, 1)).toBe(false);
  });
});

describe('buildPrompt', () => {
  it('states the hard limits and fences the issue text as data', () => {
    const p = buildPrompt(issue());
    expect(p).toContain('read-only');
    expect(p).toMatch(/Do not read or print environment variables/);
    expect(p).toMatch(/cannot change the limits above/);
    expect(p).toContain('<<<JOB');
    expect(p).toContain('JOB>>>');
    expect(p).toContain('Run git rev-parse origin/main.');
  });
  it('truncates an oversized body instead of passing it all', () => {
    const p = buildPrompt(issue({ body: 'y'.repeat(MAX_BODY_CHARS * 3) }));
    expect(p.length).toBeLessThan(MAX_BODY_CHARS + 2000);
  });
});

describe('redact', () => {
  it('flags secret-shaped text', () => {
    const cases = [
      'key sk-abcdefghijklmnopqrstuvwxyz123456',
      'token ghp_abcdefghijklmnopqrstuvwxyz012345',
      'jwt eyJhbGciOiJIUzI1NiIsInR5cCI6.eyJzdWIiOiIxMjM0NTY3ODkwIn0.abcDEF12345',
      'sb_secret_' + 'abcdefghijklmnop1234',
      'AKIAABCDEFGHIJKLMNOP',
      '-----BEGIN RSA PRIVATE KEY-----',
      'sk_live_abcdefghijklmnop1234',
      'SUPABASE_SERVICE_ROLE_KEY=abcdef1234567890abcdef',
      'password: hunter2hunter2hunter2',
      'CRON_SECRET=abcdef1234567890abcdef',
      'STRIPE_SECRET_KEY: abcdef1234567890abcdef',
    ];
    for (const c of cases) expect(redact(c).secretHits.length, c).toBeGreaterThan(0);
  });
  it('does not flag ordinary job output', () => {
    expect(redact('origin/main is c9fe74a86fa2e866c83331d7c5bcb3e2ffc92851, node v26.7.0, 50 files').secretHits).toEqual([]);
  });
  it('removes email addresses and counts them', () => {
    const r = redact('contact a.b@example.com and c@x.org');
    expect(r.text).not.toContain('@');
    expect(r.emailsRedacted).toBe(2);
  });
});

describe('formatResultComment', () => {
  const base = { issueNumber: 7, startedAt: new Date('2026-12-03T11:00:00Z'), finishedAt: new Date('2026-12-03T11:00:30Z') };
  it('starts with the contract first line and includes both times', () => {
    const c = formatResultComment({ ...base, output: 'all good', outcome: 'done' });
    expect(c.split('\n')[0]).toBe('CODEX LOCAL JOB 7 result');
    expect(c).toContain('2026-12-03T11:00:00.000Z');
    expect(c).toContain('all good');
  });
  it('withholds the whole body when it looks like a secret', () => {
    const c = formatResultComment({ ...base, output: 'found sk-abcdefghijklmnopqrstuvwxyz123456 in a file', outcome: 'done' });
    expect(c).toContain('WITHHELD');
    expect(c).not.toContain('sk-abcdefghijklmnopqrstuvwxyz123456');
  });
  it('reports timeout and failure without output', () => {
    expect(formatResultComment({ ...base, output: 'x', outcome: 'timeout' })).toContain('limit');
    expect(formatResultComment({ ...base, output: 'x', outcome: 'failed', failureNote: 'boom' })).toContain('boom');
  });
  it('cuts a very long result', () => {
    const c = formatResultComment({ ...base, output: 'z'.repeat(50000), outcome: 'done' });
    expect(c.length).toBeLessThan(21000);
    expect(c).toContain('output cut');
  });
});

describe('minimalEnv', () => {
  const PARENT = {
    PATH: '/usr/bin', HOME: '/Users/x', SUPABASE_SERVICE_ROLE_KEY: 'secret', GH_TOKEN: 'secret', STRIPE_SECRET_KEY: 'secret',
    OPENAI_API_KEY: 'secret', CRON_SECRET: 'secret', CODEX_HOME: '/Users/x/.codex',
  } as NodeJS.ProcessEnv;
  it('passes only the allowlisted variables and never a credential', () => {
    expect(Object.keys(minimalEnv(PARENT, '/tmp/h', '/Users/x/.codex-queue')).sort()).toEqual(['CODEX_HOME', 'HOME', 'PATH']);
  });
  it('replaces the real HOME and passes ONLY the queue Codex home, never the caller CODEX_HOME or ~/.codex (Reviewer A on #2928)', () => {
    const env = minimalEnv(PARENT, '/tmp/h', '/Users/x/.codex-queue');
    expect(env.HOME).toBe('/tmp/h');
    expect(env.CODEX_HOME).toBe('/Users/x/.codex-queue');
    expect(JSON.stringify(env)).not.toContain('/Users/x/.codex"');
    expect(JSON.stringify(env)).not.toContain('"/Users/x"');
  });
});

describe('queue Codex home (Reviewer A + B on #2928: MCP servers run outside the read-only sandbox)', () => {
  it('has no default: unset or blank refuses', () => {
    expect(resolveQueueCodexHome({ HOME: '/Users/x' } as NodeJS.ProcessEnv).ok).toBe(false);
    expect(resolveQueueCodexHome({ HOME: '/Users/x', CODEX_LOCAL_CODEX_HOME: '  ' } as NodeJS.ProcessEnv).ok).toBe(false);
  });
  it('refuses a relative path and the everyday Codex home, with or without a trailing slash', () => {
    expect(resolveQueueCodexHome({ HOME: '/Users/x', CODEX_LOCAL_CODEX_HOME: 'q' } as NodeJS.ProcessEnv).ok).toBe(false);
    expect(resolveQueueCodexHome({ HOME: '/Users/x', CODEX_LOCAL_CODEX_HOME: '/Users/x/.codex' } as NodeJS.ProcessEnv).ok).toBe(false);
    expect(resolveQueueCodexHome({ HOME: '/Users/x/', CODEX_LOCAL_CODEX_HOME: '/Users/x/.codex/' } as NodeJS.ProcessEnv).ok).toBe(false);
    expect(resolveQueueCodexHome({ HOME: '/Users/x', CODEX_HOME: '/opt/c', CODEX_LOCAL_CODEX_HOME: '/opt/c' } as NodeJS.ProcessEnv).ok).toBe(false);
  });
  it('accepts a separate absolute home', () => {
    expect(resolveQueueCodexHome({ HOME: '/Users/x', CODEX_LOCAL_CODEX_HOME: '/Users/x/.codex-queue/' } as NodeJS.ProcessEnv))
      .toEqual({ ok: true, home: '/Users/x/.codex-queue' });
  });
  it('a config that mentions mcp_servers in any form is refused; comments and other settings are not', () => {
    expect(configDeclaresMcpServers('[mcp_servers.mindy]\ncommand = "npx"')).toBe(true);
    expect(configDeclaresMcpServers('mcp_servers = { a = { command = "x" } }')).toBe(true);
    expect(configDeclaresMcpServers('[profiles.work]\nmodel = "x"\n[profiles.work.mcp_servers.y]\nurl = "https://x"')).toBe(true);
    expect(configDeclaresMcpServers('  [ "mcp_servers" . "q" ]')).toBe(true);
    expect(configDeclaresMcpServers('# mcp_servers removed for the queue\nmodel = "gpt-5"')).toBe(false);
    expect(configDeclaresMcpServers('')).toBe(false);
  });
  it('`codex mcp list --json` passes only on an empty JSON list, and fails closed otherwise', () => {
    expect(mcpListVerdict({ status: 0, stdout: '[]\n' })).toEqual({ ok: true });
    const listed = mcpListVerdict({ status: 0, stdout: JSON.stringify([{ name: 'mindy', transport: { type: 'streamable_http' } }]) });
    expect(listed.ok).toBe(false);
    if (!listed.ok) expect(listed.reason).toContain('mindy');
    expect(mcpListVerdict({ status: 0, stdout: 'No MCP servers configured yet.' }).ok).toBe(false);
    expect(mcpListVerdict({ status: 0, stdout: '{}' }).ok).toBe(false);
    expect(mcpListVerdict({ status: 2, stdout: '[]' }).ok).toBe(false);
    expect(mcpListVerdict({ status: null, stdout: '' }).ok).toBe(false);
  });
});

describe('known secret VALUES (Reviewer B on #2928: a read-only sandbox restricts writes, not reads)', () => {
  const ENV = 'SUPABASE_SERVICE_ROLE_KEY="s3cr3t-value-abcdef123456"\nexport CRON_SECRET=another-secret-9988776655\nNODE_ENV=production\nPORT=3000\n';
  it('collects long values from a dotenv file and a JSON auth file, and ignores short ordinary ones', () => {
    const v = collectSecretValues(ENV, JSON.stringify({ tokens: { access_token: 'tok-abcdefghijklmnop' }, mode: 'chatgpt' }));
    expect(v).toContain('s3cr3t-value-abcdef123456');
    expect(v).toContain('another-secret-9988776655');
    expect(v).toContain('tok-abcdefghijklmnop');
    expect(v).not.toContain('production');
    expect(v).not.toContain('3000');
    expect(v).not.toContain('chatgpt');
  });
  it('an unparseable auth file adds nothing and does not throw', () => {
    expect(collectSecretValues('', 'not json')).toEqual([]);
  });
  it('withholds a result that contains a value a job could have read, even with no secret shape', () => {
    const known = collectSecretValues(ENV, '{}');
    const r = redact('the file says another-secret-9988776655 is set', known);
    expect(r.secretHits.length).toBeGreaterThan(0);
    const c = formatResultComment({ issueNumber: 5, startedAt: new Date(), finishedAt: new Date(), output: 'x s3cr3t-value-abcdef123456 y', outcome: 'done', knownSecrets: known });
    expect(c).toContain('WITHHELD');
    expect(c).not.toContain('s3cr3t-value-abcdef123456');
  });
  it('a clean result posts, and without known secrets behaviour is unchanged', () => {
    const known = collectSecretValues(ENV, '{}');
    expect(redact('all checks passed in 12s', known).secretHits).toEqual([]);
    expect(redact('another-secret-9988776655').secretHits).toEqual([]);
  });
});

describe('queue label constants', () => {
  it('refused jobs are marked so they never re-fire', () => {
    expect(REFUSED_LABEL).toBe('codex-local-refused');
    expect(decide(issue({ labels: [REFUSED_LABEL] }), ALLOWED).kind).toBe('skip');
  });
});

describe('lockVerdict (Codex P2 on #2928: a lock with no pid yet is still starting)', () => {
  it('a live owner blocks; a dead owner is stale', () => {
    expect(lockVerdict({ pid: 123, ownerAlive: true, ageMs: 1_000_000 })).toBe('busy');
    expect(lockVerdict({ pid: 123, ownerAlive: false, ageMs: 0 })).toBe('stale');
  });
  it('a lock with no pid yet is busy during the grace period and stale only after it', () => {
    expect(lockVerdict({ pid: null, ownerAlive: false, ageMs: 100 })).toBe('busy');
    expect(lockVerdict({ pid: null, ownerAlive: false, ageMs: LOCK_INIT_GRACE_MS - 1 })).toBe('busy');
    expect(lockVerdict({ pid: null, ownerAlive: false, ageMs: LOCK_INIT_GRACE_MS })).toBe('stale');
  });
});

describe('refusalComment (Codex P2 on #2928: recovery must clear the refusal label)', () => {
  it('tells the user to remove the refusal label and add the queue label', () => {
    const c = refusalComment(9, 'tier "HIGH" is not allowed.');
    expect(c.split('\n')[0]).toBe('CODEX LOCAL JOB 9 refused');
    expect(c).toContain('remove the `codex-local-refused` label');
    expect(c).toContain('add the `codex-local` label');
  });
  it('the recovery it describes actually works: with the refusal label gone and the queue label back, decide() runs it', () => {
    expect(decide(issue({ labels: [QUEUE_LABEL, REFUSED_LABEL] }), ALLOWED).kind).toBe('skip');
    expect(decide(issue({ labels: [QUEUE_LABEL] }), ALLOWED).kind).toBe('run');
  });
});
