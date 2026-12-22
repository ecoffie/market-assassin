/** scripts/eval/report-lint.mts: the CLI exit codes and both data shapes it accepts (known-traps.md T9). */
import { describe, expect, it, vi } from 'vitest';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { main } from '../../scripts/eval/report-lint.mts';

const dir = mkdtempSync(join(tmpdir(), 'report-lint-'));
const file = (name: string, text: string) => { const p = join(dir, name); writeFileSync(p, text); return p; };
const footer = 'Excluded 6 company ids. This does not justify a new tool.';
const records = [{ id: '36C24823P0010', fate: 'retrieved_not_used' }];

describe('report-lint CLI', () => {
  vi.spyOn(console, 'log').mockImplementation(() => {});
  vi.spyOn(console, 'error').mockImplementation(() => {});
  it('exits 2 without both paths, or when the data has no records[]', () => {
    expect(main([])).toBe(2);
    expect(main([file('a.md', footer), file('bad.json', '{"rows":[]}')])).toBe(2);
  });
  it('exits 1 on a wrong "never found" claim, from a bare ReportData or coverage-diff --json output as is', () => {
    const summary = file('s.md', `Haiku never found 36C24823P0010. ${footer}`);
    expect(main([summary, file('bare.json', JSON.stringify({ records }))])).toBe(1);
    expect(main([summary, file('cd.json', JSON.stringify({ candidate: 'x', report_data: { records } }))])).toBe(1);
  });
  it('exits 0 on a summary the rows support', () => {
    expect(main([file('ok.md', `Haiku retrieved 36C24823P0010 in r1. ${footer}`), file('ok.json', JSON.stringify({ records }))])).toBe(0);
  });
});
