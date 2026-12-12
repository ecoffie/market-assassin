// Builds gao-results.json for the benchmarks dashboard from the GAO protest test's compare files.
// A model whose run is mostly failed calls (answered < 90%) is shown as not scored, never as a score.
const fs = require('fs');
const out = require('path').join(__dirname, '..', 'gao-protest-eval/out');
const F = JSON.parse(fs.readFileSync(out + '/compare-facts.json', 'utf8')).runs;
const N = JSON.parse(fs.readFileSync(out + '/compare-name_only.json', 'utf8')).runs;
const names = {
  'anthropic/claude-haiku-5.5 (medium)': 'Claude Haiku 5.5 (Medium)',
  'meta/muse-glimmer-30b (high)': 'Muse Glimmer 30B (High)',
  'xiaomi/mimo-v2.6-flash': 'MiMo-V2.6-Flash',
  'baseline/groq-llama-3.3-70b': 'Llama 3.3 70B (Groq)',
  'baseline/openai-gpt-4o-mini': 'GPT-4o mini',
  'baseline/groq-llama-3.1-8b': 'Llama 3.1 8B (Groq)',
  'openai/gpt-6.1-terra (low)': 'GPT-6.1 Terra (Low)',
  'openai/gpt-6-luna (xhigh)': 'GPT-6 Luna (Xhigh)',
};
const r3 = (v) => v == null ? null : Math.round(v * 1000) / 1000;
const ok = (s) => s && s.answered / s.cases >= 0.9;
const rows = Object.keys(names).map((id) => {
  const f = F.find((x) => x.model === id), n = N.find((x) => x.model === id);
  const fo = ok(f), no = ok(n);
  return {
    model: names[id], model_id: id,
    status: fo ? (no ? 'scored' : 'scored; memory check not run (out of OpenRouter credit)') : 'not scored yet (rate-limited, re-running)',
    auc: fo ? r3(f.auc) : null, auc_lo: fo ? r3(f.auc_ci95[0]) : null, auc_hi: fo ? r3(f.auc_ci95[1]) : null,
    accuracy: fo ? r3(f.accuracy) : null, acc_lo: fo ? r3(f.accuracy_ci95[0]) : null, acc_hi: fo ? r3(f.accuracy_ci95[1]) : null,
    brier_skill: fo ? r3(f.brier_skill) : null, macro_f1: fo ? r3(f.macro_f1) : null,
    answered: fo ? f.answered : null, cases: f ? f.cases : null,
    cost_usd: fo && f.cost_usd_total != null ? Math.round(f.cost_usd_total * 1000) / 1000 : null,
    p50_s: fo ? Math.round(f.ms_p50 / 100) / 10 : null,
    memory_auc: no ? r3(n.auc) : null, memory_lo: no ? r3(n.auc_ci95[0]) : null, memory_hi: no ? r3(n.auc_ci95[1]) : null,
  };
}).sort((a, b) => (b.auc ?? -1) - (a.auc ?? -1));
const meta = [
  { label: 'Test', value: 'GAO protest outcome test, prompt gao-protest-v1: each model reads a protest’s facts and the protester’s arguments, with GAO’s reasoning and ruling removed, and predicts sustained, denied or dismissed with a sustain probability.' },
  { label: 'Cases', value: '300 published GAO bid protest decisions, 100 sustained, 100 denied, 100 dismissed, seeded sample.' },
  { label: 'Answer key', value: 'GAO’s own ruling line, kept only when the closing ruling agrees.' },
  { label: 'Data', value: 'KMisener90/GAO-Bid-Protest-Dataset (CC BY 4.0), commit fc0791030c6b; decisions are GAO’s.' },
  { label: 'Memory check', value: 'The same cases with only case name, file number and date. Near 0.5 means the model does not remember the case.' },
  { label: 'Run', value: 'Through OpenRouter, temperature 0, ' + new Date().toISOString().slice(0, 10) + '. Cost from token counts times listed prices, not a bill.' },
  { label: 'Code', value: 'scripts/gao-protest-eval and src/lib/evals/gao-protest in the market-assassin repository.' },
  { label: 'build-gao.cjs', value: fs.readFileSync(__filename, 'utf8'), type: 'code', lang: 'javascript' },
];
fs.mkdirSync(__dirname + '/out', { recursive: true });
fs.writeFileSync(__dirname + '/out/gao-results.json', JSON.stringify({ rows, meta }, null, 1));
console.log(rows.map((r) => `${r.model} ${r.auc} ${r.memory_auc} ${r.status}`).join('\n'));
