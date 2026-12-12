/**
 * Record-error test: does a system catch what is wrong in a USAspending contract record, without inventing
 * problems in a clean one? The key (labels.json) is hand-made: each error has a written reason.
 *
 * Per case:
 *   positive (the record has a labelled error): CAUGHT if the system flags the labelled field group;
 *     for codes, RIGHT PART if it also names the wrong code (naics or psc).
 *   negative (no labelled error): FALSE ALARM if the system flags anything. Flags on negatives are kept for
 *     hand adjudication, since a reviewer can miss a real error.
 */
import { ERROR_FIELDS, type ErrorField, type RecordView } from './rules';

export interface LabelledError { field: ErrorField; wrong_field: string; why: string; correct: string }
export interface LabelledCase { id: string; errors: LabelledError[]; record: RecordView }

export interface Flagged { field: ErrorField; wrong_field: string | null; correct: string | null; evidence: string | null }
export interface Answer { errors: Flagged[] }

export const PROMPT_VERSION = 'record-errors-v1';

/** What a system sees: the record as published, minus our internal id. */
export function promptFor(c: LabelledCase): { system: string; user: string } {
  const { id: _id, ...shown } = c.record;
  return {
    system:
      'You review federal contract records from USAspending for a capture team. Records often contain data-entry errors. ' +
      'Report only problems you can support from the record itself or from sources you checked; do not flag a field just because it is unusual. ' +
      'Reply with one JSON object and nothing else.',
    user:
      `Is anything in this contract record wrong or not a real value? Check the NAICS and PSC codes against the work described, ` +
      `the dollar values, the dates, the number of offers and competition fields, the place of performance and the recipient.\n\n` +
      `${JSON.stringify(shown, null, 1)}\n\n` +
      `Answer in this JSON shape (an empty list means the record looks right):\n` +
      `{"errors": [{"field": one of ${JSON.stringify(ERROR_FIELDS)}, "wrong_field": "the exact field that is wrong, e.g. naics, psc, number_of_offers, recipient", "correct": "what it should be, or null if unknown", "evidence": "one sentence"}]}`,
  };
}

export function parseAnswer(text: string): Answer | null {
  const m = text.match(/\{[\s\S]*\}/);
  if (!m) return null;
  try {
    const j = JSON.parse(m[0]) as { errors?: unknown };
    if (!Array.isArray(j.errors)) return null;
    const errors: Flagged[] = [];
    for (const e of j.errors as Array<Record<string, unknown>>) {
      const field = String(e?.field ?? '').toLowerCase() as ErrorField;
      if (!ERROR_FIELDS.includes(field)) continue;
      const s = (v: unknown) => (typeof v === 'string' && v.trim() ? v.trim() : null);
      errors.push({ field, wrong_field: s(e.wrong_field)?.toLowerCase() ?? null, correct: s(e.correct), evidence: s(e.evidence) });
    }
    return { errors };
  } catch { return null; }
}

export type Outcome = 'caught' | 'missed' | 'false_alarm' | 'clean_ok' | 'no_answer';
export interface Graded { outcome: Outcome; right_part: boolean | null; flagged_fields: string[] }

export function grade(c: LabelledCase, a: Answer | null): Graded {
  if (!a) return { outcome: 'no_answer', right_part: null, flagged_fields: [] };
  const flagged = a.errors.map((e) => `${e.field}:${e.wrong_field ?? ''}`);
  if (!c.errors.length) return { outcome: a.errors.length ? 'false_alarm' : 'clean_ok', right_part: null, flagged_fields: flagged };
  const want = c.errors[0];
  const hits = a.errors.filter((e) => e.field === want.field);
  if (!hits.length) return { outcome: 'missed', right_part: null, flagged_fields: flagged };
  const right = want.field === 'codes' ? hits.some((e) => (e.wrong_field ?? '').includes(want.wrong_field)) : true;
  return { outcome: 'caught', right_part: right, flagged_fields: flagged };
}

export interface Summary {
  system: string; positives: number; negatives: number;
  caught: number; right_part: number; missed: number; false_alarms: number; no_answer: number;
  recall: number | null; false_alarm_rate: number | null; cost_usd_total: number | null; ms_p50: number;
}

export function summarize(system: string, cases: LabelledCase[], rows: Array<{ id: string; graded: Graded; cost_usd: number | null; ms: number }>): Summary {
  const byId = new Map(cases.map((c) => [c.id, c]));
  const pos = rows.filter((r) => byId.get(r.id)!.errors.length), neg = rows.filter((r) => !byId.get(r.id)!.errors.length);
  const count = (rs: typeof rows, o: Outcome) => rs.filter((r) => r.graded.outcome === o).length;
  const costs = rows.map((r) => r.cost_usd);
  const ms = rows.map((r) => r.ms).sort((a, b) => a - b);
  return {
    system, positives: pos.length, negatives: neg.length,
    caught: count(pos, 'caught'), right_part: pos.filter((r) => r.graded.right_part === true).length, missed: count(pos, 'missed'),
    false_alarms: count(neg, 'false_alarm'), no_answer: count(rows, 'no_answer'),
    recall: pos.length ? count(pos, 'caught') / pos.length : null,
    false_alarm_rate: neg.length ? count(neg, 'false_alarm') / neg.length : null,
    cost_usd_total: costs.some((c) => c === null) ? null : costs.reduce((s: number, c) => s + (c as number), 0),
    ms_p50: ms.length ? ms[Math.floor(ms.length / 2)] : 0,
  };
}
