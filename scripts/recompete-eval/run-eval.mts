/**
 * Recompete facts test, step 2: ask each system about each contract, grade against the frozen USAspending key,
 * and check every named challenger against USAspending.
 *
 *   NODE_USE_ENV_PROXY=1 OPENROUTER_API_KEY=proxy-injected npx tsx scripts/recompete-eval/run-eval.mts [--only <id>] [--limit N] [--concurrency 3]
 *
 * 'raw' systems get the prompt alone (some with OpenRouter web search). The 'mindy' system gets the same prompt plus
 * the Mindy MCP outputs (https://mcp.getmindy.ai/mcp, key injected by the proxy or MINDY_API_KEY) for the contract
 * and its market, and no web search.
 *
 * A challenger counts as verified when USAspending shows that firm won at least one contract from the same
 * top-tier agency in the same NAICS since 2021. Writes out/runs/<system>.json and out/compare.md.
 * Costs money: one model call per case per system, plus web-plugin fees.
 */
import { createHash } from 'node:crypto';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { openAiCompatibleCaller, type ModelSpec } from '../../src/lib/evals/extraction/model-client';
import { FIELDS, gradeCase, parseAnswer, PROMPT_VERSION, promptFor, sameCompany, summarize, type CaseResult, type RecompeteCase, type Summary } from '../../src/lib/evals/recompete/facts';
import { arg, OUT_DIR, ROOT, writeJson } from './common.mjs';

const { meta, cases: all } = JSON.parse(readFileSync(join(OUT_DIR, 'cases.json'), 'utf8')) as { meta: { frozen_at: string; key_sha256: string }; cases: RecompeteCase[] };
const cases = all.slice(0, arg('limit') ? Number(arg('limit')) : undefined);
const concurrency = Number(arg('concurrency') ?? 3);
const today = meta.frozen_at.slice(0, 10);
const systems = (JSON.parse(readFileSync(join(ROOT, 'systems.json'), 'utf8')) as { systems: Array<{ id: string; kind: 'raw' | 'mindy'; model: ModelSpec }> }).systems
  .filter((s) => !arg('only') || s.id === arg('only'));
const RETRYABLE = /HTTP (?:429|5\d\d)\b|fetch failed|terminated|ECONNRESET|socket hang up|aborted/i;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const slug = (id: string) => id.replace(/[^a-zA-Z0-9._-]+/g, '_');
const fingerprint = createHash('sha256').update(`${meta.key_sha256}|${PROMPT_VERSION}|${cases.length}`).digest('hex').slice(0, 16);

async function pool<T, R>(items: T[], n: number, fn: (t: T) => Promise<R>): Promise<R[]> {
  const out: R[] = new Array(items.length);
  let next = 0;
  await Promise.all(Array.from({ length: Math.min(n, items.length) }, async () => { while (next < items.length) { const i = next++; out[i] = await fn(items[i]); } }));
  return out;
}

// ---- Mindy MCP ----
const MCP = 'https://mcp.getmindy.ai/mcp';
async function mindyTool(name: string, args: Record<string, unknown>): Promise<string> {
  for (let i = 0; ; i++) {
    const res = await fetch(MCP, {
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

/** The tool outputs the Mindy system reads: the contract record, and who has won this agency's work in this NAICS. */
async function mindyContext(c: RecompeteCase): Promise<string> {
  const detail = await mindyTool('get_award_detail', { piid: c.piid });
  let market = '';
  if (c.naics) {
    const raw = await mindyTool('search_past_contracts', { naics: c.naics, agency: c.sub_agency, date_from: '2021-01-01', limit: 25 });
    try {
      const awards = (JSON.parse(raw).awards ?? []) as Array<Record<string, unknown>>;
      market = JSON.stringify(awards.map((a) => ({ recipient: a.recipientName, amount: a.awardAmount, start: a.startDate, end: a.endDate, description: String(a.description ?? '').slice(0, 80) })));
    } catch { market = raw.slice(0, 6000); }
  }
  return `MINDY get_award_detail(piid=${c.piid}):\n${detail.slice(0, 12000)}\n\nMINDY search_past_contracts(naics=${c.naics}, agency=${c.sub_agency}, since 2021) — firms that won this agency's work in this NAICS:\n${market}`;
}

// ---- Challenger verification (USAspending, cached) ----
const cachePath = join(OUT_DIR, 'challenger-cache.json');
const cache: Record<string, boolean> = existsSync(cachePath) ? JSON.parse(readFileSync(cachePath, 'utf8')) : {};
/** true/false only when a USAspending search succeeded; null (never cached) when the check itself failed. */
async function wonHere(name: string, c: RecompeteCase): Promise<boolean | null> {
  const key = `${name.toLowerCase()}|${c.agency}|${c.naics}`;
  if (key in cache) return cache[key];
  const body = {
    filters: {
      award_type_codes: ['A', 'B', 'C', 'D'], recipient_search_text: [name],
      agencies: [{ type: 'awarding', tier: 'toptier', name: c.agency }],
      ...(c.naics ? { naics_codes: { require: [c.naics] } } : {}),
      time_period: [{ start_date: '2021-01-01', end_date: today }],
    },
    fields: ['Award ID', 'Recipient Name'], limit: 10, page: 1,
  };
  for (let i = 0; ; i++) {
    let res: Response | null = null;
    try {
      res = await fetch('https://api.usaspending.gov/api/v2/search/spending_by_award/', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
      if (res.ok) {
        const r = await res.json() as { results?: Array<Record<string, string>> };
        const ok = (r.results ?? []).some((x) => sameCompany(x['Recipient Name'] ?? '', name));
        cache[key] = ok;
        return ok;
      }
    } catch { /* network error or unreadable body: retry below */ }
    // A failed check is unknown, not "this firm never won here": return null and cache nothing, so a rerun retries.
    if (i >= 3 || res?.status === 400 || res?.status === 422) return null;
    await sleep(2000 * 2 ** i);
  }
}

// ---- Run ----
// challengers_unchecked: named challengers whose USAspending check failed (verified === null). summarize() already
// counts only true as verified and only false as unverified, so these are unknown, never "never won here".
type Run = Summary & { fingerprint: string; challengers_unchecked?: number };
const summaries: Run[] = [];
for (const s of systems) {
  process.stdout.write(`\n=== ${s.id} (${cases.length} cases) `);
  const rows = await pool(cases, concurrency, async (c): Promise<CaseResult & { raw?: string; error?: string }> => {
    let { system, user } = promptFor(c, today);
    try {
      if (s.kind === 'mindy') user += `\n\nData from Mindy's tools (use it; it is the record):\n${await mindyContext(c)}`;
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
      const names = [...new Set((answer?.likely_challengers ?? []).filter((n) => n && !sameCompany(n, c.truth.incumbent)))].slice(0, 5);
      const challengers = await Promise.all(names.map(async (name) => ({ name, verified: await wonHere(name, c) })));
      process.stdout.write(answer ? '.' : 'x');
      return { id: c.id, answer, verdicts: gradeCase(c, answer), challengers, ms: st.ms, cost_usd: st.cost_usd, ok: true, raw: answer ? undefined : r.text.slice(0, 500) };
    } catch (err) {
      process.stdout.write('!');
      return { id: c.id, answer: null, verdicts: gradeCase(c, null), challengers: [], ms: 0, cost_usd: null, ok: false, error: (err as Error).message.slice(0, 300) };
    }
  });
  writeFileSync(cachePath, JSON.stringify(cache));
  const summary: Run = { ...summarize(s.id, rows), fingerprint, challengers_unchecked: rows.flatMap((r) => r.challengers).filter((c) => c.verified === null).length };
  summaries.push(summary);
  writeJson(join(OUT_DIR, 'runs', `${slug(s.id)}.json`), { system: s, prompt_version: PROMPT_VERSION, fingerprint, summary, rows, ran_at: new Date().toISOString() });
  console.log(`\n  stated accuracy ${pct(summary.stated_accuracy)}  made up ${pct(summary.made_up_rate)}  coverage ${pct(summary.coverage_accuracy)}  challengers ${summary.challengers_verified}/${summary.challengers_named}${summary.challengers_unchecked ? ` (${summary.challengers_unchecked} unchecked)` : ''}  cost ${summary.cost_usd_total == null ? 'unknown' : '$' + summary.cost_usd_total.toFixed(3)}`);
}

const comparePath = join(OUT_DIR, 'compare.json');
const earlier: Run[] = existsSync(comparePath) ? JSON.parse(readFileSync(comparePath, 'utf8')).runs : [];
const runs = [...earlier.filter((e) => e.fingerprint === fingerprint && !summaries.some((x) => x.system === e.system)), ...summaries];
writeJson(comparePath, { runs, fingerprint, updated_at: new Date().toISOString() });
function pct(x: number | null | undefined): string { return (x == null ? 'n/a' : `${(x * 100).toFixed(1)}%`); }
const md = [
  `# Recompete facts test — ${cases.length} contracts ending in 2027 (key frozen ${meta.frozen_at.slice(0, 10)})`, '',
  '| System | Right when it answered | Made-up facts | Right out of all facts | Said "don\'t know" | Challengers verified | Cost | p50 time |',
  '|---|---|---|---|---|---|---|---|',
  ...runs.map((r) => `| ${r.system} | ${pct(r.stated_accuracy)} | ${pct(r.made_up_rate)} | ${pct(r.coverage_accuracy)} | ${pct(r.abstain_rate)} | ${r.challengers_verified}/${r.challengers_named}${r.challengers_unchecked ? ` (${r.challengers_unchecked} unchecked)` : ''} | ${r.cost_usd_total == null ? 'unknown' : '$' + r.cost_usd_total.toFixed(2)} | ${(r.ms_p50 / 1000).toFixed(1)}s |`),
  '', '## By field (right / graded)', '',
  `| System | ${FIELDS.join(' | ')} |`, `|---|${FIELDS.map(() => '---').join('|')}|`,
  ...runs.map((r) => `| ${r.system} | ${FIELDS.map((f) => { const b = r.by_field[f]; return b ? `${b.correct}/${b.graded}` : '-'; }).join(' | ')} |`),
  '', 'Answer key: USAspending award records. Mindy\'s data also comes from USAspending, so its facts score shows retrieval, not independent judgment. Web-plugin fees are not in the cost column.',
].join('\n');
writeFileSync(join(OUT_DIR, 'compare.md'), md + '\n');
console.log('\n' + md);
