import { readFileSync } from 'node:fs';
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

  // Measured 2026-12-22 with fresh sessions: behind a "read on demand" pointer, 0 of 6 opened the principles and 0 of 2
  // asked "is it fixed?" opened mindy-verification. Loaded by import, 2 of 2 opened it.
  it('Claude Code loads the principles by import, in the always-on core', () => {
    const core = read('CLAUDE.md').split('\n## Roles and release authority')[0];
    expect(core).toMatch(new RegExp(`^@${PRINCIPLES}$`, 'm'));
  });

  // The skill rule above was still skipped on 2026-12-22 (#3631), so it was replaced by a command that fails the push.
  it('the push rule is one line in the shared principles, copied nowhere, and no entry file says to open a skill instead', () => {
    const rule = 'Run scripts/pre-push-proof.sh before any push. If it exits non-zero, do not push and do not undraft. The required GitHub check is the same script. Do not open SKILL.md instead.';
    expect(read(PRINCIPLES).split('\n').filter((l) => l === rule)).toHaveLength(1);
    for (const entry of ['CLAUDE.md', 'AGENTS.md', '.cursor/rules/instruction-precedence.mdc']) {
      expect(read(entry)).not.toContain('pre-push-proof.sh');
      expect(read(entry)).not.toMatch(/open the matching skill|invoked? (each )?autonomously/i);
    }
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
      'docs/benchmarks/notice-verify/README.md',
      '.cursor/skills/mindy-verification/SKILL.md',
      'a skill file existing is not the skill having run',
    ]) expect(p).toContain(s);
  });

  it('the no-invention rule covers every claim, not only notices (Eric, 2026-12-22)', () => {
    const proof = read(PRINCIPLES).split('\n## Proof\n')[1].split('\n## ')[0];
    expect(proof).toContain('**Every claim traces to its source, whatever the work.** Never invent a fact, number, quote or result.');
    expect(proof).toMatch(/Say when something is missing or was not found/);
  });

  it.each(['.cursor/skills/mindy-verification/SKILL.md', 'docs/benchmarks/notice-verify/README.md'])(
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

  it.each(['mindy-verification', 'notice-verify'])('the canonical skill %s is model-invocable and reachable from Claude Code', (name) => {
    const skill = read(`.cursor/skills/${name}/SKILL.md`);
    expect(skill).toMatch(new RegExp(`^---\\nname: ${name}\\n`));
    expect(skill.split('\n---\n')[0]).not.toContain('disable-model-invocation');
    expect(read(`.claude/skills/${name}/SKILL.md`)).toBe(skill);
    for (const doc of ['AGENTS.md', 'CLAUDE.md']) expect(read(doc)).toContain(`.cursor/skills/${name}/SKILL.md`);
  });

  it('the notice-verify skill carries the standard, no checker code, and no agent doc routes to a plugin copy', () => {
    const skill = read('.cursor/skills/notice-verify/SKILL.md');
    expect(skill).toContain('stay separate from interpretation');
    expect(skill).toContain('Missing information is said to be missing');
    // Eric, 2026-12-22: it covers any claim. The checker reads notices only, and the skill must say so.
    expect(skill).toContain('Use this for any work that states facts.');
    expect(skill).toContain('It does not check other kinds of claims.');
    for (const doc of ['AGENTS.md', 'CLAUDE.md']) expect(read(doc), doc).toContain('any stated fact, number, quote or result');
    expect(skill).not.toMatch(/function checkAnswer|import .* from/);
    for (const doc of ['AGENTS.md', 'CLAUDE.md', 'docs/agents/engineering-workflow.md', 'docs/agents/principles.md', 'docs/agents/verification.md', 'docs/agents/evals-first.md', 'docs/benchmarks/notice-verify/README.md']) {
      expect(read(doc), doc).not.toMatch(/plugin skill|org `notice-verify`|org plugin|notice-verify:notice-verify/);
    }
  });

  it('Mindy Verification routes notice-derived claims to Notice Verify', () => {
    expect(read('.cursor/skills/mindy-verification/SKILL.md')).toContain('docs/benchmarks/notice-verify/README.md');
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
