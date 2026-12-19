/**
 * Loop 2, step 1 (automated half): draft failure cases from an eval run's traces (case-trace.ts).
 *
 * Reads each failed trace and classifies it into the failure classes of failure-cases.ts:
 *   wrong_tool_first     a trajectory `first_tool` / `before` / `not_called` assertion failed
 *   repeat_call          a `calls` / `max_calls` assertion failed, or one tool ran 4+ times in the turn
 *   hallucinated_number  a dollar figure or date in the answer is in no tool result (figure-grounding.ts)
 *   missed_field         a grader reported a required term missing from the answer
 * Every draft is `status: "draft"` with no blocker flag: a person reads the trace, keeps the check that is right,
 * removes contact details, and promotes it into evals/cases/ask-mindy-failures.json. Drafts never run and never edit
 * the committed file. Held-out failures are labelled so they are never shown to a patch proposer.
 */
import { createHash } from 'node:crypto';
import { ungroundedFiguresInText } from '@/lib/ask-mindy/figure-grounding';
import type { CaseTrace } from './case-trace';
import type { FailureCase, FailureClass, FailureExpect } from './failure-cases';

const REPEAT_THRESHOLD = 4;
const EMAIL = /[\w.+-]+@[\w-]+\.[\w.-]+/g;
const PHONE = /\(?\b\d{3}\)?[-. ]\d{3}[-. ]\d{4}\b/g;
/** A UEI the user labels as one ("my UEI is …"): a company's own identifier, removed from drafts. */
const LABELLED_UEI = /\b(UEI\b[\s:#=-]*(?:is\s+)?)[A-HJ-NP-Z0-9]{12}\b/gi;
/** Public repo: a draft never carries contact details or a labelled UEI from a trace. */
export const scrub = (s: string) => s.replace(EMAIL, '[email]').replace(PHONE, '[phone]').replace(LABELLED_UEI, '$1[uei]');

export interface MinedDraft { draft: FailureCase; from: { case_id: string; config: string; run: number; trace: string } }

function draftId(t: CaseTrace, cls: FailureClass): string {
  const base = t.case_id.replace(/^[a-z0-9]+:/, '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 40) || 'case';
  const h = createHash('sha256').update(`${t.case_id}|${t.config}|${cls}`).digest('hex').slice(0, 6);
  return `${base}-${cls.replace(/_/g, '-')}-${h}`;
}

/** Classify one failed trace. A trace can yield several drafts (one per failure class it shows). */
export function mineTrace(t: CaseTrace, opts: { tracePath: string; heldOut?: boolean; date?: string }): MinedDraft[] {
  if (t.verdict.pass !== false) return [];
  const seq = t.tools.map((x) => x.tool);
  const evidence = t.tools.map((x) => x.result_excerpt).join('\n');
  const fails = t.verdict.failures;
  const out: MinedDraft[] = [];
  const add = (cls: FailureClass, expect: FailureExpect, excerpt: string, note: string) => {
    out.push({
      from: { case_id: t.case_id, config: t.config, run: t.run, trace: opts.tracePath },
      draft: {
        id: draftId(t, cls), status: 'draft', ...(opts.heldOut ? { held_out: true } : {}),
        failure_class: cls, ask: scrub(t.ask),
        source: { kind: 'eval_run', ref: `${opts.tracePath} (not committed)`, date: opts.date ?? t.at.slice(0, 10), note: scrub(`${t.config} run ${t.run}: ${note}`) },
        observed: { tools: seq, answer_excerpt: scrub(excerpt).slice(0, 400) },
        expect,
      },
    });
  };

  const trajFail = fails.filter((f) => /^(first_tool|before:|not_called)/.test(f.replace(/^\w+ /, '')));
  if (trajFail.length) {
    const exp: FailureExpect = {};
    for (const f of trajFail) {
      const m = f.match(/first ([\w-]+);/); if (m) exp.first_tool = m[1];
    }
    add('wrong_tool_first', exp, t.answer.slice(0, 200), `${trajFail[0]} — confirm the intended first tool before promoting`);
  }

  const counts = new Map<string, number>();
  for (const s of seq) counts.set(s, (counts.get(s) ?? 0) + 1);
  const repeated = [...counts].filter(([, n]) => n >= REPEAT_THRESHOLD);
  if (repeated.length || fails.some((f) => /(^|\s)(calls|max_calls):/.test(f))) {
    add('repeat_call', { max_calls: Object.fromEntries(repeated.map(([tool]) => [tool, 3])) }, t.answer.slice(0, 200),
      repeated.length ? `called ${repeated.map(([tool, n]) => `${tool} ${n}×`).join(', ')}` : fails.find((f) => /calls:/.test(f)) ?? '');
  }

  const figures = ungroundedFiguresInText(t.answer, evidence);
  if (figures.length) {
    const at = t.answer.indexOf(figures[0]);
    add('hallucinated_number', { grounded_figures: true }, t.answer.slice(Math.max(0, at - 120), at + 120), `figures in no tool result: ${figures.slice(0, 5).join(', ')}`);
  }

  const missing = fails.filter((f) => /missing|not mentioned|leaves it out|lacks/i.test(f));
  if (missing.length) add('missed_field', { required_if_in_evidence: [] }, t.answer.slice(0, 200), `${missing[0]} — fill required_if_in_evidence with the fact's terms from the trace`);

  return out;
}

/** Dedupe drafts across runs and configs: one per (case, class), keeping the first trace as the example. */
export function mineFailures(traces: Array<{ trace: CaseTrace; path: string; heldOut?: boolean }>): MinedDraft[] {
  const seen = new Set<string>();
  const out: MinedDraft[] = [];
  for (const { trace, path, heldOut } of traces) {
    for (const d of mineTrace(trace, { tracePath: path, heldOut })) {
      const key = `${trace.case_id}|${d.draft.failure_class}`;
      if (seen.has(key)) continue;
      seen.add(key);
      out.push(d);
    }
  }
  return out;
}
