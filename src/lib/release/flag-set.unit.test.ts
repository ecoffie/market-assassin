import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { classifyValue, ledgerValue, parseEnvListing, setFlag, validate, type Confirmation, type FlagDeps, type FlagRequest } from './flag-set';

const LINKED = JSON.stringify({ projectId: 'prj_x', orgId: 'team_y', projectName: 'market-assassin' });
// Fixed clock for the ledger timestamp; the setFlag deps take an injected now.
const FIXED_NOW = new Date('2026-11-29T09:02:00Z');

function deps(o: { project?: string | null; existing?: string[]; tty?: Confirmation; update?: 'updated' | 'unsupported' } = {}) {
  const names = new Set(o.existing ?? []);
  const ledger: string[] = [];
  const d: FlagDeps = {
    projectJson: () => (o.project === undefined ? LINKED : o.project),
    listNames: () => ({ names: [...names], format: 'json' }),
    confirmProduction: vi.fn(async () => o.tty ?? 'confirmed'),
    update: vi.fn(() => o.update ?? 'unsupported'),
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
});

describe('production type-back is an accident guard (Reviewer B #1, Reviewer A #1)', () => {
  it('refuses production with no TTY, even with an --approval; nothing is listed, added or recorded', async () => {
    const { d, ledger } = deps({ tty: 'no-tty' });
    const r = await setFlag(REQ, d);
    expect(r.ok).toBe(false);
    expect(r.lines[0]).toMatch(/production needs the variable name typed back at a terminal[\s\S]*accident guard, not an access control/);
    expect(d.add).not.toHaveBeenCalled();
    expect(ledger).toEqual([]);
  });
  it('refuses production when the typed confirmation does not match the variable name', async () => {
    const { d, ledger } = deps({ tty: 'mismatch' });
    const r = await setFlag(REQ, d);
    expect(r.ok).toBe(false);
    expect(r.lines[0]).toMatch(/confirmation did not match PURSUIT_OUTCOMES; nothing was changed/);
    expect(d.add).not.toHaveBeenCalled();
    expect(ledger).toEqual([]);
  });
  it('proceeds on production when the operator types the name back', async () => {
    const { d } = deps({ tty: 'confirmed' });
    expect((await setFlag(REQ, d)).ok).toBe(true);
    expect(d.confirmProduction).toHaveBeenCalledWith('PURSUIT_OUTCOMES', 'production');
  });
  it('preview and development never ask for a terminal (agents may use them)', async () => {
    for (const env of ['preview', 'development'] as const) {
      const { d } = deps({ tty: 'no-tty' });
      expect((await setFlag({ ...REQ, env }, d)).ok).toBe(true);
      expect(d.confirmProduction).not.toHaveBeenCalled();
    }
  });
  it('the runner reads the confirmation from /dev/tty (not stdin) and maps an unopenable terminal to no-tty', () => {
    const src = readFileSync(join(process.cwd(), 'scripts/release/flag-set.ts'), 'utf8');
    expect(src).toMatch(/try \{ fd = openSync\('\/dev\/tty', 'r\+'\); \} catch \{ return 'no-tty'; \}/);
    expect(src).toMatch(/confirmProduction: async \(n, env\) => confirmAtTty\(n, env\)/);
  });
  it('docs say who changes production, and call the type-back an accident guard enforced by credentials', () => {
    const doc = readFileSync(join(process.cwd(), 'docs/agents/verification.md'), 'utf8');
    expect(doc).toMatch(/flag-set\.ts[^\n]*Production is changed by Eric or a named human operator[^\n]*accident guard[^\n]*not an access control[^\n]*production-capable Vercel credentials out of agent environments/);
  });
  it('no file claims the TTY check stops an agent (a pseudo-terminal passes it: Reviewer A #1)', () => {
    const files = ['scripts/release/flag-set.ts', 'src/lib/release/flag-set.ts', 'docs/agents/verification.md', 'docs/ops/flag-ledger.md'];
    for (const f of files) {
      const text = readFileSync(join(process.cwd(), f), 'utf8');
      expect(text, f).not.toMatch(/human[- ]only|by construction|named human operator only|needs a human at a terminal/i);
      expect(text, f).toMatch(/accident guard/i);
    }
  });
});

describe('--replace is not left half-done (Reviewer B #2)', () => {
  it('prefers the in-place update when the CLI has one: no rm, recorded "replaced (in place)"', async () => {
    const { d, ledger } = deps({ existing: ['PURSUIT_OUTCOMES'], update: 'updated' });
    const r = await setFlag({ ...REQ, replace: true }, d);
    expect(r.ok).toBe(true);
    expect(d.remove).not.toHaveBeenCalled();
    expect(ledger[0]).toMatch(/\| replaced \(in place\) \|/);
  });
  it('a failed in-place update removes nothing and records nothing', async () => {
    const { d, ledger } = deps({ existing: ['PURSUIT_OUTCOMES'] });
    d.update = vi.fn(() => { throw new Error('network down'); });
    const r = await setFlag({ ...REQ, replace: true }, d);
    expect(r.ok).toBe(false);
    expect(r.lines[0]).toMatch(/nothing was removed: network down/);
    expect(d.remove).not.toHaveBeenCalled();
    expect(ledger).toEqual([]);
  });
  it('rm succeeded, add failed: prints REMOVED, NOT RE-ADDED, writes that state to the ledger, exits non-zero', async () => {
    const { d, ledger, names } = deps({ existing: ['PURSUIT_OUTCOMES'] });
    d.add = vi.fn(() => { throw new Error('vercel: 401 not authorized'); });
    const r = await setFlag({ ...REQ, replace: true }, d);
    expect(r.ok).toBe(false);
    expect(names.has('PURSUIT_OUTCOMES')).toBe(false);
    expect(r.lines[0]).toMatch(/^✗ REMOVED, NOT RE-ADDED: PURSUIT_OUTCOMES in production\. [\s\S]*401 not authorized/);
    expect(ledger).toEqual(['| 2026-11-29T09:02:00.000Z | `PURSUIT_OUTCOMES` | production | REMOVED, NOT RE-ADDED | boolean: `on` | Eric: "turn on pursuit outcomes" · Agent 4 verdict #2700 PASS | claude-local |']);
  });
  it('a failed plain add (nothing existed) records nothing and says so', async () => {
    const { d, ledger } = deps();
    d.add = vi.fn(() => { throw new Error('boom'); });
    const r = await setFlag(REQ, d);
    expect(r.ok).toBe(false);
    expect(r.lines[0]).toMatch(/nothing existed before, nothing recorded: boom/);
    expect(ledger).toEqual([]);
  });
});

describe('recording does not hinge on parsing `vercel env ls` (Reviewer B #3)', () => {
  it('a change the listing cannot confirm is still recorded, flagged UNCONFIRMED, with a warning', async () => {
    const { d, ledger } = deps();
    d.add = vi.fn();  // the CLI "succeeds" but the variable never shows up in the listing
    const r = await setFlag(REQ, d);
    expect(r.ok).toBe(true);
    expect(ledger).toHaveLength(1);
    expect(ledger[0]).toMatch(/\| added \(UNCONFIRMED: not in the post-change listing\) \|/);
    expect(r.lines.join('\n')).toMatch(/⚠ PURSUIT_OUTCOMES is not in the production listing \(json format\)[\s\S]*recorded as UNCONFIRMED/);
  });
  it('parses JSON listings (array or {envs}) and falls back to the text table', () => {
    expect(parseEnvListing(JSON.stringify({ envs: [{ key: 'A_FLAG' }, { key: 'B_FLAG' }] }))).toEqual({ names: ['A_FLAG', 'B_FLAG'], format: 'json' });
    expect(parseEnvListing(JSON.stringify([{ key: 'A_FLAG' }]))).toEqual({ names: ['A_FLAG'], format: 'json' });
    expect(parseEnvListing(' name   value   environments\n A_FLAG  Encrypted  Production\n')).toEqual({ names: ['A_FLAG'], format: 'text' });
  });
  it('the runner asks for JSON first and only falls back to text when the CLI rejects the flag', () => {
    const src = readFileSync(join(process.cwd(), 'scripts/release/flag-set.ts'), 'utf8');
    expect(src).toMatch(/vercel\(\['env', 'ls', env, '--format', 'json'\]\)/);
    expect(src).toMatch(/if \(!UNSUPPORTED\.test\(errText\(e\)\)\) throw e;\s*return parseEnvListing\(vercel\(\['env', 'ls', env\]\)\);/);
  });
});

describe('approval text is public (Reviewer B nit)', () => {
  it('the refusal tells the operator to cite references, not people', () => {
    expect(validate({ ...REQ, approval: 'approved by eric@example.com per chat' }, LINKED)[0]).toMatch(/no names other than Eric's/);
    expect(validate({ ...REQ, approval: '' }, LINKED)[0]).toMatch(/cite references, not people/);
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
