import { describe, it, expect } from 'vitest';
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import ts from 'typescript';

/**
 * Every LLM call that reaches llm_usage_log carries a `tool` tag (#2970).
 *
 * Untagged rows cost a day of tracing: 7,451 SEO enrich calls, eval-cap-parse runs and the Vault resume parse were all
 * logged as tool 'untagged' because callLLM falls back to that name when a caller passes none. This test parses every
 * TypeScript file in src/ and scripts/ (comments and strings cannot fool it) and fails on:
 *   1. a callLLM(...) call whose options object has no `tool` property (a spread of another object is reported too,
 *      since the tag cannot be seen: pass `tool` literally next to the spread);
 *   2. a recordLlmUsage(...) call whose `tool` is missing, empty or 'untagged', outside the allowed wrappers
 *      (callLLM forwards its caller's tag, which rule 1 checks).
 * The briefing router (generateBriefingJson) names its own tool and job inside the wrapper; recordLlmUsage requires
 * `tool` by type, so a direct write without one also fails tsc.
 */
const ROOT = execFileSync('git', ['rev-parse', '--show-toplevel'], { encoding: 'utf8' }).trim();
const FILES = execFileSync('git', ['ls-files', '--', 'src', 'scripts'], { cwd: ROOT, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 })
  .split('\n')
  .filter((f) => /\.(ts|tsx|mts)$/.test(f) && !/\.test\.tsx?$/.test(f) && !/\.d\.m?ts$/.test(f));

/** recordLlmUsage call sites whose `tool` is a forwarded caller tag, checked at the wrapper's call sites instead. */
const FORWARDING_WRAPPERS = new Set(['src/lib/llm/call-llm.ts']);

function calleeName(e: ts.Expression): string | null {
  if (ts.isIdentifier(e)) return e.text;
  if (ts.isPropertyAccessExpression(e)) return e.name.text;
  return null;
}

function toolProp(obj: ts.ObjectLiteralExpression): ts.PropertyAssignment | ts.ShorthandPropertyAssignment | undefined {
  return obj.properties.find((p): p is ts.PropertyAssignment | ts.ShorthandPropertyAssignment =>
    (ts.isPropertyAssignment(p) || ts.isShorthandPropertyAssignment(p)) && !!p.name && ts.isIdentifier(p.name) && p.name.text === 'tool');
}

export function untaggedCalls(file: string, src: string): string[] {
  const sf = ts.createSourceFile(file, src, ts.ScriptTarget.Latest, true, file.endsWith('x') ? ts.ScriptKind.TSX : ts.ScriptKind.TS);
  const out: string[] = [];
  const where = (n: ts.Node) => `${file}:${sf.getLineAndCharacterOfPosition(n.getStart()).line + 1}`;
  const visit = (n: ts.Node) => {
    if (ts.isCallExpression(n)) {
      const name = calleeName(n.expression);
      const arg = n.arguments[0];
      if (name === 'callLLM') {
        if (!arg || !ts.isObjectLiteralExpression(arg)) out.push(`${where(n)} callLLM options are not an object literal (the tool tag cannot be checked)`);
        else if (!toolProp(arg)) out.push(`${where(n)} callLLM without a tool tag`);
      }
      if (name === 'recordLlmUsage' && !FORWARDING_WRAPPERS.has(file)) {
        const prop = arg && ts.isObjectLiteralExpression(arg) ? toolProp(arg) : undefined;
        if (!prop) out.push(`${where(n)} recordLlmUsage without a tool tag`);
        else if (ts.isPropertyAssignment(prop) && ts.isStringLiteralLike(prop.initializer) && /^(untagged)?$/.test(prop.initializer.text)) {
          out.push(`${where(n)} recordLlmUsage with tool '${prop.initializer.text}'`);
        }
      }
    }
    ts.forEachChild(n, visit);
  };
  visit(sf);
  return out;
}

describe('every LLM call reaching llm_usage_log carries a tool tag', () => {
  it('the scan includes files directly under src/ and scripts/, not only nested ones', () => {
    expect(FILES).toContain('scripts/eval-cap-parse.ts');
    expect(FILES).toContain('scripts/eval-seo-enrich-model.mts');
    expect(FILES).toContain('src/proxy.ts');
    expect(FILES.some((f) => /^scripts\/[^/]+\.(ts|mts)$/.test(f))).toBe(true);
    expect(FILES.some((f) => /^src\/[^/]+\.tsx?$/.test(f))).toBe(true);
    expect(FILES.some((f) => /\.d\.m?ts$/.test(f))).toBe(false);
  });

  it('no untagged callLLM or recordLlmUsage call in src/ or scripts/', () => {
    const hits = FILES.flatMap((f) => untaggedCalls(f, readFileSync(`${ROOT}/${f}`, 'utf8')));
    expect(hits).toEqual([]);
  });

  it('the checker catches what it should and ignores comments', () => {
    const src = `
      // callLLM({ job: 'reasoning' }) in a comment is not a call
      const a = await callLLM({ system, user, job: 'drafting' });
      const b = await callLLM({ system, user, tool: 'linkedin_post' });
      const c = await callLLM(opts);
      void recordLlmUsage({ tool: 'untagged', provider: 'openai' });
      void recordLlmUsage({ tool: 'chat', provider: 'openai' });`;
    expect(untaggedCalls('x.ts', src)).toEqual([
      'x.ts:3 callLLM without a tool tag',
      'x.ts:5 callLLM options are not an object literal (the tool tag cannot be checked)',
      'x.ts:6 recordLlmUsage with tool \'untagged\'',
    ]);
  });
});
