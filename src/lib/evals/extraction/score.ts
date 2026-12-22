/**
 * Scoring for the compliance-matrix extraction eval. Pure: no IO, no model calls.
 *
 * Three questions, kept separate so one can't hide another:
 *   FOUND     recall of the gold anchors. An anchor counts as found when a row that
 *             passed the production truth gate has verified evidence overlapping the
 *             anchor's character range, in the same document (the 36C24226Q0857
 *             benchmark's rule). Interpretations (real evidence, paraphrased quote) are
 *             reported beside it, not inside it.
 *   INVENTED  rows the model produced that the truth gate withheld: a quote not in the
 *             document, in the wrong document, missing, or a requirement stating figures
 *             its quote does not carry. Needs no answer key, so it covers every row,
 *             not only the sampled anchors.
 *   RELIABLE  windows that returned usable output, out of windows planned.
 *
 * Cost and speed come from the calls themselves. An unknown price or missing token
 * count makes cost UNKNOWN (null), never 0. Failed calls are counted, not priced.
 */
import type { ResolvedAnchor, GoldCategory } from './gold';

export interface EvidenceHit {
  document_id: string;
  char_start: number;
  char_end: number;
}

export interface GatedRow {
  id?: string;
  category?: string;
  verification: { found_in: EvidenceHit[] };
}

export interface WithheldGatedRow {
  id?: string;
  withheld_reason: string;
}

export type CostSource = 'provider' | 'estimated';

export interface CallStat {
  ms: number;
  input_tokens: number | null;
  output_tokens: number | null;
  /** USD for this call; null when the price or the token count is unknown. */
  cost_usd: number | null;
  /** Where cost_usd came from: provider-billed usage.cost or estimated from static token prices. Omitted when cost_usd is null. */
  cost_source?: CostSource;
  /** Provider response/generation id (e.g. OpenRouter "gen-..."), for billing lookup. */
  generation_id?: string;
  ok: boolean;
  /** The provider stopped at the output limit (finish_reason "length"): the reply is cut off, not the model's answer. */
  cut_off?: boolean;
}

export interface CaseInput {
  notice_id: string;
  label: string;
  reviewed: boolean;
  anchors: ResolvedAnchor[];
  requirements: GatedRow[];
  interpretations: GatedRow[];
  withheld: WithheldGatedRow[];
  windows: Array<{ status: string }>;
  calls: CallStat[];
  wall_ms: number;
}

export interface AnchorResult {
  id: string;
  category: GoldCategory;
  found: boolean;
  found_as_interpretation: boolean;
  /** Category of the overlapping verified row(s); null when not found. */
  categories_returned: string[];
  category_match: boolean;
}

export interface CaseScore {
  notice_id: string;
  label: string;
  reviewed: boolean;
  anchors_total: number;
  anchors_found: number;
  anchors_found_incl_interpretations: number;
  recall: number;
  category_matches: number;
  rows_verified: number;
  rows_interpreted: number;
  rows_withheld: number;
  withheld_by_reason: Record<string, number>;
  /** Withheld share of everything the model produced (verified + interpreted + withheld). */
  invented_share: number | null;
  windows_planned: number;
  windows_ok: number;
  calls: number;
  /** Calls that errored. Their tokens and cost are not counted (providers report none). */
  calls_failed: number;
  input_tokens: number | null;
  output_tokens: number | null;
  cost_usd: number | null;
  wall_ms: number;
  anchors: AnchorResult[];
}

const overlaps = (h: EvidenceHit, a: ResolvedAnchor) =>
  h.document_id === a.document_id && h.char_start < a.char_end && h.char_end > a.char_start;

function sumOrNull(values: Array<number | null>): number | null {
  let total = 0;
  for (const v of values) {
    if (v === null || !Number.isFinite(v)) return null;
    total += v;
  }
  return total;
}

export function scoreCase(c: CaseInput): CaseScore {
  const anchors: AnchorResult[] = c.anchors.map((a) => {
    const hits = c.requirements.filter((r) => r.verification.found_in.some((h) => overlaps(h, a)));
    const interp = c.interpretations.some((r) => r.verification.found_in.some((h) => overlaps(h, a)));
    const cats = [...new Set(hits.map((r) => String(r.category ?? '')))];
    return {
      id: a.id,
      category: a.category,
      found: hits.length > 0,
      found_as_interpretation: hits.length === 0 && interp,
      categories_returned: cats,
      category_match: cats.includes(a.category),
    };
  });
  const found = anchors.filter((a) => a.found).length;
  const produced = c.requirements.length + c.interpretations.length + c.withheld.length;
  const okCalls = c.calls.filter((x) => x.ok);
  const withheldByReason: Record<string, number> = {};
  for (const w of c.withheld) withheldByReason[w.withheld_reason] = (withheldByReason[w.withheld_reason] ?? 0) + 1;
  return {
    notice_id: c.notice_id,
    label: c.label,
    reviewed: c.reviewed,
    anchors_total: anchors.length,
    anchors_found: found,
    anchors_found_incl_interpretations: found + anchors.filter((a) => a.found_as_interpretation).length,
    recall: anchors.length ? found / anchors.length : 0,
    category_matches: anchors.filter((a) => a.category_match).length,
    rows_verified: c.requirements.length,
    rows_interpreted: c.interpretations.length,
    rows_withheld: c.withheld.length,
    withheld_by_reason: withheldByReason,
    invented_share: produced ? c.withheld.length / produced : null,
    windows_planned: c.windows.length,
    windows_ok: c.windows.filter((w) => w.status === 'ok').length,
    calls: c.calls.length,
    calls_failed: c.calls.filter((x) => !x.ok).length,
    input_tokens: sumOrNull(okCalls.map((x) => x.input_tokens)),
    output_tokens: sumOrNull(okCalls.map((x) => x.output_tokens)),
    cost_usd: sumOrNull(okCalls.map((x) => x.cost_usd)),
    wall_ms: c.wall_ms,
    anchors,
  };
}

export interface RunSummary {
  model: string;
  cases: number;
  /** Cases whose gold a person has reviewed. Anything less than `cases` = DRAFT. */
  reviewed_cases: number;
  anchors_total: number;
  anchors_found: number;
  /** Found anchors / all anchors, across every case. */
  recall_micro: number;
  /** Mean of each case's recall, so one huge package can't dominate. */
  recall_macro: number;
  /** Of found anchors, the share returned with the reviewer's category. */
  category_accuracy: number | null;
  rows_verified: number;
  rows_withheld: number;
  invented_share: number | null;
  windows_planned: number;
  windows_ok: number;
  cost_usd_total: number | null;
  cost_usd_per_case: number | null;
  call_ms_p50: number | null;
  call_ms_p95: number | null;
  wall_ms_p50: number | null;
}

export function percentile(values: number[], p: number): number | null {
  if (!values.length) return null;
  const s = [...values].sort((a, b) => a - b);
  const idx = Math.min(s.length - 1, Math.max(0, Math.ceil((p / 100) * s.length) - 1));
  return s[idx];
}

export function summarizeRun(model: string, scores: CaseScore[], calls: CallStat[]): RunSummary {
  const anchorsTotal = scores.reduce((n, s) => n + s.anchors_total, 0);
  const anchorsFound = scores.reduce((n, s) => n + s.anchors_found, 0);
  const catMatches = scores.reduce((n, s) => n + s.category_matches, 0);
  const verified = scores.reduce((n, s) => n + s.rows_verified, 0);
  const interpreted = scores.reduce((n, s) => n + s.rows_interpreted, 0);
  const withheld = scores.reduce((n, s) => n + s.rows_withheld, 0);
  const produced = verified + interpreted + withheld;
  const cost = sumOrNull(scores.map((s) => s.cost_usd));
  const okMs = calls.filter((c) => c.ok).map((c) => c.ms);
  return {
    model,
    cases: scores.length,
    reviewed_cases: scores.filter((s) => s.reviewed).length,
    anchors_total: anchorsTotal,
    anchors_found: anchorsFound,
    recall_micro: anchorsTotal ? anchorsFound / anchorsTotal : 0,
    recall_macro: scores.length ? scores.reduce((n, s) => n + s.recall, 0) / scores.length : 0,
    category_accuracy: anchorsFound ? catMatches / anchorsFound : null,
    rows_verified: verified,
    rows_withheld: withheld,
    invented_share: produced ? withheld / produced : null,
    windows_planned: scores.reduce((n, s) => n + s.windows_planned, 0),
    windows_ok: scores.reduce((n, s) => n + s.windows_ok, 0),
    cost_usd_total: cost,
    cost_usd_per_case: cost === null || !scores.length ? null : cost / scores.length,
    call_ms_p50: percentile(okMs, 50),
    call_ms_p95: percentile(okMs, 95),
    wall_ms_p50: percentile(scores.map((s) => s.wall_ms), 50),
  };
}

const pct = (v: number | null) => (v === null ? 'unknown' : `${(v * 100).toFixed(1)}%`);
const usd = (v: number | null) => (v === null ? 'unknown' : `$${v.toFixed(4)}`);
const sec = (v: number | null) => (v === null ? 'unknown' : `${(v / 1000).toFixed(1)}s`);

/** One table, one row per model. Draft gold is labelled in the title, never hidden. */
export function compareMarkdown(runs: RunSummary[]): string {
  const draft = runs.some((r) => r.reviewed_cases < r.cases);
  const lines = [
    `# Compliance-matrix extraction eval${draft ? ' — DRAFT (gold not fully reviewed)' : ''}`,
    '',
    '| Model | Cases | Anchors found | Recall (per case) | Category right | Invented rows | Windows ok | Cost per case | Call p50 / p95 |',
    '|---|---|---|---|---|---|---|---|---|',
    ...[...runs]
      .sort((a, b) => b.recall_macro - a.recall_macro)
      .map((r) =>
        `| ${r.model} | ${r.cases}${r.reviewed_cases < r.cases ? ` (${r.reviewed_cases} reviewed)` : ''} | ${r.anchors_found}/${r.anchors_total} | ${pct(r.recall_macro)} | ${pct(r.category_accuracy)} | ${pct(r.invented_share)} | ${r.windows_ok}/${r.windows_planned} | ${usd(r.cost_usd_per_case)} | ${sec(r.call_ms_p50)} / ${sec(r.call_ms_p95)} |`,
      ),
    '',
    'Recall: share of gold anchors that a row passing the truth gate covers. Invented: share of the model\'s rows the truth gate withheld. Cost "unknown" means a price or token count was missing, not zero. Prices are UNVERIFIED: they come from models.json (each entry\'s price_source), not from a provider bill, so check them before acting on a cost column.',
  ];
  return lines.join('\n');
}

export function caseMarkdown(model: string, scores: CaseScore[]): string {
  const out = [`# ${model}`, ''];
  for (const s of scores) {
    out.push(
      `## ${s.label} (${s.notice_id})${s.reviewed ? '' : ' — DRAFT gold'}`,
      '',
      `Found ${s.anchors_found}/${s.anchors_total} (${pct(s.recall)}), ${s.anchors_found_incl_interpretations - s.anchors_found} more as interpretations. ` +
        `Rows: ${s.rows_verified} verified, ${s.rows_interpreted} interpreted, ${s.rows_withheld} withheld` +
        `${s.rows_withheld ? ` (${Object.entries(s.withheld_by_reason).map(([k, v]) => `${k} ${v}`).join(', ')})` : ''}. ` +
        `Windows ${s.windows_ok}/${s.windows_planned}. Cost ${usd(s.cost_usd)}. ${sec(s.wall_ms)}.`,
      '',
      `Missed: ${s.anchors.filter((a) => !a.found).map((a) => `${a.id}${a.found_as_interpretation ? ' (interpretation)' : ''}`).join(', ') || 'none'}`,
      `Wrong category: ${s.anchors.filter((a) => a.found && !a.category_match).map((a) => `${a.id} gold ${a.category}, got ${a.categories_returned.join('/')}`).join('; ') || 'none'}`,
      '',
    );
  }
  return out.join('\n');
}
