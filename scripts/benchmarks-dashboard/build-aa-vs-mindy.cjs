// Side-by-side: Artificial Analysis published scores vs Mindy's own tests, per model.
// Usage: node build-aa-vs-mindy.cjs <aa models.jsonl>   (AA's public model list, saved 2026-12-06)
// Writes out/aa-vs-mindy.json and refreshes docs/benchmarks/runs/2026-12-06/aa-snapshot.json.
const fs = require('fs'), path = require('path');
const src = process.argv[2] || path.join(__dirname, '../../docs/benchmarks/runs/2026-12-06/aa-snapshot.json');
const aa = src.endsWith('.jsonl') ? fs.readFileSync(src, 'utf8').trim().split('\n').map(JSON.parse) : JSON.parse(fs.readFileSync(src, 'utf8'));
// Our runs used each provider's default effort; AA lists several efforts, so the nearest variant is named.
const rows = [
  { model: 'GPT-6.1 Terra', aa: 'GPT-6.1 Terra (low)', gao: 0.896, recRight: 58.1, recMadeUp: 1.3, caught: 16, falseAlarms: 4 },
  { model: 'Gemini 4 Neon', aa: 'Gemini 4 Neon (medium)', gao: null, recRight: 64.2, recMadeUp: 1.5, caught: null, falseAlarms: null },
  { model: 'Claude Opus 5.5', aa: 'Claude Opus 5.5 (medium)', gao: null, recRight: 42.9, recMadeUp: 3.5, caught: 14, falseAlarms: 3 },
  { model: 'Claude Sonnet 5.5', aa: 'Claude Sonnet 5.5 (medium)', gao: null, recRight: 29.0, recMadeUp: 2.7, caught: 17, falseAlarms: 1 },
  { model: 'Claude Haiku 5.5', aa: 'Claude Haiku 5.5 (medium)', gao: 0.761, recRight: 29.0, recMadeUp: 3.1, caught: 21, falseAlarms: 1 },
  { model: 'GPT-6 Luna', aa: 'GPT-6 Luna (xhigh)', gao: 0.759, recRight: null, recMadeUp: null, caught: null, falseAlarms: null },
  { model: 'Muse Glimmer 30B', aa: 'Muse Glimmer (high)', gao: 0.741, recRight: null, recMadeUp: null, caught: null, falseAlarms: null },
  { model: 'MiMo-V2.6-Flash', aa: 'MiMo-V2.6-Flash', gao: 0.698, recRight: null, recMadeUp: null, caught: null, falseAlarms: null },
  { model: 'Llama 3.3 70B', aa: 'Llama 3.3 70B', gao: 0.593, recRight: null, recMadeUp: null, caught: null, falseAlarms: null },
];
const snap = [];
const out = rows.map((r) => {
  const m = aa.find((x) => (x.shortName || x.name) === r.aa);
  if (m) snap.push({ shortName: r.aa, intelligenceIndex: m.intelligenceIndex, omniscience: m.omniscience, scores: { 'omniscience-non-hallucination': m.scores?.['omniscience-non-hallucination'] ?? null }, price1mInputTokens: m.price1mInputTokens, price1mOutputTokens: m.price1mOutputTokens, isOpenWeights: m.isOpenWeights });
  return { ...r, aaIntelligence: m?.intelligenceIndex ?? null, aaKnowledge: m?.omniscience ?? null,
    aaNotMadeUp: m?.scores?.['omniscience-non-hallucination'] ?? null, priceIn: m?.price1mInputTokens ?? null,
    priceOut: m?.price1mOutputTokens ?? null, openWeights: m?.isOpenWeights ?? null };
});
fs.mkdirSync(path.join(__dirname, 'out'), { recursive: true });
fs.writeFileSync(path.join(__dirname, 'out/aa-vs-mindy.json'), JSON.stringify({ asOf: '2026-12-06', aaSource: 'artificialanalysis.ai published model list, saved 2026-12-06', rows: out }, null, 1));
if (src.endsWith('.jsonl')) fs.writeFileSync(path.join(__dirname, '../../docs/benchmarks/runs/2026-12-06/aa-snapshot.json'), JSON.stringify(snap, null, 1));
console.log(out.map((r) => `${r.model}\tII=${r.aaIntelligence?.toFixed(1)}\tgao=${r.gao}\trec=${r.recRight}\tcaught=${r.caught}`).join('\n'));
