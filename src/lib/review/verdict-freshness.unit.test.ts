import { describe, expect, it } from 'vitest';
import { isDocsOrTest, verdictFreshness } from './verdict-freshness';

const m = (o: Record<string, string>) => new Map(Object.entries(o));

describe('verdictFreshness', () => {
  it('same patch (rebase or main merged in): the verdict stands', () => {
    expect(verdictFreshness(m({ 'src/a.ts': 'p1', 'docs/a.md': 'p2' }), m({ 'src/a.ts': 'p1', 'docs/a.md': 'p2' }))).toMatchObject({ state: 'same_patch', verdictStands: true, drifted: [] });
  });

  it('docs or test drift keeps the verdict and lists the drift', () => {
    const r = verdictFreshness(m({ 'src/a.ts': 'p1', 'src/a.unit.test.ts': 't1' }), m({ 'src/a.ts': 'p1', 'src/a.unit.test.ts': 't2', 'docs/x.md': 'd1' }));
    expect(r).toMatchObject({ state: 'docs_test_drift', verdictStands: true });
    expect(r.drifted.map((d) => `${d.file}:${d.kind}`)).toEqual(['docs/x.md:added', 'src/a.unit.test.ts:changed']);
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
