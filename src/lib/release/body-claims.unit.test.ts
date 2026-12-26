import { describe, expect, it } from 'vitest';
import { bodyClaimProblems, claimFailure, proseAbsenceClaims, structuredClaims, type ClaimDeps } from './body-claims';
import { FIND_OPPORTUNITIES_3630, hardGatesFixtureBody } from './__fixtures__/hard-gates-fixtures';

const HEAD = 'd842e16abe95d4aa4cbdc2ac412b44dc59c5e2df';
const FIND = 'src/lib/opportunities/find-opportunities.ts';
const CEILING = 'src/lib/mcp/tools/vehicle-ceiling.ts';

const files = (m: Record<string, string>): ClaimDeps => ({ readFile: async (p) => m[p] ?? null });

describe('Principle 8: a factual claim about a named file is checked against that file on HEAD', () => {
  const body3630 = hardGatesFixtureBody('pr-3630-body.md');

  it('fails the real #3630 body: "find-opportunities.ts ... no award lookup" with no checked claim behind it', async () => {
    const problems = await bodyClaimProblems({ body: body3630, headSha: HEAD }, files({ [FIND]: FIND_OPPORTUNITIES_3630 }));
    expect(problems.join('\n')).toMatch(/asserts an absence about `find-opportunities\.ts` without a checked claim/);
  });

  it('fails a body that backs the "no award lookup" claim with a claim the file contradicts (the #3630 twin-drift)', async () => {
    const body = body3630.replace(
      /`find-opportunities\.ts` Coming back \(reads the DB only, no award lookup: still shows unknown, out of scope here\)/,
      `\`${FIND}\` does not mention \`usaspendingCompetitionLookup\``,
    );
    const problems = await bodyClaimProblems({ body, headSha: HEAD }, files({ [FIND]: FIND_OPPORTUNITIES_3630 }));
    expect(problems.join('\n')).toMatch(/claims `src\/lib\/opportunities\/find-opportunities\.ts` does not mention `usaspendingCompetitionLookup`, but it does/);
  });

  it('passes the corrected claim: the file mentions the lookup, and the other absence claim names its file with a true claim', async () => {
    const body = body3630
      .replace(/`find-opportunities\.ts` Coming back \(reads the DB only, no award lookup: still shows unknown, out of scope here\)/,
        `\`${FIND}\` mentions \`usaspendingCompetitionLookup\` (Coming back does an award lookup; its unknown ceiling is out of scope here)`)
      .replace(/`vehicle-ceiling\.ts` \(Map vehicle grouping, not fed by this tool\)/,
        `\`${CEILING}\` does not mention \`expiringContracts\` (Map vehicle grouping, not fed by this tool)`);
    const problems = await bodyClaimProblems({ body, headSha: HEAD }, files({
      [FIND]: FIND_OPPORTUNITIES_3630,
      [CEILING]: 'export function vehicleCeiling() { return 1; }\n',
    }));
    expect(problems).toEqual([]);
  });

  it('runs claims against the code only: a symbol in a comment does not satisfy `uses`, and does not break `does not use`', async () => {
    const text = '// usaspendingCompetitionLookup is gone\nexport const x = 1;\n';
    const uses = await bodyClaimProblems({ body: `\`${FIND}\` uses \`usaspendingCompetitionLookup\`.`, headSha: HEAD }, files({ [FIND]: text }));
    expect(uses.join('\n')).toMatch(/does not/);
    const absent = await bodyClaimProblems({ body: `\`${FIND}\` does not use \`usaspendingCompetitionLookup\`.`, headSha: HEAD }, files({ [FIND]: text }));
    expect(absent).toEqual([]);
  });

  it('fails a claim about a file that is not at the head, and a bare file name (it can be two files)', async () => {
    expect((await bodyClaimProblems({ body: `\`${FIND}\` mentions \`x\`.`, headSha: HEAD }, files({}))).join('\n')).toMatch(/does not exist at d842e16ab/);
    expect((await bodyClaimProblems({ body: '`find-opportunities.ts` mentions `x`.', headSha: HEAD }, files({}))).join('\n')).toMatch(/name the full repo path/);
  });

  it('fails a body that names a repo path that does not exist, and exempts removed files and (planned) lines', async () => {
    const body = 'Reads `src/lib/nope/missing.ts` and `src/lib/gone/old.ts`.\n`src/lib/later/future.ts` (planned).';
    const problems = await bodyClaimProblems({ body, headSha: HEAD, goneFiles: ['src/lib/gone/old.ts'] }, files({}));
    expect(problems).toHaveLength(1);
    expect(problems[0]).toMatch(/missing\.ts/);
  });

  it('does not read claims inside fenced code or HTML comments', async () => {
    const body = `\`\`\`text\n\`${FIND}\` does not mention \`usaspendingCompetitionLookup\`\n\`\`\`\n<!-- \`${FIND}\` does not mention \`usaspendingCompetitionLookup\` -->\n`;
    expect(structuredClaims(body)).toEqual([]);
    expect(await bodyClaimProblems({ body, headSha: HEAD }, files({ [FIND]: FIND_OPPORTUNITIES_3630 }))).toEqual([]);
  });

  it('parses a multi-symbol claim and an exports claim', async () => {
    const body = `\`${FIND}\` mentions \`runFind\`, \`queryComingBack\` and \`usaspendingCompetitionLookup\`. \`${FIND}\` exports \`runFind\`.`;
    expect(structuredClaims(body).map((c) => [c.verb, c.symbols])).toEqual([['mentions', ['runFind', 'queryComingBack', 'usaspendingCompetitionLookup']], ['exports', ['runFind']]]);
    expect(await bodyClaimProblems({ body, headSha: HEAD }, files({ [FIND]: FIND_OPPORTUNITIES_3630 }))).toEqual([]);
  });

  it('does not treat counts and neutral prose as absence claims', () => {
    expect(proseAbsenceClaims('Reviewer: 0 P1 / 0 P2. `src/a.ts` (stored-row rule, unchanged).')).toEqual([]);
  });

  it('does not read self-check\'s branch-sample lines as absence claims (their samples are cut mid-line), but still reads everything else in the Self-review section', async () => {
    const sample = `- \`${FIND}\` (7 branch lines): \`if (!touched.length) return [];\` · \`try { x(); } catch { return [\`is not valid\`]; } // trap-ok: r`;
    const deps = files({ [FIND]: FIND_OPPORTUNITIES_3630 });
    expect(await bodyClaimProblems({ body: `## Self-review\n\n${sample}\n`, headSha: HEAD }, deps)).toEqual([]);
    const sneaky = `## Self-review\n\n${sample}\n\n\`${FIND}\` does not call \`x\`, no award lookup.\n`;
    expect((await bodyClaimProblems({ body: sneaky, headSha: HEAD }, deps)).join('\n')).toMatch(/asserts an absence about/);
    expect((await bodyClaimProblems({ body: `${sample}\n\n\`${FIND}\` does not mention \`usaspendingCompetitionLookup\`\n`, headSha: HEAD }, deps)).join('\n')).toMatch(/but it does/);
  });

  it('fails closed when a file cannot be read: the read error reaches the caller (hard-gates reports it as a problem)', async () => {
    await expect(bodyClaimProblems({ body: `\`${FIND}\` mentions \`x\`.`, headSha: HEAD }, { readFile: async () => { throw new Error('HTTP 503'); } })).rejects.toThrow('HTTP 503');
  });

  describe('Reviewers A and B on #3635', () => {
    const deps = files({ [FIND]: FIND_OPPORTUNITIES_3630 });

    it('a positive structured claim does not hide a prose absence claim in the same item', async () => {
      const body = `\`${FIND}\` mentions \`usaspendingCompetitionLookup\` (reads the DB only, no award lookup).\n`;
      expect((await bodyClaimProblems({ body, headSha: HEAD }, deps)).join('\n')).toMatch(/asserts an absence about/);
      expect(proseAbsenceClaims(body).map((c) => c.path)).toEqual([FIND]);
      const backed = `${body}\n\`${FIND}\` does not mention \`someSymbolThatIsAbsent\`\n`;
      expect(await bodyClaimProblems({ body: backed, headSha: HEAD }, deps)).toEqual([]);
    });

    it('a negative structured claim still keeps its own parenthetical, and does not lend its path to the next clause', () => {
      expect(proseAbsenceClaims(`\`${FIND}\` does not mention \`x1y\` (reads the DB only), \`src/a/other.ts\` (not fed by this tool)`).map((c) => c.path)).toEqual(['src/a/other.ts']);
    });

    it('past-tense pre-fix descriptions, "not touched by this PR" and **Not verified:** lines are not absence claims', () => {
      expect(proseAbsenceClaims(`Before this fix \`${FIND}\` did not call the lookup and did not use the cache.`)).toEqual([]);
      expect(proseAbsenceClaims(`\`${FIND}\` is not touched by this PR.`)).toEqual([]);
      expect(proseAbsenceClaims(`**Not verified:** \`${FIND}\` does not call the lookup in production.`)).toEqual([]);
      expect(proseAbsenceClaims(`- **Not verified:** \`${FIND}\` never reads the cache.`)).toEqual([]);
      expect(proseAbsenceClaims(`\`${FIND}\` never reads the cache.`).map((c) => c.path)).toEqual([FIND]);
      expect(proseAbsenceClaims(`\`${FIND}\` (reads the DB only, no award lookup)`).map((c) => c.path)).toEqual([FIND]);
    });

    it('`exports` reads code only and takes the alias, not the original name, of a re-export', () => {
      const claim = (symbols: string[]) => ({ path: 'src/a.ts', verb: 'exports' as const, symbols, line: '' });
      const text = "// export function inComment() {}\nfunction hidden() {}\nexport { hidden as visible, type Shape as PublicShape };\nexport function real() {}\n";
      expect(claimFailure(claim(['visible', 'PublicShape', 'real']), text)).toBeNull();
      expect(claimFailure(claim(['hidden']), text)).toMatch(/exports `hidden`, but it does not/);
      expect(claimFailure(claim(['Shape']), text)).toMatch(/exports `Shape`, but it does not/);
      expect(claimFailure(claim(['inComment']), text)).toMatch(/exports `inComment`, but it does not/);
    });
  });
});
