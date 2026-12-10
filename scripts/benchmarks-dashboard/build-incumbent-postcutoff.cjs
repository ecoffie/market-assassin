// Builds the two post-cutoff T4 datasets for the benchmarks dashboard:
//   out/incumbent-postcutoff-results.json       facts arm (ranking score per model) beside the original T4 score
//   out/incumbent-postcutoff-find-results.json  web arm (kept/lost right, on losses, winner, award number) beside the original
// Inputs: the archived run (default docs/benchmarks/runs/2026-12-10/incumbent-postcutoff-v3; override with T4_RUN_DIR) and the original T4
// dashboard data (docs/benchmarks/runs/2026-12-06/incumbent-results.json, incumbent-find-results.json).
// A failed call counts as wrong. Cost is shown only when every call reported one (else null = unknown, never 0).
//   node scripts/benchmarks-dashboard/build-incumbent-postcutoff.cjs
const fs = require('fs');
const path = require('path');
const repo = path.join(__dirname, '..', '..');
const run = path.join(repo, process.env.T4_RUN_DIR || 'docs/benchmarks/runs/2026-12-10/incumbent-postcutoff-v3');
const orig = path.join(repo, 'docs/benchmarks/runs/2026-12-06');
const outDir = path.join(__dirname, 'out');
fs.mkdirSync(outDir, { recursive: true });
const readJson = (p) => JSON.parse(fs.readFileSync(p, 'utf8'));
const r3 = (v) => (v == null ? null : Math.round(v * 1000) / 1000);
const names = {
  'google/gemini-4-neon': 'Gemini 4 Neon',
  'openai/gpt-6-luna (xhigh)': 'GPT-6 Luna (Xhigh)',
  'openai/gpt-6.1-terra (low)': 'GPT-6.1 Terra (Low)',
  'xiaomi/mimo-v2.6-flash': 'MiMo-V2.6-Flash',
  'anthropic/claude-haiku-5.5 (medium)': 'Claude Haiku 5.5 (Medium)',
  'open/glm-5.3': 'GLM 5.3 (open)',
  'anthropic/claude-sonnet-5.5 (medium)': 'Claude Sonnet 5.5 (Medium)',
  'open/deepseek-v4-pro': 'DeepSeek V4 Pro (open)',
  'record numbers only (no model)': 'Record numbers only (no model)',
  'baseline/openai-gpt-4o-mini': 'GPT-4o mini',
};
const allCost = (rows) => (rows.every((r) => r.ok && r.cost_usd != null) ? rows.reduce((s, r) => s + r.cost_usd, 0) : null);

// Facts arm.
const origFacts = new Map(readJson(path.join(orig, 'incumbent-results.json')).rows.map((r) => [r.model_id, r]));
const factsDir = path.join(run, 'runs', 'facts');
const facts = fs.readdirSync(factsDir).filter((f) => f.endsWith('.json')).map((f) => readJson(path.join(factsDir, f)))
  .filter((j) => j.summary && names[j.summary.system])
  .map((j) => {
    const s = j.summary, o = origFacts.get(s.system);
    const isBase = s.system === 'record numbers only (no model)';
    return {
      model: names[s.system], model_id: s.system,
      auc: r3(s.auc), auc_lo: r3(s.auc_lo), auc_hi: r3(s.auc_hi), brier_skill: r3(s.brier_skill), accuracy: r3(s.accuracy),
      answered: s.answered, cases: s.cases, keep_rate: r3(s.keep_rate),
      cost_usd: isBase ? null : (c => (c == null ? null : Math.round(c * 1000) / 1000))(allCost(j.rows)),
      original_auc: o && o.auc != null ? r3(o.auc) : null, original_cases: 109,
    };
  })
  .sort((a, b) => (b.auc ?? -1) - (a.auc ?? -1));

// Web arm.
const origFind = new Map(readJson(path.join(orig, 'incumbent-find-results.json')).rows.map((r) => [r.model, r]));
const webNames = { 'gemini-4-neon + web': 'Gemini 4 Neon + web', 'sonnet-5.5 + web': 'Claude Sonnet 5.5 + web', 'haiku-5.5 + web': 'Claude Haiku 5.5 + web' };
const findDir = path.join(run, 'find');
const find = fs.readdirSync(findDir).filter((f) => f.endsWith('.json') && f !== 'compare.json').map((f) => readJson(path.join(findDir, f)))
  .filter((j) => j.summary && webNames[j.summary.system])
  .map((j) => {
    const s = j.summary, name = webNames[s.system], o = origFind.get(name);
    return {
      model: name, keep_call: r3(s.keep_call), keep_call_lost: r3(s.keep_call_lost), winner: r3(s.winner), piid: r3(s.piid),
      found_rate: r3(s.found_rate), answered: s.answered, cases: s.cases,
      cost_usd: (c => (c == null ? null : Math.round(c * 100) / 100))(allCost(j.rows)),
      original_keep_call: o ? r3(o.keep_call) : null, original_keep_call_lost: o ? r3(o.keep_call_lost) : null, original_winner: o ? r3(o.winner) : null,
    };
  })
  .sort((a, b) => b.keep_call - a.keep_call);

const labels = readJson(path.join(run, 'labels-postcutoff-all.json')).meta;
const common = [
  { label: 'Test', value: 'Incumbent retention (T4) after the newest tested model\'s training cutoff: the same prompt and label rules as T4, but only contracts whose follow-on award was signed on or after 2026-07-01 (USAspending date_signed), so no model can have seen the answer.' },
  { label: 'Cases', value: `${labels.scored} scored (${labels.counts.KEPT} kept, ${labels.counts.LOST} lost) out of ${labels.parents} contracts read; ${labels.pre_cutoff_excluded} had a follow-on signed before the cutoff and ${labels.verifier_rejected} were rejected by an independent second-pass check. Still a pilot: under about 100 cases the 95% ranges are about 0.25 wide.` },
  { label: 'Answer key', value: 'scripts/incumbent-eval/labels-postcutoff-all.json (evidence per case). Every scored case was confirmed by a separate Claude verifier agent that tries to refute it from the records (32 of 90 proposed labels rejected and left out). Claude also labelled the cases and is a system under test.' },
  { label: 'Run', value: 'Model answers from 2026-12-09 (OpenRouter, temperature 0; $19.77 by the API key, mostly web-search fees), rescored on the verified cases 2026-12-10 with no new calls. Archive: docs/benchmarks/runs/2026-12-10/incumbent-postcutoff-v3.' },
  { label: 'build-incumbent-postcutoff.cjs', value: fs.readFileSync(__filename, 'utf8'), type: 'code', lang: 'javascript' },
];
fs.writeFileSync(path.join(outDir, 'incumbent-postcutoff-results.json'), JSON.stringify({ rows: facts, meta: common }, null, 1) + '\n');
fs.writeFileSync(path.join(outDir, 'incumbent-postcutoff-find-results.json'), JSON.stringify({ rows: find, meta: common }, null, 1) + '\n');
console.log(`facts ${facts.length} rows, web ${find.length} rows`);
for (const r of facts) console.log(r.model, r.auc, r.original_auc, r.cost_usd);
for (const r of find) console.log(r.model, r.keep_call, r.keep_call_lost, r.winner, r.original_keep_call);
