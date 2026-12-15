/**
 * Record-error test, step 2: give each system a contract record and ask what is wrong with it.
 *
 *   NODE_USE_ENV_PROXY=1 OPENROUTER_API_KEY=proxy-injected npx tsx scripts/record-errors-eval/run-eval.mts [--only <id>] [--concurrency 3]
 *
 * Systems are the recompete test's (scripts/recompete-eval/systems.json): raw models with and without web search,
 * and 'mindy', the same Haiku model given Mindy's get_award_detail output for the award. Key: labels.json (hand-made).
 * Writes out/runs/<system>.json and out/compare.md. Flags on clean records are listed in out/adjudicate.md for review.
 */
import { createHash } from 'node:crypto';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { openAiCompatibleCaller, type ModelSpec } from '../../src/lib/evals/extraction/model-client';
import { grade, parseAnswer, PROMPT_VERSION, promptFor, summarize, type LabelledCase, type Summary } from '../../src/lib/evals/record-errors/score';
import { arg, OUT_DIR, ROOT, writeJson } from './common.mjs';

// --labels heldout-labels.json scores the held-out FY2026 sample and writes to out/heldout/ instead of out/.
const labelsFile = arg('labels') ?? 'labels.json';
const labels = JSON.parse(readFileSync(join(ROOT, labelsFile), 'utf8')) as { cases: LabelledCase[] };
const RUN_DIR = labelsFile === 'labels.json' ? OUT_DIR : join(OUT_DIR, labelsFile.replace(/-labels\.json$|\.json$/, ''));
const cases = labels.cases;
const concurrency = Number(arg('concurrency') ?? 3);
const systems = (JSON.parse(readFileSync(join(ROOT, '..', 'recompete-eval', 'systems.json'), 'utf8')) as { systems: Array<{ id: string; kind: 'raw' | 'mindy'; model: ModelSpec }> }).systems
  .filter((s) => !arg('only') || s.id === arg('only'));
const RETRYABLE = /HTTP (?:429|5\d\d)\b|fetch failed|terminated|ECONNRESET|socket hang up|aborted/i;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const slug = (id: string) => id.replace(/[^a-zA-Z0-9._-]+/g, '_');
const fingerprint = createHash('sha256').update(`${JSON.stringify(cases.map((c) => [c.id, c.errors]))}|${PROMPT_VERSION}`).digest('hex').slice(0, 16);

async function pool<T, R>(items: T[], n: number, fn: (t: T) => Promise<R>): Promise<R[]> {
  const out: R[] = new Array(items.length);
  let next = 0;
  await Promise.all(Array.from({ length: Math.min(n, items.length) }, async () => { while (next < items.length) { const i = next++; out[i] = await fn(items[i]); } }));
  return out;
}

// MINDY_DETAIL_FILE: a JSON {piid: get_award_detail text} written from an unshipped checkout, so a fix can be
// measured before it is deployed. The run is labelled "[local]" so it never overwrites the hosted Mindy run.
const localDetail: Record<string, string> | null = process.env.MINDY_DETAIL_FILE ? JSON.parse(readFileSync(process.env.MINDY_DETAIL_FILE, 'utf8')) : null;
if (localDetail) for (const s of systems) if (s.kind === 'mindy') s.id += ' [local]';

async function mindyTool(name: string, args: Record<string, unknown>): Promise<string> {
  if (localDetail && name === 'get_award_detail') {
    // Keyed by full award id or by PIID (older files are PIID-keyed).
    const t = localDetail[String(args.id ?? '')] ?? localDetail[String(args.piid ?? '')];
    if (!t) throw new Error(`no local detail for ${String(args.id ?? args.piid)}`);
    return t;
  }
  for (let i = 0; ; i++) {
    const res = await fetch('https://mcp.getmindy.ai/mcp', {
      method: 'POST',
      headers: { authorization: `Bearer ${process.env.MINDY_API_KEY ?? 'proxy-injected'}`, 'content-type': 'application/json', accept: 'application/json, text/event-stream' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } }),
    });
    const body = await res.text();
    if (res.ok) {
      const line = body.split('\n').find((l) => l.startsWith('data: '));
      const msg = JSON.parse(line ? line.slice(6) : body);
      if (msg.error) throw new Error(`${name}: ${JSON.stringify(msg.error).slice(0, 200)}`);
      return (msg.result?.content ?? []).map((c: { text?: string }) => c.text ?? '').join('\n');
    }
    if (i >= 4 || !(res.status === 429 || res.status >= 500)) throw new Error(`${name}: HTTP ${res.status} ${body.slice(0, 200)}`);
    await sleep(2000 * 2 ** i);
  }
}

// Look an award up by its full USAspending id when the record has one: a task-order PIID can name many awards (#3465),
// and the PIID-only lookup returns the first match, which may be another award.
const awardRef = (r: { id?: string; piid?: string }) => (/^CONT_(AWD|IDV)_/i.test(r.id ?? '') ? { id: r.id } : { piid: r.piid });

const summaries: Array<Summary & { fingerprint: string }> = [];
const adjudicate: string[] = [];
for (const s of systems) {
  process.stdout.write(`\n=== ${s.id} (${cases.length} cases) `);
  const rows = await pool(cases, concurrency, async (c) => {
    let { system, user } = promptFor(c);
    try {
      if (s.kind === 'mindy') user += `\n\nMindy's own record for this award (get_award_detail):\n${(await mindyTool('get_award_detail', awardRef(c.record))).slice(0, 12000)}`;
      let caller = openAiCompatibleCaller({ timeout_ms: 240_000, ...s.model });
      let r;
      for (let attempt = 0; ; attempt++) {
        try { r = await caller.call({ system, user, maxTokens: 8000, temperature: 0 }); break; } catch (err) {
          if (attempt >= 5 || !RETRYABLE.test((err as Error).message)) throw err;
          await sleep(Math.min(60_000, 2_000 * 2 ** attempt) * (0.5 + Math.random()));
          caller = openAiCompatibleCaller({ timeout_ms: 240_000, ...s.model });
        }
      }
      const st = caller.stats[0];
      const answer = parseAnswer(r.text);
      const graded = grade(c, answer);
      process.stdout.write(answer ? '.' : 'x');
      return { id: c.id, answer, graded, ms: st.ms, cost_usd: st.cost_usd, ok: true };
    } catch (err) {
      process.stdout.write('!');
      return { id: c.id, answer: null, graded: grade(c, null), ms: 0, cost_usd: null, ok: false, error: (err as Error).message.slice(0, 300) };
    }
  });
  const summary = { ...summarize(s.id, cases, rows), fingerprint };
  summaries.push(summary);
  for (const r of rows) if (r.graded.outcome === 'false_alarm') {
    const c = cases.find((x) => x.id === r.id)!;
    adjudicate.push(`- **${s.id}** · ${c.record.piid} · "${c.record.description.slice(0, 80)}" → ${r.answer!.errors.map((e) => `${e.field}/${e.wrong_field}: ${e.evidence ?? ''} (should be: ${e.correct ?? '?'})`).join(' | ')}`);
  }
  writeJson(join(RUN_DIR, 'runs', `${slug(s.id)}.json`), { system: s, prompt_version: PROMPT_VERSION, fingerprint, summary, rows, ran_at: new Date().toISOString() });
  console.log(`\n  caught ${summary.caught}/${summary.positives} (right part ${summary.right_part})  false alarms ${summary.false_alarms}/${summary.negatives}  failed ${rows.filter((r) => !r.ok).length}`);
}

const comparePath = join(RUN_DIR, 'compare.json');
const earlier: Array<Summary & { fingerprint: string }> = existsSync(comparePath) ? JSON.parse(readFileSync(comparePath, 'utf8')).runs : [];
const runs = [...earlier.filter((e) => e.fingerprint === fingerprint && !summaries.some((x) => x.system === e.system)), ...summaries];
writeJson(comparePath, { runs, fingerprint, updated_at: new Date().toISOString() });
const pct = (x: number | null) => (x == null ? 'n/a' : `${(x * 100).toFixed(0)}%`);
const md = [
  `# Record-error test — ${cases.filter((c) => c.errors.length).length} records with a hand-confirmed error, ${cases.filter((c) => !c.errors.length).length} clean`, '',
  '| System | Errors caught | Named the wrong code | False alarms on clean records | No answer | Cost | p50 time |', '|---|---|---|---|---|---|---|',
  ...runs.map((r) => `| ${r.system} | ${r.caught}/${r.positives} (${pct(r.recall)}) | ${r.right_part} | ${r.false_alarms}/${r.negatives} (${pct(r.false_alarm_rate)}) | ${r.no_answer} | ${r.cost_usd_total == null ? 'unknown' : '$' + r.cost_usd_total.toFixed(2)} | ${(r.ms_p50 / 1000).toFixed(1)}s |`),
].join('\n');
writeFileSync(join(RUN_DIR, 'compare.md'), md + '\n');
const adjPath = join(RUN_DIR, 'adjudicate.md');
writeFileSync(adjPath, (existsSync(adjPath) ? readFileSync(adjPath, 'utf8') : '# Flags on records labelled clean (review each)\n\n') + adjudicate.join('\n') + '\n');
console.log('\n' + md);
