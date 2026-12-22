// Builds the two T4 facts-arm datasets for the benchmarks dashboard from the as-of rerun (2026-12-15), where each
// contract's record is rebuilt from the USAspending transactions on file six months before it ended
// (scripts/incumbent-eval/build-asof.mts):
//   out/incumbent-asof-results.json            original T4, 109 cases (replaces the 2026-12-06 snapshot-facts dataset)
//   out/incumbent-postcutoff-asof-results.json post-cutoff, 58 verified cases, beside the as-of original-T4 score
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
// A missing or mixed run file must fail here, never turn into a "not rerun" row or a silently shorter table.
for (const [set, m] of [['t4', t4], ['post', post]]) {
  const missing = Object.keys(names).filter((id) => !m.has(id));
  if (missing.length) throw new Error(`${set}: no run file for ${missing.join(', ')}`);
  const prints = new Set([...m.values()].map((j) => j.summary.fingerprint ?? j.fingerprint));
  if (prints.size !== 1) throw new Error(`${set}: run files come from ${prints.size} different case sets or prompts`);
}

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
const labelsT4 = readJson(path.join(repo, 'scripts/incumbent-eval/labels.json'));
const labelsP = readJson(path.join(repo, 'scripts/incumbent-eval/labels-postcutoff-all.json')).meta;
const t4Scored = Object.values(labelsT4.labels).filter((l) => l.outcome === 'KEPT' || l.outcome === 'LOST');
const t4Kept = t4Scored.filter((l) => l.outcome === 'KEPT').length;
const ahead = (m) => m.followon_signed_before_asof;
const asofNote = (m, set) => `Each record is rebuilt from the USAspending transactions signed on or before six months before the contract ended (final end date − 182 days); value with options, competition, offers and set-aside come from the base award. The first runs (2026-12-06 to 2026-12-10) read the current award record instead, which showed later extensions: here the end date differed in ${m.end_date_differs_from_snapshot} of ${m.cases} cases. Follow-on signed before the prediction date: ${ahead(m).yes} yes, ${ahead(m).no} no, ${ahead(m).unknown} unknown${set === 'post' && ahead(m).yes ? ' (still scored as a prediction)' : ''}${set === 't4' ? ' (these labels carry no follow-on signing date)' : ''}. The snapshot scores stay in docs/benchmarks/GOVCON-BENCH-LEDGER.md for comparison.`;
const shared = [
  { label: 'Scores', value: 'AUC: how well a system ranks kept contracts above lost ones (0.5 = chance), with a seeded bootstrap 95% range. Brier skill: probability accuracy against always guessing the keep rate (0 = no better, below 0 = worse). Accuracy counts p_keep of 0.5 or more as a "kept" call.' },
  { label: 'Missing answers', value: 'A failed call is never dropped: it scores p_keep = 0.5, which counts as a "kept" call in accuracy. A system under 90% answered is not scored. Cost is shown only when every call reported one, else "—" (unknown).' },
  { label: 'Baseline', value: 'Record numbers only: leave-one-out logistic regression on offers, set-aside, competition type, value and length. No model, so its cost is $0.' },
  { label: 'Systems', value: 'The same 9 models plus the no-model baseline on both case sets. Claude Opus 5.5 was not rerun (no new Opus runs were wanted), so these tables have no Opus reference; systems from the first T4 run that were not rerun show no score rather than a snapshot score.' },
  { label: 'Run', value: `OpenRouter, temperature 0, no web search, 2026-12-15. Spend of record: API key usage ${start.toFixed(2)} → ${end.toFixed(2)} = $${(end - start).toFixed(2)} for both sets together (the two runs overlapped, so their separate totals do not add up). Per-row cost is token counts times listed prices. Archive: docs/benchmarks/runs/2026-12-15/incumbent-asof.` },
  { label: 'Web arm', value: 'The with-web-search tables were not rerun and still read the current record.' },
  { label: 'build-incumbent-asof.cjs', value: fs.readFileSync(__filename, 'utf8'), type: 'code', lang: 'javascript' },
];
const metaT4 = [
  { label: 'Test', value: 'Incumbent retention (T4), prompt incumbent-retention-v1: each model reads a contract record as it stood about six months before the contract ended (buyer, work, PSC/NAICS, dates, value with options, competition, offers, set-aside, incumbent) and gives the chance the incumbent or its corporate family wins the follow-on.' },
  { label: 'Cases', value: `${t4Scored.length} competed federal service contracts that ended 2023-07 to 2025-03 (${t4Kept} kept, ${t4Scored.length - t4Kept} lost).` },
  { label: 'Facts as of the prediction date', value: asofNote(meta, 't4') },
  { label: 'Answer key', value: 'scripts/incumbent-eval/labels.json: labelled by Claude from USAspending records, with the evidence per case. These labels had no separate verifier pass. Claude is also a system under test.' },
  { label: 'Memory check', value: 'The ID-only memory check (contract number, incumbent and end date only) is from the 2026-12-06 run and was not rerun; its prompt used the snapshot end date.' },
  ...shared,
];
const metaPost = [
  { label: 'Test', value: 'The same prompt and label rules as T4, on contracts whose follow-on award was signed on or after 2026-07-01 (USAspending date_signed), after the newest tested model\'s training cutoff.' },
  { label: 'Cases', value: `${labelsP.scored} scored (${labelsP.counts.KEPT} kept, ${labelsP.counts.LOST} lost) out of ${labelsP.parents} contracts read; ${labelsP.pre_cutoff_excluded} had a follow-on signed before the cutoff and ${labelsP.verifier_rejected} were rejected by the verifier. A pilot: under about 100 cases the 95% ranges are about 0.25 wide.` },
  { label: 'Facts as of the prediction date', value: asofNote(metaP, 'post') },
  { label: 'Answer key', value: 'scripts/incumbent-eval/labels-postcutoff-all.json: labelled by Claude agents from USAspending records, and every scored case confirmed by a separate Claude verifier agent (rejected cases are left out, never flipped). Claude is also a system under test.' },
  { label: 'Original test column', value: 'The original test score is the same system on the 109-case T4 set, also from the as-of rerun.' },
  ...shared,
];
fs.writeFileSync(path.join(outDir, 'incumbent-asof-results.json'), JSON.stringify({ rows: t4Rows, meta: metaT4 }, null, 1) + '\n');
fs.writeFileSync(path.join(outDir, 'incumbent-postcutoff-asof-results.json'), JSON.stringify({ rows: postRows, meta: metaPost }, null, 1) + '\n');
console.log(`t4 ${t4Rows.length} rows, post ${postRows.length} rows; spend $${(end - start).toFixed(2)}`);
for (const r of t4Rows) console.log('t4  ', r.model, r.status, r.auc, r.cost_usd, r.id_only_auc ?? r.id_only_status);
for (const r of postRows) console.log('post', r.model, r.auc, r.original_auc, r.cost_usd);
