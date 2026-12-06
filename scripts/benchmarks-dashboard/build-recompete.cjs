// Builds recompete-results.json for the benchmarks dashboard from the recompete facts test's run files.
// A system with more than 10% failed calls is shown as not scored, never as a score.
const fs = require('fs');
const dir = require('path').join(__dirname, '..', 'recompete-eval/out/runs');
const names = {
  'mindy (haiku-5.5 + Mindy data)': ['Mindy (Haiku 5.5 + Mindy data, no web)', 'mindy'],
  'gpt-6.1-terra + web': ['GPT-6.1 Terra + web search', 'web'],
  'haiku-5.5 + web': ['Claude Haiku 5.5 + web search', 'web'],
  'sonnet-5.5 + web': ['Claude Sonnet 5.5 + web search', 'web'],
  'opus-5.5 + web': ['Claude Opus 5.5 + web search', 'web'],
  'gemini-4-neon + web': ['Gemini 4 Neon + web search', 'web'],
  'haiku-5.5 (no web)': ['Claude Haiku 5.5, no web (floor)', 'none'],
};
const r3 = (v) => v == null ? null : Math.round(v * 1000) / 1000;
const runs = Object.fromEntries(fs.readdirSync(dir).map((f) => { const j = JSON.parse(fs.readFileSync(dir + '/' + f, 'utf8')); return [j.summary.system, j]; }));
const rows = Object.entries(names).map(([id, [label, kind]]) => {
  const j = runs[id];
  if (!j) return { system: label, kind, status: 'not run yet' };
  const s = j.summary, failed = j.rows.filter((x) => !x.ok).length, n = j.rows.length;
  if (failed / n > 0.1) return { system: label, kind, status: `not scored: ${failed} of ${n} calls failed` };
  let g = 0, c = 0, w = 0, a = 0;
  for (const f of Object.values(s.by_field)) { g += f.graded; c += f.correct; w += f.wrong; a += f.abstained; }
  const costs = j.rows.map((x) => x.cost_usd).filter((x) => x != null);
  return {
    system: label, kind, status: failed ? `scored (${failed} of ${n} calls failed, counted as "don't know")` : 'scored',
    right: r3(c / g), made_up: r3(w / g), dont_know: r3(a / g),
    right_when_answered: c + w ? r3(c / (c + w)) : null,
    facts_graded: g, challengers_named: s.challengers_named, challengers_verified: s.challengers_verified,
    cost_usd: costs.length ? Math.round(costs.reduce((x, y) => x + y, 0) * 1000) / 1000 : null,
    p50_s: Math.round(s.ms_p50 / 100) / 10,
  };
});
const meta = [
  { label: 'Test', value: 'Recompete facts test, prompt recompete-facts-v1: for each contract, give the incumbent, current and final end dates, potential value, whether it was competed, number of offers, set-aside, parent vehicle, and up to 5 likely challengers. null = don’t know.' },
  { label: 'Cases', value: '60 definitive contracts worth $1M–$500M whose current period of performance ends in 2027, seeded sample, at most 10 per agency.' },
  { label: 'Answer key', value: 'Each award’s USAspending record, frozen 2026-12-06. Dates within 31 days and values within 10% count as right.' },
  { label: 'Challengers', value: 'A named challenger counts as verified when USAspending shows it won a contract from the same department in the same NAICS since 2021.' },
  { label: 'Caveat', value: 'Mindy’s data comes from USAspending too, so its facts score shows it finds the record, not that it checks it. The record-error test measures checking.' },
  { label: 'Run', value: 'Through OpenRouter, temperature 0, 2026-12-06. Web search is OpenRouter’s web plugin (5 results); its fee is not in the cost. Cost from token counts times listed prices, not a bill.' },
  { label: 'Code', value: 'scripts/recompete-eval and src/lib/evals/recompete in the market-assassin repository.' },
  { label: 'build-recompete.cjs', value: fs.readFileSync(__filename, 'utf8'), type: 'code', lang: 'javascript' },
];
fs.mkdirSync(__dirname + '/out', { recursive: true });
fs.writeFileSync(__dirname + '/out/recompete-results.json', JSON.stringify({ rows, meta }, null, 1));
console.log(rows.map((r) => `${r.system} | ${r.status} | right ${r.right} madeup ${r.made_up} dk ${r.dont_know} chal ${r.challengers_verified}/${r.challengers_named}`).join('\n'));
