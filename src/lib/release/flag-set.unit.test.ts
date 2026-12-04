import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { classifyValue, ledgerValue, setFlag, validate, type FlagDeps, type FlagRequest } from './flag-set';

const LINKED = JSON.stringify({ projectId: 'prj_x', orgId: 'team_y', projectName: 'market-assassin' });
// Fixed clock for the ledger timestamp; the setFlag deps take an injected now.
const FIXED_NOW = new Date('2026-11-29T09:02:00Z');

function deps(o: { project?: string | null; existing?: string[] } = {}) {
  const names = new Set(o.existing ?? []);
  const ledger: string[] = [];
  const d: FlagDeps = {
    projectJson: () => (o.project === undefined ? LINKED : o.project),
    existingNames: () => [...names],
    remove: vi.fn((n: string) => { names.delete(n); }),
    add: vi.fn((n: string) => { names.add(n); }),
    servingSha: async () => 'a5f2375138e10ed92a930bd5deefe41c5087352f',
    appendLedger: (l) => ledger.push(l),
    operator: () => 'claude-local',
    now: () => FIXED_NOW,
  };
  return { d, ledger, names };
}
const REQ: FlagRequest = { name: 'PURSUIT_OUTCOMES', value: 'on', env: 'production', approval: 'Eric: "turn on pursuit outcomes" · Agent 4 verdict #2700 PASS' };

describe('setFlag', () => {
  it('adds, records a public-safe ledger line, and says it is NOT live until the next production build (never redeploys)', async () => {
    const { d, ledger } = deps();
    const r = await setFlag(REQ, d);
    expect(r.ok).toBe(true);
    expect(d.add).toHaveBeenCalledWith('PURSUIT_OUTCOMES', 'production', 'on');
    expect(ledger).toEqual(['| 2026-11-29T09:02:00.000Z | `PURSUIT_OUTCOMES` | production | added | boolean: `on` | Eric: "turn on pursuit outcomes" · Agent 4 verdict #2700 PASS | claude-local |']);
    expect(r.lines.join('\n')).toMatch(/NOT LIVE YET: production is serving a5f2375138e1[\s\S]*NEXT production build[\s\S]*never redeploys/);
  });
  it('refuses an existing variable without --replace; with --replace removes then adds and records "replaced"', async () => {
    const a = deps({ existing: ['PURSUIT_OUTCOMES'] });
    expect((await setFlag(REQ, a.d)).lines[0]).toMatch(/already exists in production — pass --replace/);
    expect(a.d.add).not.toHaveBeenCalled();
    const b = deps({ existing: ['PURSUIT_OUTCOMES'] });
    expect((await setFlag({ ...REQ, replace: true }, b.d)).ok).toBe(true);
    expect(b.d.remove).toHaveBeenCalledWith('PURSUIT_OUTCOMES', 'production');
    expect(b.ledger[0]).toMatch(/\| replaced \|/);
  });
  it('refuses "*" for an *_ALLOWLIST / *_ACCOUNTS variable unless --allow-star', async () => {
    const star = { ...REQ, name: 'PURSUIT_OUTCOMES_ALLOWLIST', value: '*' };
    const r = await setFlag(star, deps().d);
    expect(r.ok).toBe(false);
    expect(r.lines[0]).toMatch(/opens it to EVERYONE/);
    const ok = deps();
    expect((await setFlag({ ...star, allowStar: true }, ok.d)).ok).toBe(true);
    expect(ok.ledger[0]).toMatch(/star: `\*` \(everyone\)/);
  });
  it('an allowlist of emails is recorded as a count — no address reaches the public ledger', async () => {
    const { d, ledger } = deps();
    await setFlag({ ...REQ, name: 'PURSUIT_OUTCOMES_ALLOWLIST', value: 'a@x.com,b@y.org' }, d);
    expect(ledger[0]).toMatch(/list: list of 2 entries \(not recorded\)/);
    expect(ledger[0]).not.toMatch(/@/);
  });
  it('refuses the wrong or missing project link, a bad name, a missing approval, and an email in the approval', () => {
    expect(validate(REQ, null)[0]).toMatch(/no \.vercel\/project\.json/);
    expect(validate(REQ, JSON.stringify({ projectName: 'cai-language-guardrails' }))[0]).toMatch(/not market-assassin/);
    expect(validate({ ...REQ, name: 'pursuit-outcomes' }, LINKED)[0]).toMatch(/UPPER_SNAKE_CASE/);
    expect(validate({ ...REQ, approval: '' }, LINKED)[0]).toMatch(/--approval is required/);
    expect(validate({ ...REQ, approval: 'approved by eric@example.com per chat' }, LINKED)[0]).toMatch(/must not contain an email/);
  });
  it('fails without recording when the variable is not listed after the add', async () => {
    const { d, ledger } = deps();
    d.add = vi.fn();
    expect((await setFlag(REQ, d)).ok).toBe(false);
    expect(ledger).toEqual([]);
  });
});

describe('value classes', () => {
  it('secrets by name are never recorded; free text is a length only', () => {
    expect(classifyValue('STRIPE_SECRET_KEY', 'sk_live_x')).toBe('secret');
    expect(ledgerValue('secret', 'sk_live_x')).toBe('secret (not recorded)');
    expect(classifyValue('SOME_MODE', 'shadow')).toBe('text');
    expect(ledgerValue('text', 'shadow')).toBe('text, 6 chars (not recorded)');
    expect(classifyValue('LIMIT_N', '25')).toBe('integer');
  });
});

describe('the script never deploys', () => {
  it('no deploy / redeploy / promote / rollback / --prod call anywhere in the runner or the library', () => {
    for (const f of ['scripts/release/flag-set.ts', 'src/lib/release/flag-set.ts']) {
      const src = readFileSync(join(process.cwd(), f), 'utf8').replace(/\/\*\*[\s\S]*?\*\//g, '').replace(/\/\/[^\n]*/g, '');
      expect(src, f).not.toMatch(/['"`](deploy|redeploy|promote|rollback|--prod)['"`]/);
    }
  });
  it('the value goes to vercel on stdin, never as an argument', () => {
    const src = readFileSync(join(process.cwd(), 'scripts/release/flag-set.ts'), 'utf8');
    expect(src).toMatch(/add: \(n, env, v\) => \{ vercel\(\['env', 'add', n, env\], v\); \}/);
  });
});

describe('--secret mode', () => {
  it('records the name and "secret" only, whatever the name looks like; the value never reaches the ledger or the output', async () => {
    const { d, ledger } = deps();
    const r = await setFlag({ ...REQ, name: 'RESEND_API_ROTATED', value: 'super-secret-value-123', secret: true }, d);
    expect(r.ok).toBe(true);
    expect(d.add).toHaveBeenCalledWith('RESEND_API_ROTATED', 'production', 'super-secret-value-123');
    expect(ledger[0]).toMatch(/\| secret: secret \(not recorded\) \|/);
    expect(ledger.join('') + r.lines.join('')).not.toContain('super-secret-value-123');
  });
  it('the runner refuses a value on argv with --secret and reads stdin instead (never a TTY)', () => {
    const src = readFileSync(join(process.cwd(), 'scripts/release/flag-set.ts'), 'utf8');
    expect(src).toMatch(/if \(SECRET && argvValue != null\) throw new Error\('--secret refuses a value on the command line/);
    expect(src).toMatch(/if \(process\.stdin\.isTTY\) throw new Error/);
    expect(src).toMatch(/const value = SECRET \? readStdinSecret\(\) : argvValue;/);
    expect(src).not.toMatch(/console\.(log|error)\([^)]*\bvalue\b/);
  });
});
