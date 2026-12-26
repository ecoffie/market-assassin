import { describe, expect, it } from 'vitest';
import { compareIsAncestor, proofProblems, proofRuns, type ProofDeps } from './proof-gate';
import { hardGatesFixtureBody } from './__fixtures__/hard-gates-fixtures';

const HEAD = 'a'.repeat(40);
const OLDER = 'b'.repeat(40);
const noDeps: ProofDeps = { readFile: async () => null, changedBetween: async () => null };

const block = (head: string, run = '$ npx vitest run src/lib/release\n Test Files  3 passed (3)\n      Tests  59 passed (59)\n# exit 0') =>
  `## Proof\n\nHead: ${head}\n\n\`\`\`text\n${run}\n\`\`\`\n`;

describe('Principle 2: Proof carries a command and its output from this commit', () => {
  it('passes a block printed by scripts/proof-block.mjs for the head', async () => {
    expect(await proofProblems({ body: block(HEAD), headSha: HEAD, changedFiles: [] }, noDeps)).toEqual([]);
  });

  it('fails the real #3630 Proof (a checklist of claims, no command, no output, no stamp)', async () => {
    const problems = await proofProblems({ body: hardGatesFixtureBody('pr-3630-body.md'), headSha: HEAD, changedFiles: [] }, noDeps);
    expect(problems.join('\n')).toMatch(/no `Head: <40-character sha>` stamp/);
    expect(problems.join('\n')).toMatch(/no command with its output/);
  });

  it('fails a Proof section with prose and a command that has no output', async () => {
    const body = `## Proof\n\nHead: ${HEAD}\n\n\`\`\`text\n$ npx vitest run x\n# exit 0\n\`\`\`\n`;
    expect((await proofProblems({ body, headSha: HEAD, changedFiles: [] }, noDeps)).join('\n')).toMatch(/has no output/);
  });

  it('fails placeholder output and a placeholder command', async () => {
    const outputs = ['$ npx vitest run x\n...\n# exit 0', '$ npx vitest run x\n(output omitted)\n# exit 0', '$ <command>\nall good\n# exit 0'];
    for (const run of outputs) expect((await proofProblems({ body: block(HEAD, run), headSha: HEAD, changedFiles: [] }, noDeps)).length, run).toBeGreaterThan(0);
  });

  it('fails a block stamped with an older commit (copied from before the last push)', async () => {
    const problems = await proofProblems({ body: block(OLDER), headSha: HEAD, changedFiles: [] }, noDeps);
    expect(problems.join('\n')).toMatch(/stamped bbbbbbbbb, not the head aaaaaaaaa/);
  });

  it('fails a malformed (short) stamp', async () => {
    const problems = await proofProblems({ body: block('abc1234'), headSha: HEAD, changedFiles: [] }, noDeps);
    expect(problems.join('\n')).toMatch(/not a full 40-character sha/);
  });

  it('fails when no run exits 0', async () => {
    const run = '$ npx vitest run x\n 1 failed\n# exit 1';
    expect((await proofProblems({ body: block(HEAD, run), headSha: HEAD, changedFiles: [] }, noDeps)).join('\n')).toMatch(/no run ends with `# exit 0`/);
  });

  it('fails a git rev-parse HEAD run that printed another commit', async () => {
    const run = `$ git rev-parse HEAD\n${OLDER}\n# exit 0`;
    expect((await proofProblems({ body: block(HEAD, run), headSha: HEAD, changedFiles: [] }, noDeps)).join('\n')).toMatch(/printed bbbbbbbbb, not the head/);
  });

  it('fails a missing Proof section, and two Proof sections (a stale copy hiding behind a fresh one)', async () => {
    expect((await proofProblems({ body: '## Problem\nx', headSha: HEAD, changedFiles: [] }, noDeps)).join('\n')).toMatch(/no `## Proof` section/);
    expect((await proofProblems({ body: `${block(HEAD)}\n${block(OLDER)}`, headSha: HEAD, changedFiles: [] }, noDeps)).join('\n')).toMatch(/more than one `## Proof`/);
  });

  it('does not read a stamp or command written inside an HTML comment', async () => {
    const body = `## Proof\n\n<!-- Head: ${HEAD}\n\`\`\`text\n$ npx vitest run x\nok\n# exit 0\n\`\`\` -->\n`;
    expect((await proofProblems({ body, headSha: HEAD, changedFiles: [] }, noDeps)).length).toBeGreaterThan(0);
  });

  describe('a named proof file', () => {
    const file = 'tasks/proof-x.md';
    const text = `Head: ${OLDER}\n\n\`\`\`text\n$ npx vitest run x\n 3 passed\n# exit 0\n\`\`\`\n`;
    const body = `## Proof\n\nProof file: \`${file}\`\n`;
    const files = [{ filename: file, status: 'added' }];

    it('may carry an earlier stamp when only that file changed since', async () => {
      const deps: ProofDeps = { readFile: async () => text, changedBetween: async () => [file] };
      expect(await proofProblems({ body, headSha: HEAD, changedFiles: files }, deps)).toEqual([]);
    });

    it('fails when other files changed after the stamped commit', async () => {
      const deps: ProofDeps = { readFile: async () => text, changedBetween: async () => [file, 'src/lib/x.ts'] };
      expect((await proofProblems({ body, headSha: HEAD, changedFiles: files }, deps)).join('\n')).toMatch(/src\/lib\/x\.ts changed since/);
    });

    it('fails a file the PR does not change, an unreadable file, and a stamped commit that is not an ancestor (unknown, behind or diverged)', async () => {
      expect((await proofProblems({ body, headSha: HEAD, changedFiles: [] }, noDeps)).join('\n')).toMatch(/not a file this PR adds or changes/);
      expect((await proofProblems({ body, headSha: HEAD, changedFiles: files }, noDeps)).join('\n')).toMatch(/cannot be read/);
      const deps: ProofDeps = { readFile: async () => text, changedBetween: async () => null };
      expect((await proofProblems({ body, headSha: HEAD, changedFiles: files }, deps)).join('\n')).toMatch(/not an ancestor commit of the head/);
    });
  });

  describe('Reviewer A and B on #3635', () => {
    const file = 'tasks/proof-y.md';
    const body = `## Proof\n\nProof file: \`${file}\`\n`;
    const files = [{ filename: file, status: 'added' }];
    const fileText = (printed: string) => `Head: ${OLDER}\n\n\`\`\`text\n$ git rev-parse HEAD\n${printed}\n# exit 0\n\`\`\`\n`;
    const deps = (text: string): ProofDeps => ({ readFile: async () => text, changedBetween: async () => [file] });

    it('only an ancestor compare (ahead or identical) is trusted; behind and diverged are not', () => {
      expect(compareIsAncestor('ahead')).toBe(true);
      expect(compareIsAncestor('identical')).toBe(true);
      for (const status of ['behind', 'diverged', undefined, '']) expect(compareIsAncestor(status), String(status)).toBe(false);
    });

    it('a proof file stamped with an accepted earlier sha may print that sha from git rev-parse HEAD, and no other', async () => {
      expect(await proofProblems({ body, headSha: HEAD, changedFiles: files }, deps(fileText(OLDER)))).toEqual([]);
      expect((await proofProblems({ body, headSha: HEAD, changedFiles: files }, deps(fileText('c'.repeat(40))))).join('\n')).toMatch(/printed ccccccccc/);
    });

    it('a stamp or run written inside an HTML comment of a proof file is not read', async () => {
      const hidden = `<!--\nHead: ${HEAD}\n\`\`\`text\n$ npx vitest run x\n 3 passed\n# exit 0\n\`\`\`\n-->\n`;
      expect((await proofProblems({ body, headSha: HEAD, changedFiles: files }, deps(hidden))).join('\n')).toMatch(/no `Head: <40-character sha>` stamp/);
    });
  });

  it('parses several runs in one block', () => {
    const runs = proofRuns('```text\n$ a\none\n# exit 0\n$ b\ntwo\n# exit 2\n```');
    expect(runs).toEqual([{ command: 'a', output: ['one'], exit: 0 }, { command: 'b', output: ['two'], exit: 2 }]);
  });
});
