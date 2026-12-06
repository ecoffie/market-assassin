// Builds incumbent-results.json for the benchmarks dashboard from the T4 incumbent retention runs.
// Reads every per-system run file (out/runs/<variant>/*.json), not compare-*.json, because two runs write those
// concurrently. A system with fewer than 90% answered calls is shown as not scored, never as a score.
const fs = require('fs');
const path = require('path');
const out = path.join(__dirname, '..', 'incumbent-eval/out/runs');
const names = {
  'anthropic/claude-opus-5.5 (medium)': 'Claude Opus 5.5 (Medium)',
  'anthropic/claude-sonnet-5.5 (medium)': 'Claude Sonnet 5.5 (Medium)',
  'google/gemini-4-neon': 'Gemini 4 Neon',
  'anthropic/claude-haiku-5.5 (medium)': 'Claude Haiku 5.5 (Medium)',
  'openai/gpt-6.1-terra (low)': 'GPT-6.1 Terra (Low)',
  'openai/gpt-6-luna (xhigh)': 'GPT-6 Luna (Xhigh)',
  'meta/muse-glimmer-30b (high)': 'Muse Glimmer 30B (High)',
  'xiaomi/mimo-v2.6-flash': 'MiMo-V2.6-Flash',
  'baseline/groq-llama-3.3-70b': 'Llama 3.3 70B (Groq)',
  'baseline/openai-gpt-4o-mini': 'GPT-4o mini',
  'baseline/groq-llama-3.1-8b': 'Llama 3.1 8B (Groq)',
  'record numbers only (no model)': 'Record numbers only (no model)',
};
const load = (variant) => {
  const dir = path.join(out, variant);
  const m = new Map();
  if (!fs.existsSync(dir)) return m;
  for (const f of fs.readdirSync(dir)) if (f.endsWith('.json')) {
    const s = JSON.parse(fs.readFileSync(path.join(dir, f), 'utf8')).summary;
    if (s) m.set(s.system, s);
  }
  return m;
};
const F = load('facts'), I = load('id_only');
const r3 = (v) => (v == null ? null : Math.round(v * 1000) / 1000);
const ok = (s) => s && s.answered / s.cases >= 0.9;
const rows = Object.keys(names).filter((id) => F.has(id)).map((id) => {
  const f = F.get(id), n = I.get(id);
  const fo = ok(f), no = ok(n);
  return {
    model: names[id], model_id: id,
    status: fo ? 'scored' : `not scored (${f.answered}/${f.cases} answered)`,
    auc: fo ? r3(f.auc) : null, auc_lo: fo ? r3(f.auc_lo) : null, auc_hi: fo ? r3(f.auc_hi) : null,
    brier_skill: fo ? r3(f.brier_skill) : null, accuracy: fo ? r3(f.accuracy) : null,
    answered: f.answered, cases: f.cases,
    cost_usd: fo && f.cost_usd != null ? Math.round(f.cost_usd * 1000) / 1000 : null,
    p50_s: fo && f.p50_s != null ? Math.round(f.p50_s * 10) / 10 : null,
    id_only_status: id === 'record numbers only (no model)' ? 'not applicable (no model)' : !n ? 'not run' : no ? 'scored' : `not scored (${n.answered}/${n.cases} answered)`,
    id_only_auc: no ? r3(n.auc) : null, id_only_lo: no ? r3(n.auc_lo) : null, id_only_hi: no ? r3(n.auc_hi) : null,
  };
}).sort((a, b) => (b.auc ?? -1) - (a.auc ?? -1));
const any = [...F.values()][0];
const meta = [
  { label: 'Test', value: 'Incumbent retention (T4), prompt incumbent-retention-v1: each model reads a contract record as it stood about six months before the contract ended (buyer, work, PSC/NAICS, dates, value with options, competition, offers, set-aside, incumbent) and gives the chance the incumbent or its corporate family wins the follow-on.' },
  { label: 'Cases', value: `${any ? any.cases : '?'} competed federal service contracts that ended 2023-07 to 2025-03, with a hand-confirmed follow-on (keep rate ${any ? Math.round(any.keep_rate * 100) : '?'}%). 212 contracts read by hand; bridges-only, one-time work, ended programs and no-follow-on-found cases are excluded, never scored as losses.` },
  { label: 'Answer key', value: 'Hand labels from USAspending: KEPT if the follow-on went to the incumbent, its parent company or a joint venture/affiliate it belongs to; LOST if another vendor. scripts/incumbent-eval/labels.json holds the evidence per case.' },
  { label: 'Scores', value: 'AUC: how well the model ranks kept contracts above lost ones (0.5 = chance). Brier skill: probability accuracy against always guessing the keep rate (0 = no better, below 0 = worse). Range = seeded bootstrap 95%.' },
  { label: 'ID-only check', value: 'The same cases with only the contract number, incumbent and end date. A high score here would mean the model remembers the outcome rather than reasoning from the record.' },
  { label: 'Missing answers', value: 'A call that failed (mostly OpenRouter HTTP 402 when the key ran low on credit) counts as 0.5, never dropped. Cost is shown only when every call reported one.' },
  { label: 'Baseline', value: 'Record numbers only: leave-one-out logistic regression on offers, set-aside, competition type, value and length. No model.' },
  { label: 'Run', value: 'Through OpenRouter, temperature 0, no web search, ' + new Date().toISOString().slice(0, 10) + '. Cost from token counts times listed prices, not a bill.' },
  { label: 'Code', value: 'scripts/incumbent-eval and src/lib/evals/incumbent in the market-assassin repository.' },
  { label: 'build-incumbent.cjs', value: fs.readFileSync(__filename, 'utf8'), type: 'code', lang: 'javascript' },
];
fs.mkdirSync(__dirname + '/out', { recursive: true });
fs.writeFileSync(__dirname + '/out/incumbent-results.json', JSON.stringify({ rows, meta }, null, 1));
console.log(rows.map((r) => `${r.model}  auc ${r.auc} [${r.auc_lo}-${r.auc_hi}]  skill ${r.brier_skill}  id_only ${r.id_only_auc}  ${r.status}`).join('\n'));
