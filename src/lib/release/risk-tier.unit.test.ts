/**
 * Risk tiers (LOW / MEDIUM / HIGH from changed paths) and the revert-rate guard. Policy: docs/agents/release-trains.md.
 */
import { describe, expect, it } from 'vitest';
import { classifyFile, classifyRisk, describeGuard, isRevertMerge, revertGuard, type MainMerge } from './risk-tier';

const newFile = (filename: string, body: string) => ({ filename, status: 'added', patch: `@@ -0,0 +1,3 @@\n${body.split('\n').map((l) => `+${l}`).join('\n')}` });

describe('classifyRisk', () => {
  it('HIGH: payments, auth/session/OAuth, migrations, env/flags, release tooling and release-authority docs', () => {
    for (const f of [
      'src/app/api/stripe/webhook/route.ts', 'src/lib/billing/charge.ts',
      'src/lib/api-auth.ts', 'src/lib/mcp/oauth/tokens.ts', 'src/lib/session/cookie.ts', 'src/proxy.ts',
      'supabase/migrations/20261129_x.sql', 'scripts/migrate.ts',
      '.env.example', 'vercel.json', 'src/lib/mcp/flags.ts',
      'scripts/release/train.ts', 'src/lib/release/prod-check.ts', '.github/workflows/verify.yml', '.githooks/pre-push',
      'CLAUDE.md', 'docs/agents/release-trains.md', 'docs/agents/nightly-team.md',
    ]) expect(classifyFile(f).tier, f).toBe('HIGH');
  });

  it('HIGH: a script that adds a --go / --apply switch', () => {
    expect(classifyFile(newFile('scripts/ops/backfill-x.ts', "const go = process.argv.includes('--go');")).tier).toBe('HIGH');
    expect(classifyFile({ filename: 'scripts/fix.ts', status: 'modified', patch: "@@\n+if (argv.includes('--apply')) await write();" }).tier).toBe('HIGH');
    // a removed switch is not an added one
    expect(classifyFile({ filename: 'scripts/fix.ts', status: 'modified', patch: "@@\n-if (argv.includes('--apply')) await write();" }).tier).toBe('MEDIUM');
  });

  it('LOW: docs, tasks, markdown, tests and fixtures, and a NEW script with no write path', () => {
    for (const f of ['docs/ops/published-urls.txt', 'tasks/plan.md', 'README.md', 'src/lib/x.unit.test.ts', 'src/lib/__fixtures__/a.json', 'e2e/foo.spec.ts'])
      expect(classifyFile(f).tier, f).toBe('LOW');
    expect(classifyFile(newFile('scripts/report-x.ts', "const rows = await db.from('t').select('id');\nconsole.log(rows.length);")).tier).toBe('LOW');
  });

  it('MEDIUM: product code, a modified script, a new script with a write path, a script with no visible patch', () => {
    expect(classifyFile('src/components/app/Toast.tsx').tier).toBe('MEDIUM');
    expect(classifyFile({ filename: 'scripts/report-x.ts', status: 'modified', patch: '@@\n+console.log(1);' }).tier).toBe('MEDIUM');
    expect(classifyFile(newFile('scripts/sync-x.ts', "await db.from('t').upsert(rows);")).tier).toBe('MEDIUM');
    expect(classifyFile(newFile('scripts/notify.ts', "await sendEmail({ to });")).tier).toBe('MEDIUM');
    expect(classifyFile({ filename: 'scripts/big.ts', status: 'added' }).tier).toBe('MEDIUM');
  });

  it('the PR takes its worst file; LOW only when every file is LOW; empty is MEDIUM', () => {
    expect(classifyRisk(['docs/a.md', 'src/lib/a.unit.test.ts']).tier).toBe('LOW');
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

  it('trips at 2 reverts in 7 days whatever the volume; reverts older than 7 days do not count', () => {
    const many = Array.from({ length: 1000 }, (_, i) => merge(i, 1));
    expect(revertGuard([...many, merge(2001, 1, 'revert-1-a', 'Revert "a"'), merge(2002, 3, 'revert-2-b', 'Revert "b"')], NOW)).toMatchObject({ reverts: 2, tripped: true });
    expect(revertGuard([...many, merge(2001, 1, 'revert-1-a', 'Revert "a"'), merge(2002, 8, 'revert-2-b', 'Revert "b"')], NOW)).toMatchObject({ reverts: 1, tripped: false });
  });
});
