/**
 * Loop 2, step 1 (human half): human-confirmed production failures become DRAFT golden cases
 * (data-loop plan W5-2, evaluation principle 9: every confirmed production failure becomes a permanent test).
 *
 * Input is a JSON export of `ask_mindy_answer_labels` rows joined with the labelled message's question, answer and
 * tool evidence (the review screen produces it). Only a person's `fail` verdict drafts a case:
 *   - `pass` and `cannot_verify` never draft (unknown is never a failure);
 *   - a row with no verdict (an unconfirmed quality-sample alert) never drafts;
 *   - a superseded label never drafts, and per message only the LATEST non-superseded label counts.
 * Every draft is `status: "draft"`, its text passed through `scrub()` plus the row's own `redact_terms` (account and
 * company names), and it carries no check yet (`expect` is a hint at most): a person fills the check, promotes it into
 * evals/cases/ask-mindy-failures.json and runs `golden.mts --refreeze` in a reviewed PR. `synthetic_internal` labels
 * are drafted but tagged and counted apart, so synthetic rates are never mixed with organic ones (plan decision 4).
 */
import { createHash } from 'node:crypto';
import { EARLIEST_WRONG_STEPS, VERDICTS, type EarliestWrongStep, type Verdict } from './failure-taxonomy';
import type { FailureCase, FailureExpect, FailureSource } from './failure-cases';
import { scrub } from './trace-mine';

export const LABEL_SOURCES = ['organic', 'synthetic_internal', 'benchmark_packet'] as const;
export type LabelSource = (typeof LABEL_SOURCES)[number];

export interface LabelExportTool { tool: string; result_excerpt?: string | null }

/** One exported row: a label (columns of ask_mindy_answer_labels) joined with its message. */
export interface LabelExportRow {
  message_id: string;
  /** null = no person has confirmed it yet (an unconfirmed quality-sample alert). */
  verdict: Verdict | null;
  failure_class: string | null;
  earliest_wrong_step: EarliestWrongStep | null;
  taxonomy_version: string | null;
  source: LabelSource;
  labelled_at: string;
  superseded_by: number | string | null;
  question: string;
  answer: string;
  tools: LabelExportTool[];
  /** Account / company names to remove from every recorded text (never emitted). */
  redact_terms?: string[];
}

export interface LabelDraftCase extends Omit<FailureCase, 'failure_class' | 'source' | 'status'> {
  status: 'draft';
  /** The reviewer's taxonomy class (null or `other_unclassified` during open coding); mapped to a check on promotion. */
  failure_class: string | null;
  earliest_wrong_step: EarliestWrongStep;
  taxonomy_version: string | null;
  source: Omit<FailureSource, 'kind'> & { kind: 'production_label'; label_source: LabelSource; message_id: string };
}

export type SkipReason = 'superseded' | 'older_label' | 'verdict_pass' | 'verdict_cannot_verify' | 'unconfirmed';

export interface LabelMineResult {
  drafts: LabelDraftCase[];
  rows: number;
  drafted: number;
  /** Of `drafted`, how many came from synthetic_internal labels (reported apart, never mixed into organic). */
  synthetic_drafted: number;
  skipped: Record<SkipReason, number>;
}

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const nullableStr = (v: unknown) => v === null || typeof v === 'string';

/** Validate an export at the boundary. Any malformed row rejects the whole export (no partial drafting). */
export function validateLabelExport(data: unknown): { ok: true; rows: LabelExportRow[] } | { ok: false; errors: string[] } {
  if (!Array.isArray(data)) return { ok: false, errors: ['export must be a JSON array of label rows'] };
  const errors: string[] = [];
  data.forEach((r, i) => {
    const at = `row[${i}]`;
    if (!isObj(r)) { errors.push(`${at}: not an object`); return; }
    if (typeof r.message_id !== 'string' || !r.message_id.trim()) errors.push(`${at}: message_id is required`);
    if (!(r.verdict === null || (VERDICTS as readonly unknown[]).includes(r.verdict))) errors.push(`${at}: unknown verdict ${JSON.stringify(r.verdict)}`);
    if (!nullableStr(r.failure_class)) errors.push(`${at}: failure_class must be a string or null`);
    if (!(r.earliest_wrong_step === null || (EARLIEST_WRONG_STEPS as readonly unknown[]).includes(r.earliest_wrong_step))) errors.push(`${at}: unknown earliest_wrong_step ${JSON.stringify(r.earliest_wrong_step)}`);
    if (r.verdict === 'fail' && r.earliest_wrong_step === null) errors.push(`${at}: a fail names its earliest_wrong_step`);
    if (!nullableStr(r.taxonomy_version)) errors.push(`${at}: taxonomy_version must be a string or null`);
    if (!(LABEL_SOURCES as readonly unknown[]).includes(r.source)) errors.push(`${at}: unknown source ${JSON.stringify(r.source)}`);
    if (typeof r.labelled_at !== 'string' || Number.isNaN(Date.parse(r.labelled_at))) errors.push(`${at}: labelled_at must be a timestamp`);
    if (!(r.superseded_by === null || typeof r.superseded_by === 'number' || typeof r.superseded_by === 'string')) errors.push(`${at}: superseded_by must be an id or null`);
    if (typeof r.question !== 'string') errors.push(`${at}: question must be a string`);
    if (typeof r.answer !== 'string') errors.push(`${at}: answer must be a string`);
    if (!Array.isArray(r.tools) || !r.tools.every((t) => isObj(t) && typeof t.tool === 'string' && (t.result_excerpt == null || typeof t.result_excerpt === 'string'))) errors.push(`${at}: tools must be [{ tool, result_excerpt? }]`);
    if (r.redact_terms !== undefined && !(Array.isArray(r.redact_terms) && r.redact_terms.every((t) => typeof t === 'string'))) errors.push(`${at}: redact_terms must be strings`);
  });
  return errors.length ? { ok: false, errors } : { ok: true, rows: data as LabelExportRow[] };
}

const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
/** scrub() (emails, phones, labelled UEIs) plus the row's account/company names. */
export function scrubRow(text: string, redact: readonly string[] = []): string {
  let out = scrub(text);
  for (const t of [...redact].filter((x) => x.trim().length >= 2).sort((a, b) => b.length - a.length)) {
    out = out.replace(new RegExp(escapeRe(t.trim()), 'gi'), '[account]');
  }
  return out;
}

/** A starting hint for the check; a person confirms or replaces it before promotion. */
function expectHint(step: EarliestWrongStep): FailureExpect {
  if (step === 'grounding_number') return { grounded_figures: true };
  if (step === 'grounding_entity') return { grounded_names: [] };
  return {};
}

function draftFrom(r: LabelExportRow): LabelDraftCase {
  const step = r.earliest_wrong_step as EarliestWrongStep;
  const redact = r.redact_terms ?? [];
  const h = createHash('sha256').update(r.message_id).digest('hex').slice(0, 8);
  const evidence = r.tools.map((t) => t.result_excerpt ?? '').filter(Boolean).join('\n');
  const synthetic = r.source === 'synthetic_internal';
  return {
    id: `label-${step.replace(/_/g, '-')}-${h}`,
    status: 'draft',
    ...(synthetic ? { tags: ['synthetic_internal'] } : {}),
    failure_class: r.failure_class,
    earliest_wrong_step: step,
    taxonomy_version: r.taxonomy_version,
    ask: scrubRow(r.question, redact),
    source: {
      kind: 'production_label', label_source: r.source, message_id: r.message_id,
      ref: `ask_mindy_answer_labels message ${r.message_id} (not committed)`,
      date: new Date(r.labelled_at).toISOString().slice(0, 10),
      note: `human-confirmed fail; earliest wrong step ${step}${r.failure_class ? `, class ${r.failure_class}` : ''} — write the check, confirm the scrub, then promote`,
    },
    observed: {
      tools: r.tools.map((t) => t.tool),
      answer_excerpt: scrubRow(r.answer, redact).slice(0, 400),
      ...(evidence ? { evidence_excerpt: scrubRow(evidence, redact).slice(0, 1200) } : {}),
    },
    expect: expectHint(step),
  };
}

/** Draft one case per message whose latest non-superseded label is a human `fail`. */
export function mineLabels(rows: readonly LabelExportRow[]): LabelMineResult {
  const skipped: Record<SkipReason, number> = { superseded: 0, older_label: 0, verdict_pass: 0, verdict_cannot_verify: 0, unconfirmed: 0 };
  const latest = new Map<string, LabelExportRow>();
  for (const r of rows) {
    if (r.verdict === null) { skipped.unconfirmed++; continue; }
    if (r.superseded_by !== null) { skipped.superseded++; continue; }
    const prev = latest.get(r.message_id);
    if (!prev) { latest.set(r.message_id, r); continue; }
    skipped.older_label++;
    if (Date.parse(r.labelled_at) > Date.parse(prev.labelled_at)) latest.set(r.message_id, r);
  }
  const drafts: LabelDraftCase[] = [];
  for (const r of latest.values()) {
    if (r.verdict === 'pass') skipped.verdict_pass++;
    else if (r.verdict === 'cannot_verify') skipped.verdict_cannot_verify++;
    else drafts.push(draftFrom(r));
  }
  const synthetic = drafts.filter((d) => d.source.label_source === 'synthetic_internal').length;
  return { drafts, rows: rows.length, drafted: drafts.length, synthetic_drafted: synthetic, skipped };
}
