import { describe, expect, it } from 'vitest';
import { addedLinesOfPr, selfReviewProblems, type ReviewFile } from './self-review-gate';
import { branchAudit, scanTraps, selfReviewBlock } from '../../../scripts/self-check.mjs';

const HEAD = 'c'.repeat(40);
const OLDER = 'd'.repeat(40);

const patch = (...added: string[]) => `@@ -1,0 +1,${added.length} @@\n${added.map((l) => `+${l}`).join('\n')}`;
const tsFile = (filename: string, ...added: string[]): ReviewFile => ({ filename, status: 'added', patch: patch(...added) });
const docFile = (filename = 'docs/x.md'): ReviewFile => ({ filename, status: 'modified', patch: patch('plain words') });

/** The block scripts/self-check.mjs prints for these files at `head`, with every Answer filled in. */
async function printedBlock(files: ReviewFile[], head: string, answer = 'The caller sees `unknown`, not an empty list; the test `reads a throw as unknown` pins it.') {
  const added = await addedLinesOfPr(files);
  const { touched } = scanTraps(added);
  const { branches } = branchAudit(added);
  return selfReviewBlock(touched, branches, head).replace(/Answer: $/gm, `Answer: ${answer}`);
}

describe('Principle 10: Self-review is regenerated on the head and answers every trap the diff touches', () => {
  const catchFile = tsFile('src/lib/release/x.ts', 'export async function read() {', '  try { return await fetchIt(); } catch { return []; }', '}');

  it('passes the block self-check.mjs prints for this diff, stamped with the head, answers filled', async () => {
    const body = `## Self-review\n${(await printedBlock([catchFile], HEAD)).replace(/^## Self-review\n/, '')}`;
    expect(await selfReviewProblems({ body, headSha: HEAD, files: [catchFile] })).toEqual([]);
  });

  it('passes a docs-only diff that says no trap matched', async () => {
    const body = await printedBlock([docFile()], HEAD);
    expect(await selfReviewProblems({ body, headSha: HEAD, files: [docFile()] })).toEqual([]);
  });

  it('fails a section copied from an older commit (#3630: Self-review prose written before the last push)', async () => {
    const body = await printedBlock([catchFile], OLDER);
    const problems = await selfReviewProblems({ body, headSha: HEAD, files: [catchFile] });
    expect(problems.join('\n')).toMatch(/stamped ddddddddd, not the head ccccccccc: it was copied from an older commit/);
  });

  it('fails the real #3630 shape: a "Self-review:" sentence inside Risk and no section at all', async () => {
    const body = 'Self-review: the 3 new branch lines in `positiveAmount` are exercised by the null/0/non-numeric test.';
    expect((await selfReviewProblems({ body, headSha: HEAD, files: [catchFile] })).join('\n')).toMatch(/no `## Self-review` section/);
  });

  it('fails an unstamped block and a block with an unstamped placeholder', async () => {
    const body = (await printedBlock([catchFile], HEAD)).replace(/Head: .*/, 'Head: <unstamped: commit first, then re-run>');
    expect((await selfReviewProblems({ body, headSha: HEAD, files: [catchFile] })).join('\n')).toMatch(/Head stamp|no `Head/);
  });

  it('fails a blank trap Answer, a placeholder Answer, and a trap that is not listed', async () => {
    const blank = (await printedBlock([catchFile], HEAD)).replace(/Answer: .*$/gm, 'Answer: ');
    expect((await selfReviewProblems({ body: blank, headSha: HEAD, files: [catchFile] })).join('\n')).toMatch(/T6 failure-read-as-none has a blank or placeholder Answer/);
    const tbd = (await printedBlock([catchFile], HEAD)).replace(/Answer: .*$/gm, 'Answer: TBD');
    expect((await selfReviewProblems({ body: tbd, headSha: HEAD, files: [catchFile] })).join('\n')).toMatch(/blank or placeholder Answer/);
    const unlisted = `## Self-review\n\nHead: ${HEAD}\n\nNo known trap matched this diff (docs/agents/known-traps.md).\n`;
    expect((await selfReviewProblems({ body: unlisted, headSha: HEAD, files: [catchFile] })).join('\n')).toMatch(/touches T6 failure-read-as-none but the section does not list it/);
  });

  it('fails a branch file the section omits (the file self-check.mjs flags)', async () => {
    const branchy = tsFile('src/lib/release/decide.ts', 'export function decide(a: number) {', '  if (a > 1) return 1;', '  if (a < 0) return 2;', '  return 3;', '}');
    const added = await addedLinesOfPr([branchy]);
    expect(branchAudit(added).branches.length).toBeGreaterThan(0);
    const body = `## Self-review\n\nHead: ${HEAD}\n\nNo known trap matched this diff (docs/agents/known-traps.md).\n`;
    expect((await selfReviewProblems({ body, headSha: HEAD, files: [branchy] })).join('\n')).toMatch(/`src\/lib\/release\/decide\.ts` adds decision branches/);
    const full = await printedBlock([branchy], HEAD);
    expect(await selfReviewProblems({ body: full, headSha: HEAD, files: [branchy] })).toEqual([]);
  });

  it('reads a file whose patch GitHub omitted from the head file and treats every line as added', async () => {
    const big: ReviewFile = { filename: 'src/lib/release/big.ts', status: 'modified' };
    const readFile = async () => 'try { x(); } catch { return []; }\n';
    const body = `## Self-review\n\nHead: ${HEAD}\n\nNo known trap matched this diff.\n`;
    expect((await selfReviewProblems({ body, headSha: HEAD, files: [big], readFile })).join('\n')).toMatch(/touches T6/);
  });

  it('does not read a section written inside a code fence or an HTML comment', async () => {
    const body = `<!--\n## Self-review\nHead: ${HEAD}\nNo known trap matched this diff\n-->\n\`\`\`\n## Self-review\n\`\`\``;
    expect((await selfReviewProblems({ body, headSha: HEAD, files: [docFile()] })).join('\n')).toMatch(/no `## Self-review` section/);
  });
});

describe('Reviewer A on #3635 (P2): a rename or mode change adds no lines', () => {
  const read = async () => 'const x = 1;\nif (a) { return []; }\n';

  it('skips a file with no patch and additions 0, but still reads a file whose patch was omitted for size', async () => {
    const renamed: ReviewFile = { filename: 'src/lib/moved.ts', status: 'renamed', additions: 0 };
    expect(await addedLinesOfPr([renamed], read)).toEqual({});
    const huge: ReviewFile = { filename: 'src/lib/huge.ts', status: 'modified', additions: 900 };
    expect(Object.keys(await addedLinesOfPr([huge], read))).toEqual(['src/lib/huge.ts']);
    const unknown: ReviewFile = { filename: 'src/lib/unknown.ts', status: 'modified' };
    expect(Object.keys(await addedLinesOfPr([unknown], read))).toEqual(['src/lib/unknown.ts']);
  });
});
