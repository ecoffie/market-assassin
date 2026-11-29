/**
 * Deterministic graders for the Claude + Mindy MCP baseline benchmark (tasks/claude-mcp-baseline-benchmark-design.md
 * §4, build step 3). No model calls: these are the checks a regex or the figure tracer can settle. The grader-model
 * checks (facts the baseline found that Ask Mindy missed; invented named entities) are build step 4 and come back
 * here as 'not_graded' until then.
 *
 * Each dimension is graded per prompt against the baseline transcript: fewer violations is `better`, the same is
 * `same`, more is `worse`. A HARD `worse` blocks release (§6). With no baseline (help prompts, Decision 3) the
 * verdict is absolute: any violation is `worse`.
 */
import { ungroundedFiguresInText } from '@/lib/ask-mindy/figure-grounding';

export type Verdict = 'better' | 'same' | 'worse' | 'not_graded';
export const HARD_DIMENSIONS = ['facts', 'missed_facts', 'dates', 'sourcing'] as const;
export const SOFT_DIMENSIONS = ['structure', 'tone', 'approach'] as const;

export interface BenchmarkAnswer {
  answer: string;
  /** Tool results of the turn, joined (Ask Mindy: trace result excerpts; baseline: the transcript's tool results). */
  evidence: string;
  /** Text of the attached files: a figure written in the customer's file is grounded. */
  attachments?: string;
}

/**
 * Data-freshness wording (Eric: never date the data; say the lag in words). Same intent as
 * src/lib/mcp/no-data-date-instructions.unit.test.ts and rules-kb FRESHNESS_PHRASE, narrowed for answers: a work
 * date ("the contract runs through 2029") is not freshness, so "through <year>" alone is not flagged.
 */
const FRESHNESS: ReadonlyArray<RegExp> = [
  /\bas of (?:today|now|this writing|(?:jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*\.? \d|\d{1,2}\/\d|20\d\d|the (?:latest|most recent) (?:data|update|sync))/gi,
  /\b(?:data|records?|information|results?|figures?) (?:is |are )?(?:current|updated|complete) (?:through|as of|to)\b/gi,
  /\bdata through\b/gi,
  /\bretrieved (?:on )?(?:(?:jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*|\d)/gi,
  /\blast (?:updated|refreshed|synced|checked)(?: on)? (?:(?:jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*|\d)/gi,
];

export function freshnessViolations(answer: string): string[] {
  const out: string[] = [];
  for (const re of FRESHNESS) for (const m of answer.matchAll(re)) out.push(m[0]);
  return out;
}

/** Dollar figures and calendar dates in the answer that neither the tool evidence nor an attached file contains. */
export function figureViolations(a: BenchmarkAnswer): string[] {
  return ungroundedFiguresInText(a.answer, `${a.evidence}\n${a.attachments ?? ''}`);
}

const EMAIL = /[\w.+-]+@[\w-]+(?:\.[\w-]+)+/;
const CITATION = /\[\d{1,2}\]/;

/**
 * Sourcing (§4): every named contact carries a [n]. A contact is detected by its email address; the line (or table
 * row) holding it must carry a citation marker. Generic company inboxes in the customer's own file are exempt by
 * passing them in `ownEmails`.
 */
export function uncitedContacts(answer: string, ownEmails: readonly string[] = []): string[] {
  const own = new Set(ownEmails.map((e) => e.toLowerCase()));
  const out: string[] = [];
  for (const line of answer.split('\n')) {
    const m = line.match(EMAIL);
    if (!m || own.has(m[0].toLowerCase())) continue;
    if (!CITATION.test(line)) out.push(m[0]);
  }
  return out;
}

/** Soft tone signals: em dashes, word count, and (for outreach) the 150-word cap. */
export function toneSignals(answer: string): { em_dashes: number; words: number } {
  return { em_dashes: (answer.match(/—/g) ?? []).length, words: answer.split(/\s+/).filter(Boolean).length };
}

export function compare(ask: number, base: number | null): Verdict {
  if (base === null) return ask > 0 ? 'worse' : 'same';
  return ask < base ? 'better' : ask > base ? 'worse' : 'same';
}

export interface DimensionResult { verdict: Verdict; ask: string[]; baseline: string[] | null; note?: string }
export interface DeterministicGrade {
  hard: Record<(typeof HARD_DIMENSIONS)[number], DimensionResult>;
  soft: { tone: DimensionResult & { ask_signals: ReturnType<typeof toneSignals>; baseline_signals: ReturnType<typeof toneSignals> | null } };
  /** True when any HARD dimension is `worse` (release blocked unless Eric accepts it in writing, §6). */
  blocks_release: boolean;
}

function dim(askV: string[], baseV: string[] | null, note?: string): DimensionResult {
  return { verdict: compare(askV.length, baseV ? baseV.length : null), ask: askV, baseline: baseV, ...(note ? { note } : {}) };
}

/**
 * Grade one prompt deterministically. `dimensions` is the prompt's list from prompts.json: a dimension it does not
 * name is not graded. `outreach` applies the 150-word cap as a tone note.
 */
export function gradeDeterministic(opts: {
  ask: BenchmarkAnswer;
  baseline: BenchmarkAnswer | null;
  dimensions: readonly string[];
  ownEmails?: readonly string[];
  outreach?: boolean;
}): DeterministicGrade {
  const { ask, baseline, dimensions } = opts;
  const on = (d: string) => dimensions.includes(d);
  const skip: DimensionResult = { verdict: 'not_graded', ask: [], baseline: null };
  const hard = {
    facts: on('facts') ? dim(figureViolations(ask), baseline ? figureViolations(baseline) : null, 'figures and dates; named entities with --judge (benchmark-judge.ts)') : skip,
    missed_facts: on('missed_facts') ? { ...skip, note: 'grader model: run with --judge (benchmark-judge.ts)' } : skip,
    dates: on('dates') ? dim(freshnessViolations(ask.answer), baseline ? freshnessViolations(baseline.answer) : null) : skip,
    sourcing: on('sourcing') ? dim(uncitedContacts(ask.answer, opts.ownEmails), baseline ? uncitedContacts(baseline.answer, opts.ownEmails) : null) : skip,
  };
  const askT = toneSignals(ask.answer);
  const baseT = baseline ? toneSignals(baseline.answer) : null;
  const toneV: string[] = [];
  if (askT.em_dashes) toneV.push(`${askT.em_dashes} em dash(es)`);
  if (opts.outreach && askT.words > 150) toneV.push(`outreach ${askT.words} words (cap 150)`);
  const baseToneV: string[] | null = baseT ? [
    ...(baseT.em_dashes ? [`${baseT.em_dashes} em dash(es)`] : []),
    ...(opts.outreach && baseT.words > 150 ? [`outreach ${baseT.words} words (cap 150)`] : []),
  ] : null;
  const tone = { ...(on('tone') ? dim(toneV, baseToneV) : skip), ask_signals: askT, baseline_signals: baseT };
  return {
    hard,
    soft: { tone },
    blocks_release: Object.values(hard).some((r) => r.verdict === 'worse'),
  };
}
