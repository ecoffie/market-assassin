import { lstatSync, readFileSync, realpathSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

// Eric's Product, Engineering & Verification Principles (2026-12-21) live in ONE file. Every agent family must
// reach it from the instruction file its tool loads, so a new session inherits them without being told again.
const ROOT = join(__dirname, '../../..');
const PRINCIPLES = 'docs/agents/principles.md';
const WORKING_STYLE = '.claude/skills/poteto-mode/SKILL.md';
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
      '.claude/skills/notice-verify/SKILL.md',
      'docs/benchmarks/notice-verify/README.md',
      '.claude/skills/mindy-verification/SKILL.md',
      'a skill file existing is not the skill having run',
    ]) expect(p).toContain(s);
  });

  it.each(['.claude/skills/mindy-verification/SKILL.md', 'docs/benchmarks/notice-verify/README.md'])(
    'the canonical verification procedure it names exists (%s)',
    (p) => {
      expect(read(p).length).toBeGreaterThan(0);
    },
  );

  it('the principles live in their own file, not in the poteto-mode working-style skill (Eric, 2026-12-21)', () => {
    const style = read(WORKING_STYLE);
    expect(style).toContain(PRINCIPLES);
    expect(style).not.toMatch(/Demand reproducible proof/);
    expect(style).not.toMatch(/Notice Verify/);
    expect(style).not.toMatch(/^name: .*\n.*principles/m);
  });

  it('model selection benchmarks against a current frontier model (Eric, 2026-12-21)', () => {
    const p = read(PRINCIPLES);
    expect(p).toContain('at minimum the latest Opus or flagship GPT');
    expect(p).toContain('Beating an older production model does not establish intelligence quality.');
    expect(p).toMatch(/versioned reference evidence/);
  });

  it('Mindy Verification routes notice-derived claims to Notice Verify', () => {
    expect(read('.claude/skills/mindy-verification/SKILL.md')).toContain('docs/benchmarks/notice-verify/README.md');
  });
});

// Guidance that conflicted with the principles was replaced on 2026-12-21. These pins fail if it comes back.
describe('conflicting guidance stays out', () => {
  it.each([
    ['.claude/skills/poteto-mode/SKILL.md', /Copy its steps into the todo list/],
    ['docs/agents/principles.md', /Copy its steps into the todo list/],
    ['docs/agents/evaluation-principles.md', /right first tool/],
    ['docs/agents/evaluation-principles.md', /wherever practicable/],
    ['docs/agents/evaluation-principles.md', /refuses a judge equal to the answering model/],
    ['docs/agents/evals-first.md', /\(tool chosen, ids cited, required sections/],
    ['docs/agents/harness-improvement-loop.md', /poteto-mode Hillclimb playbook/],
    ['scripts/eval/hillclimb.mts', /poteto-mode Hillclimb playbook/],
    ['.claude/agents/fix-and-ship.md', /fix → proof → live\./],
    ['docs/agents/research-team.md', /## Final report shape/],
    ['docs/agents/verification.md', /live in one shot/],
    ['docs/strategy/CLAUDE.md', /Build and deploy to Vercel/],
    ['.cursor/rules/ship-after-fix.mdc', /verify production by grepping/],
    ['docs/agents/engineering-workflow.md', /in review in #3553/],
    ['docs/agents/verification.md', /in review in #3553/],
    ['.cursor/skills/encode-post-fix-lesson/SKILL.md', /4\. Update the smallest durable instruction or skill\./],
  ])('%s does not say %s', (file, banned) => {
    expect(read(file)).not.toMatch(banned);
  });

  it('the harness loop diagnoses before it patches and stops at a demonstrated limit', () => {
    const loop = read('docs/agents/harness-improvement-loop.md');
    expect(loop).toMatch(/classify each failure first/);
    expect(loop).toMatch(/never optimised around with a longer prompt/);
    expect(loop).toMatch(/Two dropped hypotheses on the same case stop work on that case/);
  });

  it('Codex reviews challenge the evidence', () => {
    expect(read('AGENTS.md')).toMatch(/Challenge the evidence; do not restate the author's conclusion/);
  });
});

// Eric, 2026-12-21: Mindy Verification and Notice Verify are canonical repo-wide skills agents invoke on their own.
describe('the two verification skills are canonical and invocable', () => {
  it.each(['mindy-verification', 'notice-verify'])('%s: one file in .claude/skills, model-invocable, with a when-to-use description', (name) => {
    const body = read(`.claude/skills/${name}/SKILL.md`);
    const front = body.split('---')[1] ?? '';
    expect(front).toMatch(new RegExp(`^name: ${name}$`, 'm'));
    expect(front).toMatch(/^description: Use whenever /m);
    expect(front).not.toMatch(/disable-model-invocation:\s*true/);
  });

  it.each(['mindy-verification', 'notice-verify'])('%s: Cursor reads the same file through a symlink, never a second copy', (name) => {
    const cursor = join(ROOT, '.cursor/skills', name);
    expect(lstatSync(cursor).isSymbolicLink()).toBe(true);
    expect(realpathSync(cursor)).toBe(realpathSync(join(ROOT, '.claude/skills', name)));
  });

  it('the Notice Verify skill points to the one checker in code instead of carrying its own', () => {
    const body = read('.claude/skills/notice-verify/SKILL.md');
    expect(body).toContain('src/lib/chat/eval/notice-verify.ts');
    expect(body).not.toMatch(/export function checkAnswer/);
    expect(body).toMatch(/apart from interpretation/);
  });

  it('no agent doc still routes Notice Verify to the superseded org plugin copy', () => {
    for (const doc of ['docs/agents/principles.md', 'docs/agents/verification.md', 'docs/agents/engineering-workflow.md', 'docs/agents/evals-first.md']) {
      expect(read(doc), doc).not.toMatch(/the org `notice-verify` skill|installed through the org plugin/);
    }
  });
});
