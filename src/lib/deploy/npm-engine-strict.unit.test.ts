/**
 * A wrong-Node or wrong-npm install must fail on the toolchain, not on the lockfile.
 *
 * Measured against an UNMODIFIED lockfile:
 *   2026-09-21  node 24.13.0 / npm 11.6.2  -> `npm ci` exit 0
 *   2026-09-21  node 22.14.0 / npm 10.9.2  -> EUSAGE "Missing: proxy-agent@8.0.2 from lock file"
 *   2026-12-06  node 24.22.3 / npm 11.19.1 -> `npm ci` exit 0 (CI verify)
 *   2026-12-06  node 24.13.0 / npm 11.6.2  -> EUSAGE "Missing: agent-base@9.0.0 from lock file"
 *
 * The lockfile was correct every time — older npm resolves puppeteer's
 * `@puppeteer/browsers` optional peer range differently and demands a nested proxy-agent
 * tree that CI's npm 11.19 lockfile has no reason to contain. A toolchain mismatch
 * reported as lockfile corruption nearly got "fixed" with needless lockfile rewrites.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, it, expect } from 'vitest';

const root = process.cwd();

describe('npm toolchain is pinned and enforced, not merely suggested', () => {
  it('declares the Node and npm versions CI actually builds on', () => {
    const pkg = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')) as {
      engines?: { node?: string; npm?: string };
    };
    expect(pkg.engines?.node).toBe('24.x');
    expect(pkg.engines?.npm).toBe('>=11.19.0');

    const lock = JSON.parse(readFileSync(join(root, 'package-lock.json'), 'utf8')) as {
      packages?: Record<string, { engines?: { node?: string; npm?: string } }>;
    };
    expect(lock.packages?.['']?.engines).toEqual(pkg.engines);
  });

  it('matches the Node major version pinned in decision-chain CI', () => {
    const workflow = readFileSync(join(root, '.github/workflows/decision-chain.yml'), 'utf8');
    expect(workflow).toMatch(/node-version:\s*['"]24['"]/);
  });

  it('enables engine-strict so the wrong Node or npm fails up front', () => {
    // Without this npm only WARNS, then fails later pointing at the wrong thing.
    const npmrc = readFileSync(join(root, '.npmrc'), 'utf8');
    expect(npmrc).toMatch(/^\s*engine-strict\s*=\s*true\s*$/m);
  });
});
