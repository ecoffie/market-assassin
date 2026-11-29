import { describe, it, expect, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
vi.mock('@vercel/kv', () => ({ kv: { get: vi.fn() } }));
import { refuseReason } from '../../scripts/provision-regression-account';

const src = readFileSync(join(process.cwd(), 'scripts/provision-regression-account.ts'), 'utf8');

describe('provision-regression-account', () => {
  it('only a dedicated regression account; never demo@ or anyone else', () => {
    expect(refuseReason('regression@getmindy.ai')).toBeNull();
    expect(refuseReason('regression+nightly@getmindy.ai')).toBeNull();
    expect(refuseReason('demo@getmindy.ai')).toMatch(/must stay free/);
    expect(refuseReason('eric@getmindy.ai')).toMatch(/dedicated regression account/);
  });
  it('never prints a password and never grants Pro', () => {
    expect(src).not.toMatch(/(?:console\.(?:log|error)|say)\([^)]*\$\{[^}]*password/i);
    expect(src).not.toMatch(/access_briefings:\s*true|access_team:\s*true|kv\.set\(/);
  });
  it('never prints the token: 0600 file by default; raw stdout only in --pipe mode, refused on a terminal', () => {
    expect(src).not.toMatch(/(?:console\.(?:log|error)|say)\([^)]*\$\{token\}/);
    expect(src).toMatch(/writeFileSync\(file, `\$\{token\}\\n`, \{ mode: 0o600 \}\)/);
    expect(src).toMatch(/if \(PIPE && process\.stdout\.isTTY\) \{/);
    expect(src.match(/process\.stdout\.write\(/g)).toHaveLength(1);
    expect(src).toMatch(/DELETE the file/);
  });
});
