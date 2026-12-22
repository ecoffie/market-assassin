// Builds the two T4 facts-arm datasets for the benchmarks dashboard from the as-of rerun (2026-12-15), where each
// contract's record is rebuilt from the USAspending transactions on file six months before it ended
// (scripts/incumbent-eval/build-asof.mts):
//   out/incumbent-results.json               original T4, 109 cases (replaces the 2026-12-06 snapshot-facts dataset)
//   out/incumbent-postcutoff-results.json    post-cutoff, 58 verified cases, beside the as-of original-T4 score
// Inputs: docs/benchmarks/runs/2026-12-15/incumbent-asof/{t4,post}/runs/facts/*.json and spend-facts.json, plus the
// 2026-12-06 dataset for the systems that were not rerun and for the separate memory (ID-only) check.
// Rules: a failed call counts as 0.5 (scored in the run); a system under 90% answered is not scored; cost is shown
// only when every call reported one (else null = unknown, never 0); the no-model baseline costs nothing ($0, known).
// Systems not rerun on as-of facts get no score here (status says so); their snapshot scores stay in the ledger.
//   node scripts/benchmarks-dashboard/build-incumbent-asof.cjs
const fs = require('fs');
const path = require('path');
const repo = path.join(__dirname, '..', '..');
const run = path.join(repo, 'docs/benchmarks/runs/2026-12-15/incumbent-asof');
const orig = path.join(repo, 'docs/benchmarks/runs/2026-12-06');
const outDir = path.join(__dirname, 'out');
fs.mkdirSync(outDir, { recursive: true });
const readJson = (p) => JSON.parse(fs.readFileSync(p, 'utf8'));
const r3 = (v) => (v == null ? null : Math.round(v * 1000) / 1000);
const BASE = 'record numbers only (no model)';
const names = {
  'google/gemini-4-neon': 'Gemini 4 Neon',
  'openai/gpt-6-luna (xhigh)': 'GPT-6 Luna (Xhigh)',
  'openai/gpt-6.1-terra (low)': 'GPT-6.1 Terra (Low)',
  'xiaomi/mimo-v2.6-flash': 'MiMo-V2.6-Flash',
  'anthropic/claude-haiku-5.5 (medium)': 'Claude Haiku 5.5 (Medium)',
  'open/glm-5.3': 'GLM 5.3 (open)',
  'anthropic/claude-sonnet-5.5 (medium)': 'Claude Sonnet 5.5 (Medium)',
  'open/deepseek-v4-pro': 'DeepSeek V4 Pro (open)',
  [BASE]: 'Record numbers only (no model)',
  'baseline/openai-gpt-4o-mini': 'GPT-4o mini',
};
const allCost = (rows) => (rows.every((r) => r.ok && r.cost_usd != null) ? rows.reduce((s, r) => s + r.cost_usd, 0) : null);

function load(set) {
  const dir = path.join(run, set, 'runs', 'facts');
  return new Map(fs.readdirSync(dir).filter((f) => f.endsWith('.json')).map((f) => readJson(path.join(dir, f)))
    .filter((j) => j.summary).map((j) => [j.summary.system, j]));
}
function row(j) {
  const s = j.summary, isBase = s.system === BASE, scored = s.answered / s.cases >= 0.9;
  return {
    model: names[s.system] ?? s.system, model_id: s.system,
    status: scored ? 'scored' : `not scored (${s.answered}/${s.cases} answered)`,
    auc: scored ? r3(s.auc) : null, auc_lo: scored ? r3(s.auc_lo) : null, auc_hi: scored ? r3(s.auc_hi) : null,
    brier_skill: scored ? r3(s.brier_skill) : null, accuracy: scored ? r3(s.accuracy) : null,
    answered: s.answered, cases: s.cases, keep_rate: r3(s.keep_rate),
    cost_usd: isBase ? 0 : (c => (c == null ? null : Math.round(c * 1000) / 1000))(allCost(j.rows)),
    p50_s: isBase ? null : s.p50_s ?? null,
  };
}
const byAuc = (a, b) => (b.auc ?? -1) - (a.auc ?? -1);
const t4 = load('t4'), post = load('post');

// Original T4: as-of rows, then systems not rerun (no score), memory check carried over from 2026-12-06.
const snap = readJson(path.join(orig, 'incumbent-results.json')).rows;
const memory = new Map(snap.map((r) => [r.model_id, r]));
const t4Rows = [...t4.values()].map(row).map((r) => {
  const m = memory.get(r.model_id);
  return { ...r, id_only_status: m ? m.id_only_status : 'not run', id_only_auc: m ? m.id_only_auc : null, id_only_lo: m ? m.id_only_lo : null, id_only_hi: m ? m.id_only_hi : null };
}).sort(byAuc);
for (const m of snap) if (!t4.has(m.model_id)) t4Rows.push({
  model: m.model, model_id: m.model_id, status: 'not rerun on as-of facts', auc: null, auc_lo: null, auc_hi: null, brier_skill: null,
  accuracy: null, answered: null, cases: 109, cost_usd: null, p50_s: null,
  id_only_status: m.id_only_status, id_only_auc: m.id_only_auc, id_only_lo: m.id_only_lo, id_only_hi: m.id_only_hi,
});

const t4Auc = new Map(t4Rows.map((r) => [r.model_id, r.auc]));
const postRows = [...post.values()].map(row).map((r) => ({ ...r, original_auc: t4Auc.get(r.model_id) ?? null, original_cases: 109 })).sort(byAuc);

const spend = (set) => readJson(path.join(run, set, 'spend-facts.json'));
const [sT4, sPost] = [spend('t4'), spend('post')];
const start = Math.min(sT4.start_usage, sPost.start_usage), end = Math.max(sT4.end_usage, sPost.end_usage);
const meta = readJson(path.join(run, 't4', 'asof-meta.json')).summary, metaP = readJson(path.join(run, 'post', 'asof-meta.json')).summary;
const common = [
  { label: 'Facts as of the prediction date', value: `Each record is rebuilt from the USAspending transactions signed on or before six months before the contract ended (final end date − 182 days); value with options, competition, offers and set-aside come from the base award. The first runs (2026-12-06 to 2026-12-10) read the current award record instead, which showed later extensions: the end date differed in ${meta.end_date_differs_from_snapshot} of ${meta.cases} original cases and ${metaP.end_date_differs_from_snapshot} of ${metaP.cases} post-cutoff cases. Those snapshot scores stay in docs/benchmarks/GOVCON-BENCH-LEDGER.md for comparison.` },
  { label: 'Systems', value: 'The same 9 models plus the no-model baseline on both case sets. Systems from the first T4 run that were not rerun (including Claude Opus 5.5, the frontier reference that run had) show no score here rather than a snapshot score. GPT-6 Luna and GPT-6.1 Terra are the frontier references in the rerun.' },
  { label: 'Answer key', value: 'Original T4: hand labels (scripts/incumbent-eval/labels.json). Post-cutoff: scripts/incumbent-eval/labels-postcutoff-all.json, every scored case confirmed by a separate Claude verifier agent. Claude also labelled the post-cutoff cases and is a system under test. Grading is deterministic (AUC, Brier) against the labels; no model grades another.' },
  { label: 'Memory check', value: 'The ID-only memory check (contract number, incumbent and end date only) is from the 2026-12-06 run and was not rerun; its prompt used the snapshot end date.' },
  { label: 'Run', value: `OpenRouter, temperature 0, no web search, 2026-12-15. Spend of record: API key usage ${start.toFixed(2)} → ${end.toFixed(2)} = $${(end - start).toFixed(2)} for both sets. Per-row cost is token counts times listed prices and is shown only when every call reported one. Archive: docs/benchmarks/runs/2026-12-15/incumbent-asof.` },
  { label: 'Web arm', value: 'The with-web-search tables were not rerun and still used the snapshot facts.' },
  { label: 'build-incumbent-asof.cjs', value: fs.readFileSync(__filename, 'utf8'), type: 'code', lang: 'javascript' },
];
fs.writeFileSync(path.join(outDir, 'incumbent-results.json'), JSON.stringify({ rows: t4Rows, meta: common }, null, 1) + '\n');
fs.writeFileSync(path.join(outDir, 'incumbent-postcutoff-results.json'), JSON.stringify({ rows: postRows, meta: common }, null, 1) + '\n');
console.log(`t4 ${t4Rows.length} rows, post ${postRows.length} rows; spend $${(end - start).toFixed(2)}`);
for (const r of t4Rows) console.log('t4  ', r.model, r.status, r.auc, r.cost_usd, r.id_only_auc ?? r.id_only_status);
for (const r of postRows) console.log('post', r.model, r.auc, r.original_auc, r.cost_usd);
