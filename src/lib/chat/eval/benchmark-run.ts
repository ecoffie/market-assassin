/**
 * Claude + Mindy MCP baseline benchmark: the pure half of the runner (tasks/claude-mcp-baseline-benchmark-design.md (planned)
 * §3, build step 2). scripts/ask-mindy-baseline.mts --set claude-mcp-baseline does the network calls (upload the
 * synthetic attachments to the test session, ask, collect the trace evidence) and hands the result here.
 */
import { readFileSync, existsSync, readdirSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { join } from 'node:path';
import { gradeDeterministic, type BenchmarkAnswer, type DeterministicGrade } from './benchmark-grade';
import type { ToolEvidence } from './grade';
import { judgeBenchmark, mergeJudge, type JudgeResult } from './benchmark-judge';

export const BENCHMARK_DIR = 'tests/fixtures/claude-mcp-baseline';

export interface BenchmarkPrompt {
  id: string;
  prompt: string;
  attachments?: string[];
  surface: 'app' | 'map';
  mode: 'research' | 'standard';
  dimensions: string[];
  expected_help_id?: string | null;
}

export function loadBenchmarkPrompts(root = process.cwd()): { version: number; prompts: BenchmarkPrompt[] } {
  return JSON.parse(readFileSync(join(root, BENCHMARK_DIR, 'prompts.json'), 'utf8'));
}

/**
 * Prompts the live run sends. Help (H) and near-miss (N) prompts are graded by the routing unit test
 * (claude-mcp-baseline-fixtures.unit.test.ts) and only run live when named in --only.
 */
export function promptsToRun(all: BenchmarkPrompt[], only: Set<string> | null): BenchmarkPrompt[] {
  return all.filter((p) => (only ? only.has(p.id) : p.id.startsWith('B')));
}

/** One evidence string from a turn's trace tools (what the figure tracer reads). */
export function evidenceText(evidence: ToolEvidence[]): string {
  return evidence.map((e) => e.result_excerpt ?? '').filter(Boolean).join('\n');
}

/** The stored operator transcript (baseline/<id>.json), as a gradable answer; null when not recorded yet. */
export function loadBaseline(id: string, root = process.cwd()): BenchmarkAnswer | null {
  // ASK_MINDY_BENCHMARK_BASELINE_DIR: reference transcripts kept OUTSIDE the repo (built from a saved arm's traces by
  // scripts/eval/bench-baseline-from-traces.mts; they hold tool excerpts, and this repo is public). When set, it is the
  // only place looked at, so a stale in-repo file can never stand in for the chosen reference.
  const dir = process.env.ASK_MINDY_BENCHMARK_BASELINE_DIR || join(root, BENCHMARK_DIR, 'baseline');
  const f = join(dir, `${id}.json`);
  if (!existsSync(f)) return null;
  const t = JSON.parse(readFileSync(f, 'utf8')) as { answer?: string; tool_calls?: Array<{ result_excerpt?: string }> };
  return { answer: String(t.answer ?? ''), evidence: (t.tool_calls ?? []).map((c) => c.result_excerpt ?? '').join('\n') };
}

/**
 * The reference set in ASK_MINDY_BENCHMARK_BASELINE_DIR as one hash (sorted file names and contents of its .json
 * files), or null when the variable is unset. Two runs graded against different reference sets give different
 * deterministic and judge verdicts, so the run fingerprint records it (Codex on #3500).
 */
export function baselineSetSha256(env: Record<string, string | undefined> = process.env): string | null {
  const dir = env.ASK_MINDY_BENCHMARK_BASELINE_DIR;
  if (!dir) return null;
  // A mistyped or empty reference folder would grade nothing against it: the run stops here, before any paid call
  // (the run fingerprint is built before the first case), never runs with a hash of "nothing" (Neon on #3500).
  if (!existsSync(dir)) throw new Error(`ASK_MINDY_BENCHMARK_BASELINE_DIR does not exist: ${dir}`);
  const files = readdirSync(dir).filter((f) => f.endsWith('.json')).sort();
  if (!files.length) throw new Error(`ASK_MINDY_BENCHMARK_BASELINE_DIR holds no reference .json files: ${dir}`);
  const h = createHash('sha256');
  for (const f of files) h.update(`${f}\0${readFileSync(join(dir, f), 'utf8')}\0`);
  return h.digest('hex');
}

/** The prompt's attached files as the chat upload sends them (name = file name, text = contents). */
export function attachmentFiles(p: BenchmarkPrompt, root = process.cwd()): Array<{ name: string; text: string }> {
  return (p.attachments ?? []).map((f) => ({ name: f.split('/').pop() ?? f, text: readFileSync(join(root, BENCHMARK_DIR, f), 'utf8') }));
}

export function attachmentText(p: BenchmarkPrompt, root = process.cwd()): string {
  return (p.attachments ?? []).map((f) => readFileSync(join(root, BENCHMARK_DIR, f), 'utf8')).join('\n');
}

/** Emails written in the customer's own file (exempt from the contact-citation check). */
export function ownEmailsIn(text: string): string[] {
  return text.match(/[\w.+-]+@[\w-]+(?:\.[\w-]+)+/g) ?? [];
}

export interface BenchmarkRow {
  id: string;
  /** The engine that answered (`research` from the stream's mode event, else `standard`). */
  engine: 'research' | 'standard';
  mode_mismatch: boolean;
  has_baseline: boolean;
  grade: DeterministicGrade | null;
  error: string | null;
  /** Grader-model result (build step 4), when the run used --judge. */
  judge?: JudgeResult | { error: string };
}

export function gradeRow(p: BenchmarkPrompt, run: { answer: string; evidence: ToolEvidence[]; engine: 'research' | 'standard'; error: string | null }, root = process.cwd()): BenchmarkRow {
  const baseline = loadBaseline(p.id, root);
  const files = attachmentText(p, root);
  const base = { id: p.id, engine: run.engine, mode_mismatch: run.engine !== p.mode, has_baseline: !!baseline };
  if (run.error) return { ...base, grade: null, error: run.error };
  const grade = gradeDeterministic({
    ask: { answer: run.answer, evidence: evidenceText(run.evidence), attachments: files },
    baseline: baseline ? { ...baseline, attachments: files } : null,
    dimensions: p.dimensions,
    ownEmails: ownEmailsIn(files),
    outreach: p.dimensions.includes('tone') && /\bemail\b/i.test(p.prompt),
  });
  return { ...base, grade, error: null };
}

/** Markdown gate table (prompt × hard dimension) plus the soft tone column. The full report is build step 5. */
export function gateTable(rows: BenchmarkRow[]): string {
  const head = '| Prompt | Engine | Baseline | facts | missed_facts | dates | sourcing | tone (soft) | Blocks |\n|---|---|---|---|---|---|---|---|---|';
  const cell = (r: { verdict: string; ask: string[] }) => (r.verdict === 'not_graded' ? '–' : r.ask.length ? `${r.verdict}: ${r.ask.slice(0, 3).join('; ')}` : r.verdict);
  const lines = rows.map((r) => {
    if (!r.grade) return `| ${r.id} | ${r.engine} | ${r.has_baseline ? 'yes' : 'no'} | error: ${r.error} | | | | | yes |`;
    const g = r.grade;
    return `| ${r.id} | ${r.engine}${r.mode_mismatch ? ' (expected other)' : ''} | ${r.has_baseline ? 'yes' : 'no'} | ${cell(g.hard.facts)} | ${cell(g.hard.missed_facts)} | ${cell(g.hard.dates)} | ${cell(g.hard.sourcing)} | ${cell(g.soft.tone)} | ${g.blocks_release ? 'YES' : 'no'} |`;
  });
  return [head, ...lines].join('\n');
}

export function blocksRelease(rows: BenchmarkRow[]): boolean {
  return rows.some((r) => r.error !== null || r.grade?.blocks_release);
}

/**
 * Add the grader-model checks (missed facts, invented entities) to a graded row. A judge failure is recorded on the
 * row and blocks release (a HARD gate that could not run is not a pass).
 */
export async function judgeRow(
  row: BenchmarkRow,
  p: BenchmarkPrompt,
  run: { answer: string; evidence: ToolEvidence[] },
  opts: Parameters<typeof judgeBenchmark>[1] = {},
  root = process.cwd(),
): Promise<BenchmarkRow> {
  if (!row.grade) return row;
  try {
    const baseline = loadBaseline(p.id, root);
    const judge = await judgeBenchmark({ ask: { answer: run.answer, evidence: evidenceText(run.evidence), attachments: attachmentText(p, root) }, baseline }, opts);
    return { ...row, judge, grade: mergeJudge(row.grade, judge, p.dimensions) };
  } catch (e) {
    return { ...row, judge: { error: e instanceof Error ? e.message : String(e) }, error: `judge: ${e instanceof Error ? e.message : String(e)}` };
  }
}
