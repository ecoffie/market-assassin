/**
 * Benchmark report writer (tasks/claude-mcp-baseline-benchmark-design.md (planned) §5, build step 5). Produces
 * tasks/ask-mindy-vs-claude-mcp-<YYYY-MM-DD>.md, committed with the PR whose release it gates:
 *   1. header (commit, preview, baseline set version, flags, judge model)
 *   2. HARD gate table   3. SOFT table   4. learnings (candidates for a human to accept or drop)
 *   5. where Ask Mindy is better   6. baseline errors (never copied)
 * Holds only synthetic company data and public federal records, like the fixtures; contact emails are masked.
 */
import { readFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { BENCHMARK_DIR, type BenchmarkRow } from './benchmark-run';
import { HARD_DIMENSIONS } from './benchmark-grade';

export interface ReportMeta {
  date: string;
  commit: string;
  host: string;
  set_version: number;
  flags: string[];
  judge_model: string | null;
}

/** Tool names the operator's baseline transcript called, in order (for the approach comparison). */
export function baselineTools(id: string, root = process.cwd()): string[] {
  const f = join(root, BENCHMARK_DIR, 'baseline', `${id}.json`);
  if (!existsSync(f)) return [];
  const t = JSON.parse(readFileSync(f, 'utf8')) as { tool_calls?: Array<{ tool?: string }> };
  return (t.tool_calls ?? []).map((c) => String(c.tool ?? '')).filter(Boolean);
}

const mask = (s: string) => s.replace(/([\w.+-])[\w.+-]*@([\w-]+(?:\.[\w-]+)+)/g, '$1…@$2');
const cell = (s: string) => mask(s).replace(/\|/g, '\\|').replace(/\n/g, ' ').slice(0, 140);
const v = (r: { verdict: string; ask: string[] }) => (r.verdict === 'not_graded' ? '–' : r.ask.length ? `${r.verdict === 'worse' ? '**worse**' : r.verdict}: ${cell(r.ask.slice(0, 2).join('; '))}` : r.verdict);

export function writeReport(rows: Array<BenchmarkRow & { ask_tools?: string[] }>, meta: ReportMeta, root = process.cwd()): string {
  const out: string[] = [];
  const blocked = rows.filter((r) => r.error !== null || r.grade?.blocks_release);
  out.push(`# Ask Mindy vs Claude + Mindy MCP: ${meta.date}`, '');
  out.push(`- Ask Mindy commit: \`${meta.commit}\` on ${meta.host}`);
  out.push(`- Baseline set: version ${meta.set_version} (\`${BENCHMARK_DIR}\`)`);
  out.push(`- Flags: ${meta.flags.length ? meta.flags.map((f) => `\`${f}\``).join(', ') : 'none recorded'}`);
  out.push(`- Grader model: ${meta.judge_model ?? 'not run (deterministic checks only; missed facts and invented entities not graded)'}`);
  out.push(`- Result: **${blocked.length ? `BLOCKED (${blocked.map((r) => r.id).join(', ')})` : 'no HARD worse'}**`, '');

  out.push('## 1. HARD gates', '', `| Prompt | Baseline | ${HARD_DIMENSIONS.join(' | ')} |`, `|---|---|${HARD_DIMENSIONS.map(() => '---').join('|')}|`);
  for (const r of rows) {
    if (!r.grade) { out.push(`| ${r.id} | ${r.has_baseline ? 'yes' : 'no'} | error: ${cell(r.error ?? '')} |${HARD_DIMENSIONS.slice(1).map(() => '').join(' |')} |`); continue; }
    out.push(`| ${r.id}${r.mode_mismatch ? ` (${r.engine}, expected other)` : ''} | ${r.has_baseline ? 'yes' : 'no'} | ${HARD_DIMENSIONS.map((d) => v(r.grade!.hard[d])).join(' | ')} |`);
  }

  out.push('', '## 2. SOFT signals (reported, never blocking)', '', '| Prompt | Tone | Words (Ask / baseline) | Tools (Ask / baseline) |', '|---|---|---|---|');
  for (const r of rows) {
    const t = r.grade?.soft.tone;
    const base = baselineTools(r.id, root);
    out.push(`| ${r.id} | ${t ? v(t) : '–'} | ${t ? `${t.ask_signals.words} / ${t.baseline_signals?.words ?? '–'}` : '–'} | ${r.ask_tools?.length ?? '–'} / ${base.length || '–'} |`);
  }

  out.push('', '## 3. Learnings (candidates: accept with an owner and next step, or strike)', '');
  const learnings: string[] = [];
  for (const r of rows) {
    const base = baselineTools(r.id, root);
    const missingTools = base.filter((t, i) => base.indexOf(t) === i && !(r.ask_tools ?? []).includes(t));
    if (missingTools.length && r.ask_tools) learnings.push(`${r.id}: the baseline also called ${missingTools.map((t) => `\`${t}\``).join(', ')}. Owner: _, next step: _.`);
    const missed = r.judge && 'checks' in r.judge ? r.judge.checks.filter((c) => c.status === 'missing' && c.kind === 'other') : [];
    for (const m of missed.slice(0, 3)) learnings.push(`${r.id}: the baseline stated "${cell(m.fact)}" (supported by its tools); Ask Mindy did not. Owner: _, next step: _.`);
  }
  out.push(...(learnings.length ? learnings.map((l) => `- ${l}`) : ['- None found by the automatic checks. Add any from reading the answers side by side.']));

  out.push('', '## 4. Where Ask Mindy is better (do not regress these)', '');
  const better = rows.flatMap((r) => (r.grade ? HARD_DIMENSIONS.filter((d) => r.grade!.hard[d].verdict === 'better').map((d) => `${r.id} ${d}: baseline had ${cell((r.grade!.hard[d].baseline ?? []).slice(0, 2).join('; '))}`) : []));
  out.push(...(better.length ? better.map((b) => `- ${b}`) : ['- No dimension graded better.']));

  out.push('', '## 5. Baseline errors (statements its own tools did not support; never copy)', '');
  const errs = rows.flatMap((r) => (r.judge && 'baseline_errors' in r.judge ? r.judge.baseline_errors.map((e) => `${r.id}: ${cell(e)}`) : []));
  out.push(...(errs.length ? errs.map((e) => `- ${e}`) : [meta.judge_model ? '- None.' : '- Not checked (grader model not run).']));
  out.push('');
  return out.join('\n');
}
