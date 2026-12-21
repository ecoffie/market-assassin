import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

// Eric's Product, Engineering & Verification Principles (2026-12-21) live in ONE file. Every agent family must
// reach it from the instruction file its tool loads, so a new session inherits them without being told again.
const ROOT = join(__dirname, '../../..');
const PRINCIPLES = '.claude/skills/poteto-mode/SKILL.md';
const read = (p: string) => readFileSync(join(ROOT, p), 'utf8');

describe('agents inherit the Mindy principles', () => {
  it.each([
    ['Claude Code', 'CLAUDE.md'],
    ['Codex', 'AGENTS.md'],
    ['Cursor', '.cursor/rules/instruction-precedence.mdc'],
  ])('%s entry file (%s) routes to the principles file', (_agent, entry) => {
    expect(read(entry)).toContain(PRINCIPLES);
  });

  it('Cursor applies the principles as an owner decision, not as an optional pstack import', () => {
    const rule = read('.cursor/rules/instruction-precedence.mdc');
    expect(rule).toMatch(/owner decision: apply them as written/);
    expect(rule).not.toMatch(/poteto-mode \(`\.claude\/skills\/poteto-mode\/SKILL\.md`\), only after classifying/);
  });

  it('the principles file carries the standard and names the canonical verification skills', () => {
    const p = read(PRINCIPLES);
    for (const s of [
      'Define the outcome. Establish the boundaries. Allow independent reasoning. Demand reproducible proof. Turn failures into permanent safeguards.',
      'notice-verify',
      '.cursor/skills/mindy-verification/SKILL.md',
      'a skill file existing is not the skill having run',
    ]) expect(p).toContain(s);
  });

  it('the canonical Mindy Verification skill it names exists', () => {
    expect(read('.cursor/skills/mindy-verification/SKILL.md').length).toBeGreaterThan(0);
  });
});
