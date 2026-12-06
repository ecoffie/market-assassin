#!/usr/bin/env -S npx tsx
/**
 * Ask Mindy regression baseline — evidence-based.
 *
 * Sends the regression prompts to a running Ask Mindy route started with
 * ASK_MINDY_TRACE_EVENTS=true and ASK_MINDY_TRACE_RESULT_CHARS=200000 (full evidence; local/preview only), records each answer plus the turn's tool
 * evidence (tools, redacted args, result excerpts), and grades it with src/lib/chat/eval/grade.ts.
 *
 *   npx tsx scripts/ask-mindy-baseline.mts --host http://localhost:3000 --email <staff pro> [--token <MI token>|MI_AUTH_TOKEN] [--out <dir>] [--only R1,R3]
 *   npx tsx scripts/ask-mindy-baseline.mts --regrade <dir>      # re-score saved runs, no LLM calls
 *   npx tsx scripts/ask-mindy-baseline.mts --compare <beforeDir> <afterDir> [--md <file>]
 *       # before/after grade table from two runs' summary.json (or the fixture's official baseline via
 *       # --compare official <afterDir>); exits 1 on any regression — a regression blocks release
 *   npx tsx scripts/ask-mindy-baseline.mts --set claude-mcp-baseline --host <preview> --email <TEST account> [--only B1,B4] [--md <file>] [--judge] [--report <file> --commit <sha> --flags A,B]
 *       # the Claude + Mindy MCP baseline benchmark (tasks/claude-mcp-baseline-benchmark-design.md): uploads each
 *       # prompt's SYNTHETIC attachments to a fresh conversation, asks, and grades deterministically against the
 *       # stored operator transcript (benchmark-grade.ts); exits 1 when any HARD dimension is worse.
 *       # --judge adds the grader model (benchmark-judge.ts: missed facts, invented entities; needs ANTHROPIC_API_KEY;
 *       # model ASK_MINDY_BENCHMARK_JUDGE_MODEL, never the answering model).
 *   npx tsx scripts/ask-mindy-baseline.mts --set competition --host <preview> --email <TEST account> [--only C1,C31] [--profile-trade plumbing] [--md <file>]
 *       # Agent 4's 35 competition prompts, one check per PASS criterion (competition-grade.ts); exits 1 on any fail.
 *       # Mode is the account's: research for an allowlisted account; run B4S with a standard-mode account.
 *
 * - A partial is reported separately and never counted as a pass.
 * - Output goes OUTSIDE the repo by default (answers can carry customer-adjacent data).
 * - The fixture's official_baseline is the recorded result; this script compares, never overwrites it.
 * - Exits non-zero unless every scenario passes.
 */
import { readFileSync, mkdirSync, writeFileSync } from 'node:fs';
import { join, basename } from 'node:path';
import { randomUUID } from 'node:crypto';
import { tmpdir } from 'node:os';
import { grade, type Scenario, type ToolEvidence } from '../src/lib/chat/eval/grade';
import { compareRuns, type GradeRow } from '../src/lib/chat/eval/compare';
import { BENCHMARK_DIR, loadBenchmarkPrompts, promptsToRun, gradeRow, judgeRow, gateTable, blocksRelease } from '../src/lib/chat/eval/benchmark-run';
import { writeReport } from '../src/lib/chat/eval/benchmark-report';
import { gradeCompetition, competitionTable, type CompetitionPrompt, type CompetitionGrade } from '../src/lib/chat/eval/competition-grade';
import { evidenceText } from '../src/lib/chat/eval/benchmark-run';
import { JUDGE_MODEL_DEFAULT } from '../src/lib/chat/eval/benchmark-judge';
import { execSync } from 'node:child_process';

const arg = (k: string, d?: string) => {
  const i = process.argv.indexOf(`--${k}`);
  return i > -1 ? process.argv[i + 1] : d;
};
const fixture = JSON.parse(readFileSync(join(process.cwd(), 'tests/fixtures/ask-mindy-regression.json'), 'utf8')) as {
  scenarios: Scenario[];
  official_baseline?: { per_scenario: Record<string, string>; result: Record<string, number> };
};
const only = arg('only') ? new Set(arg('only')!.split(',')) : null;
const scenarios = fixture.scenarios.filter((s) => !only || only.has(s.id));

type Run = { answer: string; evidence: ToolEvidence[]; notices: string[]; ms: number; error: string | null; sessionId: string | null; engine: 'research' | 'standard'; actions?: Array<{ name: string; needs_confirm?: boolean }> };

function evidenceFromTraces(traces: Array<{ tools?: Array<Record<string, unknown>> }>): ToolEvidence[] {
  return traces.flatMap((t) => (t.tools ?? []).map((x) => ({
    tool: String(x.tool ?? ''), status: String(x.status ?? ''), error_category: (x.error_category as string) ?? null,
    args: (x.args as Record<string, unknown>) ?? null, result_excerpt: String(x.result_excerpt ?? ''),
    truncated: typeof x.result_chars === 'number' && x.result_chars > String(x.result_excerpt ?? '').length,
  })));
}

async function ask(host: string, email: string, token: string, prompt: string, sessionId0?: string, extra: { history?: Array<{ role: 'user' | 'assistant'; content: string }>; surface?: 'app' | 'map' } = {}): Promise<Run> {
  const started = Date.now();
  const res = await fetch(`${host}/api/app/chat`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'x-mi-auth-token': token },
    body: JSON.stringify({ email, message: prompt, history: extra.history ?? [], ...(sessionId0 ? { sessionId: sessionId0 } : {}), ...(extra.surface ? { surface: extra.surface } : {}) }),
  });
  if (!res.ok || !res.body) return { answer: '', evidence: [], notices: [], ms: Date.now() - started, error: `HTTP ${res.status}: ${(await res.text()).slice(0, 200)}`, sessionId: null, engine: 'standard' };
  const reader = res.body.getReader();
  const dec = new TextDecoder();
  let buf = '', answer = '', sessionId: string | null = null, error: string | null = null;
  let engine: Run['engine'] = 'standard';
  const actions: NonNullable<Run['actions']> = [];
  const notices: string[] = [];
  const traces: Array<{ tools?: Array<Record<string, unknown>> }> = [];
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    buf += dec.decode(value, { stream: true });
    const lines = buf.split('\n');
    buf = lines.pop() || '';
    for (const line of lines) {
      if (!line.startsWith('data:')) continue;
      try {
        const e = JSON.parse(line.slice(5).trim());
        if (e.type === 'token') answer += e.content;
        else if (e.type === 'notice' || e.type === 'truncated') notices.push(e.code || e.type);
        else if (e.type === 'trace') traces.push(e);
        else if (e.type === 'session') sessionId = e.sessionId;
        else if (e.type === 'mode' && e.mode === 'research') engine = 'research';
        else if (e.type === 'action' && typeof e.name === 'string') actions.push({ name: e.name, needs_confirm: e.needs_confirm === true });
        else if (e.type === 'error') error = e.message;
      } catch { /* keep-alive */ }
    }
  }
  return { answer, evidence: evidenceFromTraces(traces), notices, ms: Date.now() - started, error, sessionId, engine, actions };
}

function report(rows: Array<{ id: string; verdict: string; failures: string[]; partials: string[]; ms?: number }>) {
  const official = fixture.official_baseline?.per_scenario ?? {};
  for (const r of rows) {
    const base = official[r.id] ? `  (official baseline: ${official[r.id]})` : '';
    console.log(`${r.verdict.toUpperCase().padEnd(7)} ${r.id}${r.ms ? `  ${(r.ms / 1000).toFixed(1)}s` : ''}${base}`);
    for (const f of r.failures) console.log(`          fail: ${f}`);
    for (const p of r.partials) console.log(`          partial: ${p}`);
  }
  const n = (v: string) => rows.filter((r) => r.verdict === v).length;
  console.log(`\n${n('pass')} pass, ${n('partial')} partial, ${n('fail')} fail (partials are not passes)`);
  if (fixture.official_baseline) console.log(`official baseline: ${JSON.stringify(fixture.official_baseline.result)}`);
  return n('pass') === rows.length;
}

const compareIdx = process.argv.indexOf('--compare');
if (compareIdx > -1) {
  const [beforeArg, afterArg] = process.argv.slice(compareIdx + 1, compareIdx + 3);
  if (!beforeArg || !afterArg) { console.error('Usage: --compare <beforeDir|official> <afterDir> [--md <file>]'); process.exit(2); }
  const load = (d: string): GradeRow[] => d === 'official'
    ? Object.entries(fixture.official_baseline?.per_scenario ?? {}).map(([id, verdict]) => ({ id, verdict: verdict as GradeRow['verdict'] }))
    : (JSON.parse(readFileSync(join(d, 'summary.json'), 'utf8')) as { rows: GradeRow[] }).rows;
  const c = compareRuns(load(beforeArg), load(afterArg));
  console.log(c.table);
  console.log(`\n${c.summary}`);
  const md = arg('md');
  if (md) writeFileSync(md, `${c.table}\n\n${c.summary}\n`);
  process.exit(c.regressions.length ? 1 : 0);
}

const regrade = arg('regrade');
if (regrade) {
  const rows = [];
  for (const s of scenarios) {
    let saved: Run & { traces?: Array<{ tools?: Array<Record<string, unknown>> }> };
    try { saved = JSON.parse(readFileSync(join(regrade, `${s.id}.json`), 'utf8')); } catch { continue; }
    const evidence = saved.evidence ?? evidenceFromTraces(saved.traces ?? []);
    const g = saved.error ? { verdict: 'fail', failures: [`error: ${saved.error}`], partials: [] } : grade(s, saved.answer || '', evidence);
    rows.push({ id: s.id, ...g });
  }
  process.exit(report(rows) ? 0 : 1);
}

const host = arg('host', 'http://localhost:3000')!;
const email = arg('email');
const token = arg('token', process.env.MI_AUTH_TOKEN);
if (!email || !token) {
  console.error('Required: --email <account> and --token <MI auth token> (or MI_AUTH_TOKEN), or --regrade <dir>');
  process.exit(2);
}
// --set competition: Agent 4's 35 competition prompts (tests/fixtures/ask-mindy-competition.json), graded per PASS
// criterion by competition-grade.ts. Follow-ups (C31-C35) run in their parent's conversation with its turn as history.
// --profile-trade <trade> names the test account's profile trade, for the "no trade means across trades" check.
if (arg('set') === 'competition') {
  const fx = JSON.parse(readFileSync(join(process.cwd(), 'tests/fixtures/ask-mindy-competition.json'), 'utf8')) as { prompts: CompetitionPrompt[] };
  const chosen = fx.prompts.filter((p) => !only || only.has(p.id));
  const need = new Set(chosen.flatMap((p) => (p.follow_up_of ? [p.follow_up_of, p.id] : [p.id])));
  const dir = arg('out', join(tmpdir(), `ask-mindy-competition-${new Date().toISOString().replace(/[:.]/g, '-')}`))!;
  mkdirSync(dir, { recursive: true });
  const done = new Map<string, { answer: string; sid: string }>();
  const grades: CompetitionGrade[] = [];
  for (const p of fx.prompts.filter((x) => need.has(x.id))) {
    const parent = p.follow_up_of ? done.get(p.follow_up_of) : undefined;
    const parentPrompt = p.follow_up_of ? fx.prompts.find((x) => x.id === p.follow_up_of)?.prompt ?? '' : '';
    const sid = parent?.sid ?? randomUUID();
    const r: Run = await ask(host, email, token, p.prompt, sid, {
      surface: p.surface,
      history: parent ? [{ role: 'user', content: parentPrompt }, { role: 'assistant', content: parent.answer }] : [],
    }).catch((e): Run => ({ answer: '', evidence: [], notices: [], ms: 0, error: `request: ${e instanceof Error ? e.message : String(e)}`, sessionId: sid, engine: 'standard' }));
    done.set(p.id, { answer: r.answer, sid });
    if (!r.error && !r.evidence.length) console.warn(`  ${p.id}: no trace events — start the server with ASK_MINDY_TRACE_EVENTS=true (preview/local)`);
    const g: CompetitionGrade = r.error
      ? { id: p.id, pass: false, checks: [{ check: 'run', pass: false, detail: r.error }] }
      : gradeCompetition(p, { answer: r.answer, evidence: evidenceText(r.evidence), tools: r.evidence.map((e) => e.tool), actions: r.actions }, { profileTrade: arg('profile-trade') ?? null });
    if (chosen.some((c) => c.id === p.id)) grades.push(g);
    writeFileSync(join(dir, `${p.id}.json`), JSON.stringify({ prompt: p, ...r, grade: g }, null, 2));
  }
  const table = competitionTable(grades);
  writeFileSync(join(dir, 'summary.json'), JSON.stringify({ host, set: 'competition', at: new Date().toISOString(), grades }, null, 2));
  console.log(table);
  console.log(`\nAnswers and evidence: ${dir}`);
  const md = arg('md');
  if (md) writeFileSync(md, `${table}\n`);
  process.exit(grades.every((g) => g.pass) ? 0 : 1);
}

if (arg('set')) {
  if (arg('set') !== 'claude-mcp-baseline') { console.error(`Unknown --set ${arg('set')} (known: claude-mcp-baseline, competition)`); process.exit(2); }
  const set = loadBenchmarkPrompts();
  const prompts = promptsToRun(set.prompts, only);
  const dir = arg('out', join(tmpdir(), `claude-mcp-benchmark-${new Date().toISOString().replace(/[:.]/g, '-')}`))!;
  mkdirSync(dir, { recursive: true });
  const rows = [];
  for (const p of prompts) {
    const sid = randomUUID();
    let uploadError: string | null = null;
    for (const f of p.attachments ?? []) {
      const form = new FormData();
      form.append('file', new Blob([readFileSync(join(process.cwd(), BENCHMARK_DIR, f))], { type: 'text/plain' }), basename(f));
      try {
        const up = await fetch(`${host}/api/app/chat/documents?email=${encodeURIComponent(email)}&session_id=${sid}`, { method: 'POST', headers: { 'x-mi-auth-token': token }, body: form });
        if (!up.ok) { uploadError = `upload ${basename(f)}: HTTP ${up.status} ${(await up.text()).slice(0, 160)}`; break; }
      } catch (e) { uploadError = `upload ${basename(f)}: ${e instanceof Error ? e.message : String(e)}`; break; }
    }
    const r: Run = uploadError
      ? { answer: '', evidence: [], notices: [], ms: 0, error: uploadError, sessionId: sid, engine: 'standard' }
      : await ask(host, email, token, p.prompt, sid).catch((e): Run => ({ answer: '', evidence: [], notices: [], ms: 0, error: `request: ${e instanceof Error ? e.message : String(e)}`, sessionId: sid, engine: 'standard' }));
    if (!r.error && !r.evidence.length) console.warn(`  ${p.id}: no trace events — start the server with ASK_MINDY_TRACE_EVENTS=true (preview/local)`);
    let row = gradeRow(p, r);
    // --judge: the grader model (missed facts, invented entities); a model other than the answering model.
    if (process.argv.includes('--judge')) row = await judgeRow(row, p, r, { answeringModel: process.env.ASK_MINDY_RESEARCH_MODEL ?? null });
    if (row.mode_mismatch) console.warn(`  ${p.id}: answered by ${row.engine}, prompt expects ${p.mode} (use an account in that mode)`);
    rows.push({ ...row, ask_tools: r.evidence.map((e) => e.tool).filter(Boolean) });
    writeFileSync(join(dir, `${p.id}.json`), JSON.stringify({ prompt: p, ...r, row }, null, 2));
  }
  const table = gateTable(rows);
  writeFileSync(join(dir, 'summary.json'), JSON.stringify({ host, set: 'claude-mcp-baseline', version: set.version, at: new Date().toISOString(), rows }, null, 2));
  console.log(table);
  console.log(`\nAnswers and evidence: ${dir}`);
  const md = arg('md');
  if (md) writeFileSync(md, `${table}\n`);
  // --report <file>: the §5 report (tasks/ask-mindy-vs-claude-mcp-<date>.md when it gates a PR). --commit names the
  // preview's commit (default: this checkout's HEAD); --flags lists the flags in effect on the preview.
  const reportPath = arg('report');
  if (reportPath) {
    let commit = arg('commit') ?? '';
    if (!commit) { try { commit = execSync('git rev-parse --short HEAD').toString().trim(); } catch { commit = 'unknown'; } }
    writeFileSync(reportPath, writeReport(rows, {
      date: new Date().toISOString().slice(0, 10), commit, host, set_version: set.version,
      flags: (arg('flags') ?? '').split(',').map((s) => s.trim()).filter(Boolean),
      judge_model: process.argv.includes('--judge') ? (process.env.ASK_MINDY_BENCHMARK_JUDGE_MODEL ?? JUDGE_MODEL_DEFAULT) : null,
    }));
    console.log(`Report: ${reportPath}`);
  }
  process.exit(blocksRelease(rows) ? 1 : 0);
}

const outDir = arg('out', join(tmpdir(), `ask-mindy-baseline-${new Date().toISOString().replace(/[:.]/g, '-')}`))!;
mkdirSync(outDir, { recursive: true });
const rows = [];
for (const s of scenarios) {
  const r = await ask(host, email, token, s.prompt);
  if (!r.evidence.length && !r.error) console.warn(`  ${s.id}: no trace events — was the server started with ASK_MINDY_TRACE_EVENTS=true?`);
  if (r.evidence.some((e) => e.truncated)) console.warn(`  ${s.id}: evidence truncated — set ASK_MINDY_TRACE_RESULT_CHARS=200000 on the server for a full grade`);
  const g = r.error ? { verdict: 'fail', failures: [`error: ${r.error}`], partials: [] } : grade(s, r.answer, r.evidence);
  rows.push({ id: s.id, ms: r.ms, ...g });
  writeFileSync(join(outDir, `${s.id}.json`), JSON.stringify({ scenario: s, ...r, grade: g }, null, 2));
}
writeFileSync(join(outDir, 'summary.json'), JSON.stringify({ host, at: new Date().toISOString(), rows }, null, 2));
console.log(`Answers and evidence: ${outDir}`);
process.exit(report(rows) ? 0 : 1);
