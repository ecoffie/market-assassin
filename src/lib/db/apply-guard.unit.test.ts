import { describe, expect, it } from 'vitest';
import { checkApplyGuard, parseBuildStamp, type GuardDeps } from './apply-guard';

const PROD = 'a'.repeat(40);
const deps = (o: Partial<GuardDeps> & { main?: Record<string, string>; local?: Record<string, string>; commits?: Record<string, string>; ancestors?: Record<string, boolean | null> } = {}): GuardDeps => ({
  mainContent: (p) => (o.main ?? { 'm/x.sql': 'SQL' })[p] ?? null,
  localContent: (p) => (o.local ?? { 'm/x.sql': 'SQL' })[p] ?? '',
  lastMainCommit: (p) => (o.commits ?? { 'm/x.sql': 'c'.repeat(40) })[p] ?? null,
  servingSha: o.servingSha ?? (async () => PROD),
  isAncestor: (c) => (o.ancestors ?? { ['c'.repeat(40)]: true })[c] ?? null,
});

describe('checkApplyGuard', () => {
  it('passes when the file is on main, byte-identical locally, and its merge is in the production deploy', async () => {
    const r = await checkApplyGuard(['m/x.sql'], deps());
    expect(r.ok).toBe(true);
    expect(r.lines.join('\n')).toMatch(/✓ x\.sql: on main at cccccccccccc, contained in production/);
  });
  it('refuses: not on main (unmerged PR)', async () => {
    expect((await checkApplyGuard(['m/x.sql'], deps({ main: {} }))).lines.join('\n')).toMatch(/not on origin\/main — merge its PR first/);
  });
  it('refuses: a stale or edited local copy (the 2026-11-28 near-miss)', async () => {
    const r = await checkApplyGuard(['m/x.sql'], deps({ local: { 'm/x.sql': 'OLD SQL' } }));
    expect(r.ok).toBe(false);
    expect(r.lines.join('\n')).toMatch(/differs from origin\/main/);
  });
  it('refuses: merged but not yet deployed', async () => {
    const r = await checkApplyGuard(['m/x.sql'], deps({ ancestors: { ['c'.repeat(40)]: false } }));
    expect(r.lines.join('\n')).toMatch(/NOT in the production deploy aaaaaaaaaaaa — deploy first/);
  });
  it('refuses on unknowns: unreadable stamp, unfetchable commit', async () => {
    expect((await checkApplyGuard(['m/x.sql'], deps({ servingSha: async () => null }))).ok).toBe(false);
    const r = await checkApplyGuard(['m/x.sql'], deps({ ancestors: {} }));
    expect(r.ok).toBe(false);
    expect(r.lines.join('\n')).toMatch(/cannot determine/);
  });
  it('one bad file refuses the whole run', async () => {
    const r = await checkApplyGuard(['m/x.sql', 'm/y.sql'], deps());
    expect(r.ok).toBe(false);
  });
});

describe('parseBuildStamp', () => {
  it('reads the 40-hex production stamp; anything shorter is unreadable', () => {
    expect(parseBuildStamp(`<!-- maps-account-build:${'A1'.repeat(20)} -->`)).toBe('a1'.repeat(20));
    expect(parseBuildStamp('<!-- maps-account-build: -->')).toBeNull();
    expect(parseBuildStamp('<!-- maps-account-build:abc123 -->')).toBeNull();
  });
});
