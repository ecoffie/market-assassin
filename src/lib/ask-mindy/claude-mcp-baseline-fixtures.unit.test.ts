/**
 * Benchmark fixtures (tasks/claude-mcp-baseline-benchmark-design.md (planned) §1, build step 1). Keeps the prompt set valid and
 * public-safe, and enforces Decision 3 for help prompts now: every help-register entry routes to its own answer and
 * the near-misses never do.
 */
import { describe, it, expect } from 'vitest';
import { readFileSync, existsSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { matchHelpIntent } from './help-match';
import { HELP_ENTRIES } from './help-answers';

const DIR = join(process.cwd(), 'tests/fixtures/claude-mcp-baseline');
type Prompt = { id: string; prompt: string; attachments?: string[]; surface: string; mode: string; dimensions: string[]; expected_help_id?: string | null };
const fx = JSON.parse(readFileSync(join(DIR, 'prompts.json'), 'utf8')) as { version: number; dimensions: { hard: string[]; soft: string[] }; prompts: Prompt[] };
const known = new Set([...fx.dimensions.hard, ...fx.dimensions.soft]);

describe('claude-mcp-baseline prompt set', () => {
  it('ids are unique; surface, mode and dimensions are known values', () => {
    const ids = fx.prompts.map((p) => p.id);
    expect(new Set(ids).size).toBe(ids.length);
    for (const p of fx.prompts) {
      expect(['app', 'map']).toContain(p.surface);
      expect(['research', 'standard']).toContain(p.mode);
      expect(p.dimensions.length).toBeGreaterThan(0);
      for (const d of p.dimensions) expect(known.has(d), `${p.id}: ${d}`).toBe(true);
    }
  });
  it('B1-B7 exist in research mode (Decision 2), plus at least one standard-mode over-cap prompt', () => {
    for (let i = 1; i <= 7; i++) expect(fx.prompts.find((p) => p.id === `B${i}`)?.mode).toBe('research');
    expect(fx.prompts.some((p) => p.id.startsWith('B') && p.mode === 'standard')).toBe(true);
  });
  it('every attachment exists and is synthetic (marked, example.com contacts only)', () => {
    const files = new Set(fx.prompts.flatMap((p) => p.attachments ?? []));
    expect(files.size).toBeGreaterThan(0);
    for (const f of files) {
      expect(existsSync(join(DIR, f)), f).toBe(true);
      const text = readFileSync(join(DIR, f), 'utf8');
      expect(text).toMatch(/SYNTHETIC TEST COMPANY/);
      for (const email of text.match(/[\w.+-]+@[\w.-]+\.[a-z]{2,}/gi) ?? []) expect(email).toMatch(/\.example\.com$|@example\.com$/);
    }
    for (const f of readdirSync(join(DIR, 'files'))) if (f !== 'README.md') expect([...files]).toContain(`files/${f}`);
  });
});

describe('help prompts (Decision 3: routing is a hard gate)', () => {
  const help = fx.prompts.filter((p) => p.expected_help_id !== undefined);
  it('cover every entry in the help register', () => {
    const covered = new Set(help.map((p) => p.expected_help_id).filter(Boolean));
    for (const id of Object.keys(HELP_ENTRIES)) expect(covered.has(id), id).toBe(true);
  });
  it.each(help.map((p) => [p.id, p.prompt, p.expected_help_id ?? null] as const))('%s "%s" routes to %s', (_id, q, want) => {
    expect(matchHelpIntent(q)).toBe(want);
  });
});
