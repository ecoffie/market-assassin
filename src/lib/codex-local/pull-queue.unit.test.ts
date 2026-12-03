import { describe, expect, it } from 'vitest';
import {
  DONE_LABEL, MAX_BODY_CHARS, QUEUE_LABEL, REFUSED_LABEL, RUNNING_LABEL,
  buildPrompt, dailyCapReached, decide, formatResultComment, lockVerdict, LOCK_INIT_GRACE_MS, minimalEnv, parseAllowedAuthors, parseJobSpec, planRun, redact, refusalComment,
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
  it('passes only the allowlisted variables and never a credential', () => {
    const env = minimalEnv({
      PATH: '/usr/bin', HOME: '/Users/x', SUPABASE_SERVICE_ROLE_KEY: 'secret', GH_TOKEN: 'secret', STRIPE_SECRET_KEY: 'secret',
      OPENAI_API_KEY: 'secret', CRON_SECRET: 'secret', CODEX_HOME: '/Users/x/.codex',
    } as NodeJS.ProcessEnv);
    expect(Object.keys(env).sort()).toEqual(['CODEX_HOME', 'HOME', 'PATH']);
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
