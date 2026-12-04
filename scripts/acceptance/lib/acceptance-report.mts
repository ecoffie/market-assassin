/**
 * Shared harness for deterministic acceptance runs (capability statement rebuild, MRR, ...): named checks grouped by
 * case, a JSON + Markdown report, and a non-zero exit on any failure. Reports go to a path the caller passes (default:
 * ./acceptance-out/, which is git-ignored territory the caller should keep out of commits): they hold customer
 * output, so they never belong in the public repo.
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';

export interface Check { case: string; label: string; ok: boolean; detail?: unknown }

export function createReport(name: string) {
  const checks: Check[] = [];
  const sections: Array<{ case: string; title: string; body: string }> = [];
  const started = new Date().toISOString();
  return {
    check(caseName: string, label: string, ok: boolean, detail?: unknown): boolean {
      checks.push({ case: caseName, label, ok, ...(detail === undefined ? {} : { detail }) });
      console.log(`${ok ? 'PASS' : 'FAIL'} [${caseName}] ${label}${!ok && detail !== undefined ? ` :: ${JSON.stringify(detail).slice(0, 400)}` : ''}`);
      return ok;
    },
    section(caseName: string, title: string, body: string) { sections.push({ case: caseName, title, body }); },
    get failures() { return checks.filter((c) => !c.ok); },
    /** Write <out>.json and <out>.md; returns the exit code (1 on any failure). */
    finish(outBase: string): number {
      mkdirSync(dirname(outBase), { recursive: true });
      const failed = checks.filter((c) => !c.ok);
      const json = { name, started, finished: new Date().toISOString(), passed: checks.length - failed.length, failed: failed.length, checks, sections };
      writeFileSync(`${outBase}.json`, JSON.stringify(json, null, 2));
      const md: string[] = [`# ${name}`, '', `**${failed.length ? 'FAIL' : 'PASS'}**: ${checks.length - failed.length} passed, ${failed.length} failed.`, ''];
      const cases = [...new Set(checks.map((c) => c.case))];
      for (const c of cases) {
        md.push(`## ${c}`, '');
        for (const k of checks.filter((x) => x.case === c)) md.push(`- ${k.ok ? 'PASS' : '**FAIL**'} ${k.label}${!k.ok && k.detail !== undefined ? `: \`${JSON.stringify(k.detail).slice(0, 300)}\`` : ''}`);
        md.push('');
        for (const s of sections.filter((x) => x.case === c)) md.push(`### ${s.title}`, '', s.body, '');
      }
      writeFileSync(`${outBase}.md`, md.join('\n'));
      console.log(`\n${failed.length ? 'FAIL' : 'PASS'}: ${checks.length - failed.length}/${checks.length}. Report: ${outBase}.md`);
      return failed.length ? 1 : 0;
    },
  };
}

export function argValues(flag: string, argv: string[] = process.argv): string[] {
  const out: string[] = [];
  for (let i = 0; i < argv.length; i++) if (argv[i] === flag && argv[i + 1] !== undefined) out.push(argv[++i]!);
  return out;
}
export function argValue(flag: string, argv: string[] = process.argv): string | undefined {
  return argValues(flag, argv)[0];
}
export const defaultOut = (name: string) => join('acceptance-out', `${name}-${new Date().toISOString().replace(/[:.]/g, '-')}`);
