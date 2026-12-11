// Builds record-errors-results.json for the benchmarks dashboard from the record-error test's run files (after regrade).
// A system with more than 10% failed calls is shown as not scored, never as a score.
const fs = require('fs');
const dir = require('path').join(__dirname, '..', 'record-errors-eval/out/runs');
const names = {
  'haiku-5.5 + web': ['Claude Haiku 5.5 + web search', 'web'],
  'sonnet-5.5 + web': ['Claude Sonnet 5.5 + web search', 'web'],
  'haiku-5.5 (no web)': ['Claude Haiku 5.5, no web', 'none'],
  'gpt-6.1-terra + web': ['GPT-6.1 Terra + web search', 'web'],
  'opus-5.5 + web': ['Claude Opus 5.5 + web search', 'web'],
  'mindy (haiku-5.5 + Mindy data)': ['Mindy today (Haiku 5.5 + Mindy data, no web)', 'mindy'],
  'gemini-4-neon + web': ['Gemini 4 Neon + web search', 'web'],
};
const r3 = (v) => v == null ? null : Math.round(v * 1000) / 1000;
const runs = Object.fromEntries(fs.readdirSync(dir).map((f) => { const j = JSON.parse(fs.readFileSync(dir + '/' + f, 'utf8')); return [j.summary.system, j]; }));
const rows = Object.entries(names).map(([id, [label, kind]]) => {
  const j = runs[id];
  if (!j) return { system: label, kind, status: 'not run yet' };
  const s = j.summary, n = j.rows.length, failed = j.rows.filter((x) => !x.ok).length;
  if (failed / n > 0.1) return { system: label, kind, status: `not scored: ${failed} of ${n} calls failed` };
  return {
    system: label, kind, status: failed ? `scored (${failed} of ${n} calls failed, counted as no answer)` : 'scored',
    caught: s.caught, positives: s.positives, recall: r3(s.recall), right_field: s.right_part,
    false_alarms: s.false_alarms, negatives: s.negatives, false_alarm_rate: r3(s.false_alarm_rate),
    cost_usd: s.cost_usd_total == null ? null : Math.round(s.cost_usd_total * 1000) / 1000,
    p50_s: Math.round(s.ms_p50 / 100) / 10,
  };
}).sort((a, b) => (b.recall ?? -1) - (a.recall ?? -1) || (a.false_alarm_rate ?? 1) - (b.false_alarm_rate ?? 1));
const meta = [
  { label: 'Test', value: 'Record-error test, prompt record-errors-v1: each system reads one USAspending contract record and says which fields are wrong, if any, with the reason and the right value.' },
  { label: 'Cases', value: '48 FY2024–25 contract records: 28 with a hand-confirmed error (17 code/work mismatches, 7 placeholder recipients, 2 places of performance, 1 offer count, 1 end date) and 20 clean. 5 records excluded as uncertain.' },
  { label: 'How the cases were found', value: 'Rules over 1,499 sampled award records flagged candidates; each was read by hand. Flags any system raised on a clean record were checked by hand: real errors were relabelled, uncertain records excluded.' },
  { label: 'Not errors', value: 'A blank set-aside on a task order whose parent contract carries it (FPDS keeps it on the parent); USAspending business-category headings; a supplies contract performed at the vendor.' },
  { label: 'Caught', value: 'Named a wrong field in the error’s category. False alarm: named any wrong field on a clean record.' },
  { label: 'Run', value: 'Through OpenRouter, temperature 0, 2026-12-06. Web search is OpenRouter’s web plugin (5 results); its fee is not in the cost. Cost from token counts times listed prices, not a bill.' },
  { label: 'Code', value: 'scripts/record-errors-eval and src/lib/evals/record-errors in the market-assassin repository.' },
  { label: 'build-record-errors.cjs', value: fs.readFileSync(__filename, 'utf8'), type: 'code', lang: 'javascript' },
];
fs.mkdirSync(__dirname + '/out', { recursive: true });
fs.writeFileSync(__dirname + '/out/record-errors-results.json', JSON.stringify({ rows, meta }, null, 1));
console.log(rows.map((r) => `${r.system} | ${r.status} | ${r.caught}/${r.positives} fa ${r.false_alarms}/${r.negatives}`).join('\n'));
