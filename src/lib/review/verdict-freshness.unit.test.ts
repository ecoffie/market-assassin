import { describe, expect, it } from 'vitest';
import { isDocsOrTest, isVerdictSafeDrift, verdictFreshness } from './verdict-freshness';

const m = (o: Record<string, string>) => new Map(Object.entries(o));

describe('verdictFreshness', () => {
  it('same patch (rebase or main merged in): the verdict stands', () => {
    expect(verdictFreshness(m({ 'src/a.ts': 'p1', 'docs/a.md': 'p2' }), m({ 'src/a.ts': 'p1', 'docs/a.md': 'p2' }))).toMatchObject({ state: 'same_patch', verdictStands: true, drifted: [] });
  });

  it('Markdown doc drift or an ADDED test keeps the verdict and lists the drift', () => {
    const r = verdictFreshness(m({ 'src/a.ts': 'p1', 'docs/x.md': 'd0' }), m({ 'src/a.ts': 'p1', 'docs/x.md': 'd1', 'src/b.unit.test.ts': 't1' }));
    expect(r).toMatchObject({ state: 'docs_test_drift', verdictStands: true });
    expect(r.drifted.map((d) => `${d.file}:${d.kind}`)).toEqual(['docs/x.md:changed', 'src/b.unit.test.ts:added']);
  });

  it('changed or removed tests, test setup, allowlists, templates, prod-read docs and authority docs are code drift', () => {
    expect(isVerdictSafeDrift('src/a.unit.test.ts', 'changed')).toBe(false);
    expect(isVerdictSafeDrift('src/a.unit.test.ts', 'removed')).toBe(false);
    expect(isVerdictSafeDrift('src/test/no-live-bigquery.setup.ts', 'added')).toBe(false);
    expect(isVerdictSafeDrift('tests/fixtures/unknown-zero-allowlist.json', 'changed')).toBe(false);
    expect(isVerdictSafeDrift('.github/pull_request_template.md', 'changed')).toBe(false); // process file, re-review
    expect(isVerdictSafeDrift('docs/ops/published-urls.txt', 'changed')).toBe(false); // read by a cron
    expect(isVerdictSafeDrift('docs/agents/release-trains.md', 'changed')).toBe(false);
    expect(verdictFreshness(m({ 'src/a.ts': 'p', 'src/a.unit.test.ts': 't1' }), m({ 'src/a.ts': 'p', 'src/a.unit.test.ts': 't2' })).state).toBe('code_drift');
  });

  it('code drift, a new code file, or a dropped code file needs re-review', () => {
    expect(verdictFreshness(m({ 'src/a.ts': 'p1' }), m({ 'src/a.ts': 'p9' })).state).toBe('code_drift');
    expect(verdictFreshness(m({ 'src/a.ts': 'p1' }), m({ 'src/a.ts': 'p1', 'src/b.ts': 'p2' })).state).toBe('code_drift');
    const r = verdictFreshness(m({ 'src/a.ts': 'p1', 'src/b.ts': 'p2' }), m({ 'src/a.ts': 'p1' }));
    expect(r).toMatchObject({ state: 'code_drift', verdictStands: false });
    expect(r.summary).toMatch(/src\/b\.ts removed/);
  });

  it('CLAUDE.md is never "just docs"', () => {
    expect(isDocsOrTest('CLAUDE.md')).toBe(false);
    expect(isDocsOrTest('docs/agents/x.md')).toBe(true);
    expect(isDocsOrTest('src/lib/x.ts')).toBe(false);
  });
});
