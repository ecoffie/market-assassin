import { describe, it, expect, vi } from 'vitest';
vi.mock('@vercel/kv', () => ({ kv: { get: vi.fn() } }));
import { refuseReason } from '../../scripts/provision-regression-account';

describe('provision-regression-account', () => {
  it('only a dedicated regression account; never demo@ or anyone else', () => {
    expect(refuseReason('regression@getmindy.ai')).toBeNull();
    expect(refuseReason('regression+nightly@getmindy.ai')).toBeNull();
    expect(refuseReason('demo@getmindy.ai')).toMatch(/must stay free/);
    expect(refuseReason('eric@getmindy.ai')).toMatch(/dedicated regression account/);
  });
  it('never prints a password and never grants Pro', async () => {
    const src = (await import('node:fs')).readFileSync((await import('node:path')).join(process.cwd(), 'scripts/provision-regression-account.ts'), 'utf8');
    expect(src).not.toMatch(/console\.log\([^)]*\$\{[^}]*password/i);
    expect(src).not.toMatch(/access_briefings:\s*true|access_team:\s*true|kv\.set\(/);
  });
});
