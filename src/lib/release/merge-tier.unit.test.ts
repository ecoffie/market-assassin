import { describe, expect, it } from 'vitest';
import { classifyFile } from './risk-tier';
import { classifyMerge, mergeTierForFile } from './merge-tier';

describe('merge tiers reuse the existing classifier', () => {
  it('keeps the existing HIGH classes: auth, migrations, billing, admin, release tooling, vercel.json', () => {
    for (const f of [
      'src/lib/api-auth.ts',
      'supabase/migrations/20261129_x.sql',
      'src/lib/mcp/packages.ts',
      'src/app/api/stripe/webhook/route.ts',
      'src/app/admin/orbital/page.tsx',
      'src/app/api/admin/orbital/approve/route.ts',
      '.github/workflows/merge-gate.yml',
      'scripts/release/train.ts',
      'src/lib/release/train.ts',
      'vercel.json',
      'package.json',
    ]) {
      expect(mergeTierForFile(f).tier, f).toBe('HIGH');
      expect(classifyFile(f).tier, f).toBe('HIGH');
    }
  });

  it('the merge gate files are HIGH: a PR cannot lower the gate by an unclassified path', () => {
    for (const f of ['src/lib/release/merge-gate.ts', 'scripts/release/merge-gate-ci.ts', '.github/workflows/merge-gate.yml', 'docs/ops/main-ruleset.json']) {
      expect(mergeTierForFile(f).tier, f).toBe('HIGH');
    }
  });

  it('lockfiles, the rest of .github, the tier map, the ruleset, and core intelligence are HIGH', () => {
    for (const f of [
      'package-lock.json',
      'pnpm-lock.yaml',
      '.github/pull_request_template.md',
      'src/lib/release/merge-tier.ts',
      'docs/ops/main-ruleset.json',
      'src/lib/discovery/apply.ts',
      'src/lib/intelligence/index.ts',
    ]) expect(mergeTierForFile(f).tier, f).toBe('HIGH');
  });

  it('docs and colocated tests stay LOW; UI outside admin is LOW; an unknown lib path is HIGH', () => {
    expect(mergeTierForFile('docs/agents/data-integrity.md').tier).toBe('LOW');
    expect(mergeTierForFile('src/lib/x.unit.test.ts').tier).toBe('LOW');
    expect(mergeTierForFile('src/components/app/Toast.tsx').tier).toBe('LOW');
    expect(mergeTierForFile('src/app/pricing/page.tsx').tier).toBe('HIGH'); // pricing, already HIGH
    expect(mergeTierForFile('src/app/today/page.tsx').tier).toBe('LOW');
    expect(mergeTierForFile('src/lib/ops/something.ts').tier).toBe('HIGH');
    expect(mergeTierForFile('src/lib/ops/something.ts').reason).toMatch(/unknown path/);
  });

  it('explicit MEDIUM stays MEDIUM: scripts, fixtures, docs/ops text, removed tests', () => {
    expect(mergeTierForFile('scripts/report-x.ts').tier).toBe('MEDIUM');
    expect(mergeTierForFile('docs/ops/published-urls.txt').tier).toBe('MEDIUM');
    expect(mergeTierForFile('src/lib/__fixtures__/a.json').tier).toBe('MEDIUM');
    expect(mergeTierForFile({ filename: 'src/lib/x.unit.test.ts', status: 'removed' }).tier).toBe('MEDIUM');
  });

  it('the PR takes the worst file; an empty change list is HIGH', () => {
    expect(classifyMerge(['docs/a.md', 'src/components/a.tsx']).tier).toBe('LOW');
    expect(classifyMerge(['docs/a.md', 'scripts/report-x.ts']).tier).toBe('MEDIUM');
    expect(classifyMerge(['docs/a.md', 'src/lib/ops/something.ts']).tier).toBe('HIGH');
    expect(classifyMerge([]).tier).toBe('HIGH');
  });

  it('eric-only is the label or a strategy path; a HIGH file is not lowered by the label', () => {
    const labelled = classifyMerge(['docs/a.md'], ['eric-only']);
    expect(labelled).toMatchObject({ tier: 'ERIC_ONLY', needsOwner: true, needsCodex: false, ericOnly: true });
    expect(classifyMerge(['docs/strategy/MINDY-OPERATING-THESIS.md']).tier).toBe('ERIC_ONLY');
    const both = classifyMerge(['src/lib/api-auth.ts'], ['eric-only']);
    expect(both).toMatchObject({ tier: 'HIGH', needsOwner: true, needsCodex: true, ericOnly: true });
  });

  it('agent instruction files are HIGH: AGENTS.md, .claude/ and .cursor/', () => {
    for (const f of ['AGENTS.md', 'docs/AGENTS.md', '.claude/commands/ship.md', '.claude/skills/x/SKILL.md', '.cursor/rules/safety-never-list.mdc']) {
      expect(mergeTierForFile(f).tier, f).toBe('HIGH');
      expect(classifyFile(f).tier, f).toBe('HIGH');
    }
  });

  it('a rename keeps the stricter of the old and new path', () => {
    for (const from of ['.github/workflows/merge-gate.yml', 'src/lib/api-auth.ts', 'AGENTS.md']) {
      const moved = mergeTierForFile({ filename: 'docs/x.md', status: 'renamed', previous_filename: from });
      expect(moved.tier, from).toBe('HIGH');
      expect(classifyMerge([{ filename: 'docs/x.md', status: 'renamed', previous_filename: from }]).needsCodex, from).toBe(true);
    }
    const eric = mergeTierForFile({ filename: 'docs/x.md', status: 'renamed', previous_filename: 'docs/strategy/MINDY-OPERATING-THESIS.md' });
    expect(eric.tier).toBe('ERIC_ONLY');
    expect(classifyMerge([{ filename: 'docs/x.md', status: 'renamed', previous_filename: 'docs/strategy/MINDY-OPERATING-THESIS.md' }]).needsOwner).toBe(true);
    expect(mergeTierForFile({ filename: 'docs/x.md', status: 'renamed', previous_filename: 'scripts/report-x.ts' }).tier).toBe('MEDIUM');
    expect(mergeTierForFile({ filename: 'docs/x.md', status: 'renamed', previous_filename: 'docs/y.md' }).tier).toBe('LOW');
    expect(mergeTierForFile({ filename: 'src/lib/release/x.ts', status: 'renamed', previous_filename: 'docs/y.md' }).tier).toBe('HIGH');
  });
});
