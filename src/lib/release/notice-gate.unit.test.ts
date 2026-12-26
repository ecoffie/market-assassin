import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { isNoticePath, noticePathsFromRegistry, noticeProblems, type NoticeDeps } from './notice-gate';

const ROOT = join(__dirname, '..', '..', '..');
const FIXTURE_DIR = 'src/lib/chat/eval/notice-verify-fixtures';
const registry = JSON.parse(readFileSync(join(ROOT, 'scripts/ma-skill-registry.json'), 'utf8')) as Parameters<typeof noticePathsFromRegistry>[0];
const registryPaths = noticePathsFromRegistry(registry);

const realFs: NoticeDeps = {
  readFile: async (p) => { try { return readFileSync(join(ROOT, p), 'utf8'); } catch { return null; } },
  listDir: async (p) => { try { return readdirSync(join(ROOT, p)); } catch { return null; } },
};

const fixture = (over: Record<string, unknown> = {}) => JSON.stringify({
  id: 'f1', notice_id: 'n1', solicitation: 'S1',
  notice_text: 'Contractor shall furnish all labor and materials. The Government will inspect weekly.',
  must_quote: ['Contractor shall furnish all labor and materials.'],
  must_refuse: ['page limit'],
  ...over,
});
const memFs = (files: Record<string, string>): NoticeDeps => ({
  readFile: async (p) => files[p] ?? null,
  listDir: async (p) => { const names = Object.keys(files).filter((f) => f.startsWith(`${p}/`)).map((f) => f.slice(p.length + 1)); return names.length ? names : null; },
});

describe('Principle 11: the canonical notice-verify checker runs when the diff touches a notice path', () => {
  it('reads the notice paths from scripts/ma-skill-registry.json, the path authority', () => {
    expect(registryPaths.length).toBeGreaterThan(0);
    expect(registryPaths).toContain(FIXTURE_DIR);
    expect(isNoticePath(`${FIXTURE_DIR}/x.json`, registryPaths)).toBe(true);
    expect(isNoticePath('src/lib/chat/eval/notice-verify.ts', registryPaths)).toBe(true);
    expect(isNoticePath('src/lib/release/merge-gate.ts', registryPaths)).toBe(false);
  });

  it('does nothing when the diff touches no notice path', async () => {
    expect(await noticeProblems({ files: [{ filename: 'src/lib/release/merge-gate.ts' }], registryPaths, fixtureDir: FIXTURE_DIR }, memFs({}))).toEqual([]);
  });

  it('passes the real frozen fixtures, whether a fixture or the checker is touched', async () => {
    const real = readdirSync(join(ROOT, FIXTURE_DIR)).filter((n) => n.endsWith('.json'));
    expect(real.length).toBeGreaterThan(0);
    expect(await noticeProblems({ files: real.map((n) => ({ filename: `${FIXTURE_DIR}/${n}`, status: 'modified' })), registryPaths, fixtureDir: FIXTURE_DIR }, realFs)).toEqual([]);
    expect(await noticeProblems({ files: [{ filename: 'src/lib/chat/eval/notice-verify.ts', status: 'modified' }], registryPaths, fixtureDir: FIXTURE_DIR }, realFs)).toEqual([]);
  });

  it('fails a fixture whose must_quote is not in the notice text', async () => {
    const path = `${FIXTURE_DIR}/bad.json`;
    const fs = memFs({ [path]: fixture({ must_quote: ['Contractor shall furnish all labor and materials.', 'The Government will pay a 10% bonus.'] }) });
    const problems = await noticeProblems({ files: [{ filename: path, status: 'added' }], registryPaths, fixtureDir: FIXTURE_DIR }, fs);
    expect(problems).toHaveLength(1);
    expect(problems[0]).toMatch(/must_quote not in notice_text: "The Government will pay a 10% bonus\."/);
  });

  it('accepts the checker\'s own normalization (curly quotes, whitespace) and nothing looser', async () => {
    const path = `${FIXTURE_DIR}/ok.json`;
    const ok = memFs({ [path]: fixture({ notice_text: 'Contractor  shall furnish\nall labor and materials.', must_quote: ['Contractor shall furnish all labor and materials.'] }) });
    expect(await noticeProblems({ files: [{ filename: path, status: 'added' }], registryPaths, fixtureDir: FIXTURE_DIR }, ok)).toEqual([]);
    const paraphrase = memFs({ [path]: fixture({ must_quote: ['The contractor must provide all labor and materials.'] }) });
    expect((await noticeProblems({ files: [{ filename: path, status: 'added' }], registryPaths, fixtureDir: FIXTURE_DIR }, paraphrase)).length).toBe(1);
  });

  it('re-runs every frozen fixture when the checker is touched, so a stale fixture cannot hide behind an unrelated edit', async () => {
    const fs = memFs({ [`${FIXTURE_DIR}/bad.json`]: fixture({ must_quote: ['Not in the notice at all.'] }), [`${FIXTURE_DIR}/good.json`]: fixture() });
    const problems = await noticeProblems({ files: [{ filename: 'src/lib/chat/eval/notice-verify.ts', status: 'modified' }], registryPaths, fixtureDir: FIXTURE_DIR }, fs);
    expect(problems.join('\n')).toMatch(/bad\.json: must_quote not in notice_text/);
    expect(problems.join('\n')).not.toMatch(/good\.json/);
  });

  it('fails an unreadable fixture, invalid JSON, a missing field, and a missing fixture directory', async () => {
    const path = `${FIXTURE_DIR}/x.json`;
    expect((await noticeProblems({ files: [{ filename: path, status: 'added' }], registryPaths, fixtureDir: FIXTURE_DIR }, memFs({}))).join('\n')).toMatch(/cannot be read/);
    expect((await noticeProblems({ files: [{ filename: path, status: 'added' }], registryPaths, fixtureDir: FIXTURE_DIR }, memFs({ [path]: '{nope' }))).join('\n')).toMatch(/not valid JSON/);
    expect((await noticeProblems({ files: [{ filename: path, status: 'added' }], registryPaths, fixtureDir: FIXTURE_DIR }, memFs({ [path]: fixture({ must_quote: [] }) }))).join('\n')).toMatch(/must_quote is empty/);
    expect((await noticeProblems({ files: [{ filename: 'src/lib/chat/eval/notice-verify.ts' }], registryPaths, fixtureDir: FIXTURE_DIR }, memFs({}))).join('\n')).toMatch(/does not exist at the head/);
  });

  it('a removed notice file re-runs the remaining fixtures (Reviewer A on #3635); removing the last fixture fails', async () => {
    const removed = [{ filename: `${FIXTURE_DIR}/old.json`, status: 'removed' }];
    const bad = memFs({ [`${FIXTURE_DIR}/bad.json`]: fixture({ must_quote: ['Not in the notice at all.'] }) });
    expect((await noticeProblems({ files: removed, registryPaths, fixtureDir: FIXTURE_DIR }, bad)).join('\n')).toMatch(/bad\.json: must_quote not in notice_text/);
    expect(await noticeProblems({ files: removed, registryPaths, fixtureDir: FIXTURE_DIR }, memFs({ [`${FIXTURE_DIR}/good.json`]: fixture() }))).toEqual([]);
    expect((await noticeProblems({ files: removed, registryPaths, fixtureDir: FIXTURE_DIR }, memFs({}))).join('\n')).toMatch(/does not exist at the head/);
  });
});
