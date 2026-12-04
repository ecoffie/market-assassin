/**
 * GATE: formatMindyCurrency(value) with no explicit emptyValue prints "$0" for null/undefined AND for 0, so an
 * unknown amount silently reads as a real $0 (CLAUDE.md rule 5). New calls must pass an explicit emptyValue
 * (formatMindyCurrency(v, 'not reported')) or use formatReportedAmount / formatAwardCeiling, which keep a real
 * $0 distinct from "not reported".
 *
 * BASELINE: the single-argument calls that existed when this gate landed (2026-11-30). Each is a wrapper over a
 * value that is either always present or already guarded upstream; review before adding to it. Shrink it,
 * never grow it.
 */
import { describe, expect, it } from 'vitest';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';

const BASELINE: Record<string, number> = {
  'src/components/app/panels/ContractorsPanel.tsx': 1,
  'src/components/app/panels/RecompetesPanel.tsx': 1,
  'src/components/app/contractors/ContractorSalesHistoryDrawer.tsx': 1,
  'src/components/app/contractors/ContractorProfileView.tsx': 1,
  'src/components/app/awards/IncumbentIntel.tsx': 1, // predecessor ceiling (/api/app/incumbent): semantics unverified, follow-up
  'src/lib/briefings/win-probability.ts': 1,
  'src/lib/contractor-sales-history.ts': 1,
  'src/lib/mindy/formatters.ts': 1, // formatReportedAmount itself, after its own null/0 guard
};

function walk(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) { if (name !== 'node_modules' && !name.startsWith('.')) walk(p, out); }
    else if (/\.(ts|tsx)$/.test(name) && !/\.test\.tsx?$/.test(name)) out.push(p);
  }
  return out;
}

/** Count formatMindyCurrency( calls whose argument list has no top-level comma (= no emptyValue). */
export function singleArgCalls(src: string): number {
  let count = 0;
  const re = /formatMindyCurrency\(/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(src))) {
    if (/function\s+$/.test(src.slice(Math.max(0, m.index - 9), m.index))) continue; // the declaration
    let depth = 1, i = m.index + m[0].length, comma = false;
    for (; i < src.length && depth > 0; i++) {
      const c = src[i];
      if (c === '(' || c === '[' || c === '{') depth++;
      else if (c === ')' || c === ']' || c === '}') depth--;
      else if (c === ',' && depth === 1) comma = true;
    }
    if (!comma) count++;
  }
  return count;
}

describe('formatMindyCurrency calls pass an explicit emptyValue (gate)', () => {
  it('no NEW single-argument formatMindyCurrency call (unknown would read as $0)', () => {
    const root = process.cwd();
    const offenders: string[] = [];
    for (const file of walk(join(root, 'src'))) {
      const rel = relative(root, file);
      const n = singleArgCalls(readFileSync(file, 'utf8'));
      if (n > (BASELINE[rel] ?? 0)) offenders.push(`${rel}: ${n} single-argument call(s), baseline ${BASELINE[rel] ?? 0}`);
    }
    expect(offenders).toEqual([]);
  });

  it('the counter sees a single-arg call, ignores calls with an emptyValue and the declaration', () => {
    expect(singleArgCalls('x(formatMindyCurrency(v))')).toBe(1);
    expect(singleArgCalls("x(formatMindyCurrency(f(a, b)))")).toBe(1);
    expect(singleArgCalls("x(formatMindyCurrency(v, 'not reported'))")).toBe(0);
    expect(singleArgCalls("export function formatMindyCurrency(value?: number | null, emptyValue = '$0') {}")).toBe(0);
  });
});
