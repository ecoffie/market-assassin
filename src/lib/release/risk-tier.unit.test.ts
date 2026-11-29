/**
 * Risk tiers (LOW / MEDIUM / HIGH from changed paths) and the revert-rate guard. Policy: docs/agents/release-trains.md.
 */
import { describe, expect, it } from 'vitest';
import { classifyFile, classifyRisk, describeGuard, isRevertMerge, revertGuard, selfMergeState, type MainMerge } from './risk-tier';

const newFile = (filename: string, body: string) => ({ filename, status: 'added', patch: `@@ -0,0 +1,3 @@\n${body.split('\n').map((l) => `+${l}`).join('\n')}` });

describe('classifyRisk', () => {
  it('HIGH: payments, auth/session/OAuth, migrations, env/flags, release tooling and release-authority docs', () => {
    for (const f of [
      'src/app/api/stripe/webhook/route.ts', 'src/lib/billing/charge.ts',
      'src/lib/api-auth.ts', 'src/lib/mcp/oauth/tokens.ts', 'src/lib/session/cookie.ts', 'src/proxy.ts',
      'supabase/migrations/20261129_x.sql', 'scripts/migrate.ts',
      '.env.example', 'vercel.json', 'src/lib/mcp/flags.ts',
      'scripts/release/train.ts', 'src/lib/release/prod-check.ts', '.github/workflows/verify.yml', '.githooks/pre-push',
      'CLAUDE.md', 'docs/agents/release-trains.md', 'docs/agents/nightly-team.md', 'docs/agents/self-merge.json',
    ]) expect(classifyFile(f).tier, f).toBe('HIGH');
  });

  it('HIGH: a script that adds a --go / --apply switch', () => {
    expect(classifyFile(newFile('scripts/ops/backfill-x.ts', "const go = process.argv.includes('--go');")).tier).toBe('HIGH');
    expect(classifyFile({ filename: 'scripts/fix.ts', status: 'modified', patch: "@@\n+if (argv.includes('--apply')) await write();" }).tier).toBe('HIGH');
    // a removed switch is not an added one
    expect(classifyFile({ filename: 'scripts/fix.ts', status: 'modified', patch: "@@\n-if (argv.includes('--apply')) await write();" }).tier).toBe('MEDIUM');
  });

  it('LOW is narrow: only Markdown docs and added/changed colocated tests', () => {
    for (const f of ['tasks/plan.md', 'README.md', 'docs/agents/data-integrity.md', 'src/lib/x.unit.test.ts', 'e2e/foo.spec.ts']) expect(classifyFile(f).tier, f).toBe('LOW');
  });

  it('NOT LOW: removed tests, fixtures, test setup, non-Markdown docs (some read by production), .github/ and docs/ops/', () => {
    expect(classifyFile({ filename: 'src/lib/x.unit.test.ts', status: 'removed' }).tier).toBe('MEDIUM');
    expect(classifyFile('src/lib/__fixtures__/a.json').tier).toBe('MEDIUM');
    expect(classifyFile('docs/ops/published-urls.txt').tier).toBe('MEDIUM'); // read by a cron
    expect(classifyFile('docs/ops/runbook.md').tier).toBe('MEDIUM');
    expect(classifyFile('.github/pull_request_template.md').tier).toBe('MEDIUM');
    expect(classifyFile(newFile('scripts/report-x.ts', "const rows = await db.from('t').select('id');")).tier).toBe('MEDIUM'); // any script
  });

  it('HIGH: CI gates and their allowlists, test setup, package.json', () => {
    for (const f of ['scripts/audit-claude-md.mjs', 'scripts/audit-unknown-zero.mjs', 'scripts/data-integrity-gates.mjs', 'tests/fixtures/unknown-zero-allowlist.json', 'src/test/no-live-bigquery.setup.ts', 'vitest.config.ts', 'package.json'])
      expect(classifyFile(f).tier, f).toBe('HIGH');
  });

  it('HIGH: bulk-write scripts by name, even when modified without a visible switch', () => {
    for (const f of ['scripts/ops/reencrypt-crm-tokens.ts', 'scripts/backfill-families.ts', 'scripts/ops/rotate-key.ts', 'scripts/purge-old-rows.ts'])
      expect(classifyFile({ filename: f, status: 'modified', patch: '@@\n+// comment' }).tier, f).toBe('HIGH');
  });

  it('HIGH: admin routes, cron auth, login, member grants, pricing authority, credits, entitlements, CODEOWNERS (one per class)', () => {
    for (const f of ['src/app/api/admin/orbital/state/route.ts', 'src/app/admin/orbital/page.tsx', 'src/app/admin/data-inventory/page.tsx', 'src/lib/cron/cron-request-auth.ts', 'src/app/api/mi-login/route.ts', 'src/lib/admin/member-grants.ts', 'src/lib/mcp/packages.ts', 'src/lib/mcp/credits.ts', 'src/lib/entitlements.ts', '.github/CODEOWNERS'])
      expect(classifyFile(f).tier, f).toBe('HIGH');
  });

  it('the PR takes its worst file; LOW only when every file is LOW; empty is MEDIUM', () => {
    expect(classifyRisk(['docs/a.md', 'src/lib/a.unit.test.ts']).tier).toBe('LOW');
    expect(classifyRisk(['docs/a.md', 'docs/b.txt']).tier).toBe('MEDIUM');
    expect(classifyRisk(['docs/a.md', 'src/lib/a.ts']).tier).toBe('MEDIUM');
    const r = classifyRisk(['docs/a.md', 'src/lib/a.ts', 'supabase/migrations/x.sql']);
    expect(r.tier).toBe('HIGH');
    expect(r.reasons).toEqual(['database migrations: supabase/migrations/x.sql']);
    expect(classifyRisk([]).tier).toBe('MEDIUM');
  });
});

describe('revert-rate guard', () => {
  const NOW = Date.parse('2026-11-29T12:00:00Z');
  const day = (d: number) => new Date(NOW - d * 86_400_000).toISOString();
  const merge = (n: number, d: number, branch = `feat/x-${n}`, title = `Feature ${n}`): MainMerge => ({ sha: `s${n}`, message: `Merge pull request #${n} from ecoffie/${branch}\n\n${title}`, date: day(d) });

  it('recognises GitHub revert merges, the train\'s revert branches and plain Revert titles', () => {
    expect(isRevertMerge('Merge pull request #10 from ecoffie/revert-2700-feat\n\nRevert "Feature"')).toBe(true);
    expect(isRevertMerge('Merge pull request #11 from ecoffie/revert/pr-2700-abc1234\n\nRevert #2700 (release train failure)')).toBe(true);
    expect(isRevertMerge('Merge pull request #12 from ecoffie/fix/y\n\nRevert the cache TTL to 5 minutes')).toBe(true);
    expect(isRevertMerge('Revert "Feature"')).toBe(true);
    expect(isRevertMerge('Merge pull request #13 from ecoffie/feat/reverted-state-ui\n\nShow reverted state')).toBe(false);
  });

  it('no reverts: open; the rate is shown', () => {
    const g = revertGuard(Array.from({ length: 50 }, (_, i) => merge(i, 1)), NOW);
    expect(g).toMatchObject({ merged: 50, reverts: 0, rate: 0, tripped: false });
    expect(describeGuard(g)).toMatch(/0 reverts \/ 50 merged PRs = 0\.0%\.$/);
  });

  it('trips above 1% of merged PRs', () => {
    const ok = revertGuard([...Array.from({ length: 199 }, (_, i) => merge(i, 1)), merge(999, 2, 'revert-5-x', 'Revert "x"')], NOW);
    expect(ok).toMatchObject({ merged: 200, reverts: 1, tripped: false }); // 0.5%
    const bad = revertGuard([...Array.from({ length: 49 }, (_, i) => merge(i, 1)), merge(999, 2, 'revert-5-x', 'Revert "x"')], NOW);
    expect(bad).toMatchObject({ merged: 50, reverts: 1, rate: 0.02, tripped: true }); // 2%
    expect(describeGuard(bad)).toMatch(/GUARD TRIPPED.*Eric's approval/);
  });

  it('squash merges count: a "(#N)" squash is a merged PR, and a one-parent squash revert is a revert', () => {
    const sq = (subject: string, d: number): MainMerge => ({ sha: subject, message: subject, date: day(d) });
    const g = revertGuard([sq('fix(seo): titles (#2601)', 2), sq('Revert "fix(seo): titles (#2601)" (#2610)', 1), sq('local commit, no PR', 1)], NOW);
    expect(g).toMatchObject({ merged: 2, reverts: 1 });
  });

  it('trips at 2 reverts in 7 days whatever the volume; reverts older than 7 days do not count', () => {
    const many = Array.from({ length: 1000 }, (_, i) => merge(i, 1));
    expect(revertGuard([...many, merge(2001, 1, 'revert-1-a', 'Revert "a"'), merge(2002, 3, 'revert-2-b', 'Revert "b"')], NOW)).toMatchObject({ reverts: 2, tripped: true });
    expect(revertGuard([...many, merge(2001, 1, 'revert-1-a', 'Revert "a"'), merge(2002, 8, 'revert-2-b', 'Revert "b"')], NOW)).toMatchObject({ reverts: 1, tripped: false });
  });
});

describe('self-merge switch', () => {
  const NOW = Date.parse('2026-12-20T12:00:00Z');
  const at = (iso: string, n: number, revert = false): MainMerge => ({ sha: `x${n}`, date: iso, message: revert ? `Merge pull request #${n} from ecoffie/revert-${n}-a\n\nRevert "a"` : `Merge pull request #${n} from ecoffie/f-${n}\n\nF` });
  const fill = (from: string, k: number) => Array.from({ length: k }, (_, i) => at(new Date(Date.parse(from) + i * 60_000).toISOString(), 1000 + i));
  const SW = { enabled: true, enabled_at: '2026-12-01T00:00:00Z', enabled_by: 'Eric' };

  it('off when the file is missing, disabled, undated, future-dated, or history is unreadable', () => {
    expect(selfMergeState(null, [], NOW)).toMatchObject({ on: false });
    expect(selfMergeState({ enabled: false, enabled_at: null }, [], NOW).reason).toMatch(/not enabled/);
    expect(selfMergeState({ enabled: true, enabled_at: null }, [], NOW).on).toBe(false);
    expect(selfMergeState({ enabled: true, enabled_at: '2027-01-01T00:00:00Z' }, [], NOW).reason).toMatch(/future/);
    expect(selfMergeState(SW, null, NOW).reason).toMatch(/history unreadable/);
    expect(selfMergeState(SW, fill('2026-12-15T00:00:00Z', 300), NOW)).toMatchObject({ on: true });
  });

  it('a trip is STICKY: two reverts on Dec 3-4 keep it off on Dec 20, after the 7-day window rolled past', () => {
    const merges = [...fill('2026-12-02T00:00:00Z', 300), at('2026-12-03T10:00:00Z', 1, true), at('2026-12-04T10:00:00Z', 2, true), ...fill('2026-12-15T00:00:00Z', 300)];
    expect(revertGuard(merges, NOW).tripped).toBe(false); // the current window alone looks clean
    const s = selfMergeState(SW, merges, NOW);
    expect(s.on).toBe(false);
    expect(s.reason).toMatch(/tripped 2026-12-04.*off until Eric re-enables/);
    // Eric re-enables with a newer enabled_at: on again
    expect(selfMergeState({ ...SW, enabled_at: '2026-12-10T00:00:00Z' }, merges, NOW).on).toBe(true);
  });
});
