/**
 * Effective-model report (#2970 Task 2): per job, which provider/model production ACTUALLY served, from llm_usage_log,
 * against what the model table says the job runs on. It answers "does the code default match what we pay for?":
 * an env override, a fallback storm or an outage all show up as a served model that is not the job's default.
 *
 * Read-only. `effectiveModelQuery` aggregates in SQL (no row cap, never selects user_email). `effectiveModelReport`
 * is pure: it maps each (tool, job) usage tag to a model-table job, then reports per job:
 *   - each served provider/model with its call share and cost,
 *   - failure share (usage rows whose job ends in _failed/_error: the only failures llm_usage_log records),
 *   - fallback share (calls served by one of the job's FALLBACK slot models),
 *   - `differs`: the most-called served model is not the job's primary default. `env` names the override that may
 *     explain it (production env vars are not readable here, so an override is a possible cause, not a verdict).
 *
 * Usage tags that map to no model-table job (embeddings, Perplexity, research mode, direct provider calls) are listed
 * under `unmapped` with their models, never dropped.
 */
import { MODEL_TABLE, type ModelJob, type ModelSlot } from './model-table';
import { SPEND_RESERVATION_TOOL } from './spend-hold-row';

export function effectiveModelQuery(days: number): { text: string; params: unknown[] } {
  return {
    params: [days],
    text: `SELECT tool, coalesce(job, '') AS job, coalesce(provider, '') AS provider, coalesce(model, '') AS model,
                  count(*)::int AS calls,
                  count(*) FILTER (WHERE job ~ '_(failed|error)$')::int AS failed,
                  count(*) FILTER (WHERE cost_usd IS NULL)::int AS unpriced,
                  round(coalesce(sum(cost_usd), 0)::numeric, 4) AS cost_usd
             FROM llm_usage_log
            WHERE created_at >= now() - make_interval(days => $1::int)
              AND tool <> '${SPEND_RESERVATION_TOOL}'
            GROUP BY 1, 2, 3, 4
            ORDER BY 1, 2, calls DESC, 4`,
  };
}

export type UsageAggRow = { tool: string; job: string; provider: string; model: string; calls: number; failed: number; unpriced: number; cost_usd: number | string };

const CALL_LLM_JOBS = new Set(['extraction', 'drafting', 'referee', 'reasoning']);
/** Per-call opt-up tags (route files pass these as `tool`) → their model-table job. */
const CALL_SITE_TOOLS: Record<string, string> = {
  vault_doc_parse: 'llm.reasoning.vault-doc-parse',
  proposal_bid_gates: 'llm.reasoning.proposal-bid-gates',
  bid_no_bid: 'llm.reasoning.bid-no-bid',
  proposal_chat: 'proposal.chat',
};

/**
 * The model-table job(s) a usage tag belongs to, or null when the table does not govern it.
 * `briefing_generate` is logged without its kind, so it maps to all three briefing jobs at once.
 */
export function modelJobsForTag(tool: string, job: string): string[] | null {
  if (CALL_SITE_TOOLS[tool]) return [CALL_SITE_TOOLS[tool]];
  if (tool === 'briefing_generate') return ['briefing.daily', 'briefing.weekly', 'briefing.pursuit'];
  if (tool === 'chat' && job === '') return ['ask-mindy.planner', 'ask-mindy.answer'];
  if (tool === 'chat_tool_round') return ['ask-mindy.planner'];
  // Every other callLLM call logs tool = caller tag (or 'untagged') and job = its callLLM job.
  if (CALL_LLM_JOBS.has(job)) return [`llm.${job}`];
  return null;
}

/** A served model matches a slot default when it is that id or one of its dated snapshots (gpt-4o-2024-11-20). */
export function sameModel(served: string, slotDefault: string): boolean {
  return served === slotDefault || served.startsWith(`${slotDefault}-20`);
}

export type ServedModel = { provider: string; model: string; calls: number; share: number; cost_usd: number; role: 'primary' | 'fallback' | 'other' };
export type JobReport = {
  /** Model-table job key (or keys joined with ' | ' when the usage tag cannot tell them apart). */
  job: string;
  tags: string[];
  calls: number;
  cost_usd: number;
  unpriced_calls: number;
  failure_share: number;
  fallback_share: number;
  primary_defaults: string[];
  env_overrides: string[];
  served: ServedModel[];
  differs: boolean;
};
export type EffectiveModelReport = { jobs: JobReport[]; unmapped: Array<{ tag: string; provider: string; model: string; calls: number; cost_usd: number }> };

function tagOf(r: { tool: string; job: string }): string { return r.job ? `${r.tool}/${r.job}` : r.tool; }

export function effectiveModelReport(rows: UsageAggRow[], table: readonly ModelJob[] = MODEL_TABLE): EffectiveModelReport {
  const byKey = new Map<string, { jobs: ModelJob[]; tags: Set<string>; rows: UsageAggRow[] }>();
  const unmapped: EffectiveModelReport['unmapped'] = [];

  for (const r of rows) {
    const names = modelJobsForTag(r.tool, r.job);
    const jobs = names?.map((n) => table.find((j) => j.job === n)).filter((j): j is ModelJob => !!j) ?? [];
    if (!jobs.length) {
      unmapped.push({ tag: tagOf(r), provider: r.provider, model: r.model, calls: r.calls, cost_usd: Number(r.cost_usd) });
      continue;
    }
    const key = jobs.map((j) => j.job).join(' | ');
    let g = byKey.get(key);
    if (!g) { g = { jobs, tags: new Set(), rows: [] }; byKey.set(key, g); }
    g.tags.add(tagOf(r));
    g.rows.push(r);
  }

  const out: JobReport[] = [];
  for (const [key, g] of byKey) {
    const primaries: ModelSlot[] = g.jobs.map((j) => j.primary);
    const fallbacks: ModelSlot[] = g.jobs.flatMap((j) => [...j.fallbacks]);
    const primaryDefaults = [...new Set(primaries.map((s) => s.default))];
    const envOverrides = [...new Set(primaries.map((s) => s.env).filter((e): e is string => !!e))];

    const merged = new Map<string, { provider: string; model: string; calls: number; cost: number }>();
    let calls = 0, failed = 0, unpriced = 0, cost = 0;
    for (const r of g.rows) {
      calls += r.calls; failed += r.failed; unpriced += r.unpriced; cost += Number(r.cost_usd);
      const k = `${r.provider}\u0000${r.model}`;
      const m = merged.get(k) ?? { provider: r.provider, model: r.model, calls: 0, cost: 0 };
      m.calls += r.calls; m.cost += Number(r.cost_usd);
      merged.set(k, m);
    }
    const served: ServedModel[] = [...merged.values()]
      .map((m) => ({
        provider: m.provider, model: m.model, calls: m.calls, share: calls ? m.calls / calls : 0, cost_usd: Number(m.cost.toFixed(4)),
        role: primaries.some((s) => sameModel(m.model, s.default)) ? 'primary' as const
          : fallbacks.some((s) => sameModel(m.model, s.default)) ? 'fallback' as const : 'other' as const,
      }))
      .sort((a, b) => b.calls - a.calls || a.model.localeCompare(b.model));
    const fallbackCalls = served.filter((s) => s.role === 'fallback').reduce((s, m) => s + m.calls, 0);

    out.push({
      job: key, tags: [...g.tags].sort(), calls, cost_usd: Number(cost.toFixed(4)), unpriced_calls: unpriced,
      failure_share: calls ? failed / calls : 0, fallback_share: calls ? fallbackCalls / calls : 0,
      primary_defaults: primaryDefaults, env_overrides: envOverrides, served,
      differs: served.length > 0 && served[0].role !== 'primary',
    });
  }
  out.sort((a, b) => Number(b.differs) - Number(a.differs) || b.cost_usd - a.cost_usd || a.job.localeCompare(b.job));
  unmapped.sort((a, b) => b.calls - a.calls || a.tag.localeCompare(b.tag));
  return { jobs: out, unmapped };
}

const pct = (n: number) => `${(n * 100).toFixed(1)}%`;

/** Plain-text report (tab-separated tables). Contains tags, providers and models only. */
export function formatEffectiveModelReport(r: EffectiveModelReport, days: number): string {
  const lines: string[] = [`Effective models, llm_usage_log, last ${days} days`, ''];
  const flagged = r.jobs.filter((j) => j.differs);
  lines.push(`Jobs whose most-called model is NOT the model-table default: ${flagged.length ? flagged.map((j) => j.job).join(', ') : 'none'}`, '');
  lines.push(['flag', 'job', 'calls', 'cost_usd', 'failure_share', 'fallback_share', 'default', 'env_override', 'served (share, role)'].join('\t'));
  for (const j of r.jobs) {
    lines.push([
      j.differs ? 'DIFFERS' : 'ok', j.job, j.calls, j.cost_usd.toFixed(2) + (j.unpriced_calls ? ` (+${j.unpriced_calls} unpriced)` : ''),
      pct(j.failure_share), pct(j.fallback_share), j.primary_defaults.join(','), j.env_overrides.join(',') || '-',
      j.served.map((s) => `${s.provider}:${s.model} ${pct(s.share)} ${s.role}`).join('; '),
    ].join('\t'));
  }
  lines.push('', 'Not governed by the model table (listed, not judged):', ['tag', 'provider', 'model', 'calls', 'cost_usd'].join('\t'));
  for (const u of r.unmapped) lines.push([u.tag, u.provider || '-', u.model || '-', u.calls, u.cost_usd.toFixed(2)].join('\t'));
  if (!r.unmapped.length) lines.push('(none)');
  return lines.join('\n');
}
