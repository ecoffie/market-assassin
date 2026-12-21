/**
 * Ask Mindy harness v2 for research mode (Eric 2026-12-12: "port harness v2 into Ask Mindy research mode").
 *
 * OFF by default. Runs only when ASK_MINDY_HARNESS=true and the signed-in email is on ASK_MINDY_HARNESS_ALLOWLIST (exact
 * addresses; '*' admits every account, used only by the preview staging arm research-haiku-5.5-harness). In production
 * (VERCEL_ENV === 'production') it also needs ASK_MINDY_HARNESS_PRODUCTION, set only by Eric: allowlist = named accounts
 * only ('*' ignored), all = every account (harnessEnabledFor). A local run with no VERCEL_ENV and the flag set runs it.
 * The model is ASK_MINDY_HARNESS_MODEL (default claude-haiku-5-5). With the flag off, research mode is byte-identical to
 * before (flag-off-identical.unit.test.ts).
 *
 * The controller follows the evaluated v2 loop (scripts/eval/mcp-arm/run.mts, arm harness2):
 *   1. requirements and the depth method are added to the per-turn system part;
 *   2. when the model answers, Mindy checks the evidence in code: an uninvestigated CORE requirement gets a
 *      continuation (at most 2), with the draft carried forward;
 *   3. if a continuation ran, or a requirement is not confirmed, one final step rewrites from the draft;
 *   4. one claim check: figures, dates and contacts not in the evidence (factViolations) PLUS names not in the evidence
 *      (nameViolations, new) go through one claim-fix rewrite.
 */
import { factViolations } from '@/lib/chat/eval/benchmark-grade';
import { CLAUDE_FAST_MODEL } from '@/lib/llm/claude-models';
import { nameViolations } from './names';
import { groundingViolations } from './grounding';
import { dropFalseNameFlags } from './name-filters';
import {
  KEYWORDS_RETRY, dataDateWording, keywordAnswerIssues, keywordsNarrowedByCaller, missingDataCutoff, noneClaimsInListing, roundedFigures, ungroundedVehicles, unsupportedIds,
} from './checks';
import {
  claimFixV2, continuationV2, DEPTH_METHOD, FIRST_VALUE_NUDGE, FIRST_VALUE_RULES, FIRST_VALUE_TOOLS, firstValueStyle, finalStepV2, NO_EXTRA_PASSES, promptRequirementsV2, requirementsForV2, statusV2, UNCITED, type ToolCallEvidence,
} from './requirements';
import { isActionPlan } from './requirements';
import { digestFocus, digestResult, keyRecords, leadsStep, officeLeads, searchArgsMethod } from './digest';
import { LEDGER_MAX, PLAN_JUDGMENT_METHOD, ledgerBlock, ledgerStep, openFitStep, strictHistory, thinRequirements, unopenedLeads, unusedRecords, widenStep, type HarnessFeature } from './features';

export { harnessFeatures, type HarnessFeature } from './features';

export const HARNESS_MAX_CONTINUATIONS = 2;

type Env = Record<string, string | undefined>;

/**
 * Who gets the harness. Off production: ASK_MINDY_HARNESS=true and the account in ASK_MINDY_HARNESS_ALLOWLIST ('*' = any
 * signed-in account, for the preview staging arm). In production a second switch, set only by Eric, is also needed:
 * ASK_MINDY_HARNESS_PRODUCTION=allowlist admits the named accounts only ('*' does not count), and =all admits every
 * account. Any other value, or none, keeps production on the old research path.
 */
export function harnessEnabledFor(email: string | null | undefined, env: Env = process.env): boolean {
  const addr = email?.trim().toLowerCase();
  if (env.ASK_MINDY_HARNESS !== 'true' || !addr) return false;
  const list = (env.ASK_MINDY_HARNESS_ALLOWLIST || '').split(',').map((s) => s.trim().toLowerCase()).filter(Boolean);
  // Exact address only: '*' is the preview wildcard below, never a named account (Gemini 4 Neon review of #3433).
  const named = addr !== '*' && list.includes(addr);
  if (env.VERCEL_ENV === 'production') {
    const stage = (env.ASK_MINDY_HARNESS_PRODUCTION || '').trim().toLowerCase();
    return stage === 'all' || (stage === 'allowlist' && named);
  }
  return list.includes('*') || named;
}

export function harnessModel(env: Env = process.env): string {
  return env.ASK_MINDY_HARNESS_MODEL?.trim() || CLAUDE_FAST_MODEL;
}

export type HarnessLogEntry =
  | { step: 'status'; statuses: Array<{ id: string; core: boolean; status: string }>; continued: boolean }
  | { step: 'final' }
  | { step: 'claim_check'; violations: string[]; rewrite: boolean }
  /** An action-plan arm feature fired (ASK_MINDY_HARNESS_FEATURES; features.ts). */
  | { step: 'feature'; feature: HarnessFeature; detail: string[] };

export interface HarnessController {
  /** Question type matched (for the trace). */
  type: string;
  /** Added to the per-turn system part (after the cache breakpoint). */
  systemAddition: string;
  /**
   * Called when the model returns an answer with no tool call. Returns the next user message (continuation, final step
   * or claim fix), or null to accept the answer.
   */
  onAnswer(answer: string, calls: ToolCallEvidence[]): string | null;
  log: HarnessLogEntry[];
  /** When set, the only tools this turn is offered (first value: find_opportunities). */
  onlyTools?: string[];
  /**
   * When set (feature `digest`), the header the model sees in front of a large tool result (digest.ts), or null to show
   * the result as it is. Presentation only: the raw result stays the evidence.
   */
  digest?(tool: string, content: string): string | null;
}

/**
 * `attachments`: attached file text (grounds figures and names). `context`: the customer's own words and profile
 * (grounds names only: a name the customer asked about, or their own company, is not invented).
 */
/**
 * Every claim-check violation for one answer: what the one claim-fix rewrite is asked to correct. Exported so saved
 * traces can be replayed through it offline (scripts/eval/harness-replay.mts).
 */
export function claimViolations(
  question: string, type: string, answer: string, calls: ToolCallEvidence[],
  opts: { attachments?: string; context?: string; today?: Date } = {},
): string[] {
  // A failed call is never evidence (same rule as runResearchLoop's evidence; Reviewer B nit on #3353).
  const ok = calls.filter((c) => !c.is_error);
  const evidence = ok.map((c) => c.result_excerpt).join('\n');
  const own = `${opts.attachments ?? ''}\n${question}\n${opts.context ?? ''}`;
  return [
    ...factViolations({ answer, evidence, attachments: opts.attachments ?? '' }),
    // Descriptions, titles, reworded notice titles, all-caps emphasis and renamed forts are not invented names (P4d).
    ...dropFalseNameFlags([...nameViolations(answer, `${evidence}\n${own}`), ...groundingViolations(answer, `${evidence}\n${own}`)],
      answer, evidence, `${evidence}\n${own}`),
    ...uncitedToolContacts(answer, evidence, own).map((e) => `${UNCITED}${e}`),
    ...unsupportedIds(answer, evidence, own),
    ...noneClaimsInListing(answer, type, opts.today ?? new Date()),
    ...missingDataCutoff(question, answer, evidence, opts.today ?? new Date()),
    ...ungroundedVehicles(answer, `${evidence}\n${own}`),
    ...dataDateWording(answer),
    ...roundedFigures(answer),
    ...(type === 'keywords' ? keywordAnswerIssues(answer, ok.filter((c) => c.tool === 'derive_company_keywords').map((c) => c.result_excerpt)) : []),
    ...(NO_EXTRA_PASSES.has(type) ? firstValueStyle(answer, question) : []),
  ];
}

const NO_CLOSING = 'Every required part has evidence; no closing section is needed.';

export function createHarness(
  question: string,
  opts: { attachments?: string; context?: string; today?: Date; features?: ReadonlySet<HarnessFeature> } = {},
): HarnessController {
  const base = requirementsForV2(question);
  // Arm features apply to action plans only, so every other question keeps today's harness whatever is switched on.
  const feat = isActionPlan(question) && !NO_EXTRA_PASSES.has(base.type) ? (opts.features ?? new Set<HarnessFeature>()) : new Set<HarnessFeature>();
  const reqs = feat.has('history_strict') ? { ...base, requirements: strictHistory(base.requirements) } : base;
  let widened = false;
  let leadsOpened = false;
  let openFitSent = false;
  let ledgered = false;
  let continuations = 0;
  let finalised = false;
  let rewritten = false;
  let keywordsRetried = false;
  const log: HarnessLogEntry[] = [];
  if (feat.has('history_strict')) log.push({ step: 'feature', feature: 'history_strict', detail: ['history'] });
  if (feat.has('judgment')) log.push({ step: 'feature', feature: 'judgment', detail: ['criteria'] });
  // Read only when a switch that uses it is on (Neon review of #3544).
  const asked = feat.has('digest') || feat.has('search_args') || feat.has('leads') || feat.has('key_records') ? digestFocus(question) : { words: [], states: [], codes: [], places: [] };
  const focus = feat.has('digest') ? asked : null;
  let leadsChecked = false;
  if (feat.has('search_args')) log.push({ step: 'feature', feature: 'search_args', detail: ['method'] });
  return {
    type: reqs.type,
    systemAddition: NO_EXTRA_PASSES.has(reqs.type) ? FIRST_VALUE_RULES : `Research method:\n${DEPTH_METHOD}\n\n${promptRequirementsV2(reqs.requirements)}${feat.has('judgment') ? `\n\n${PLAN_JUDGMENT_METHOD}` : ''}${feat.has('search_args') ? `\n\n${searchArgsMethod(asked)}` : ''}`,
    log,
    ...(NO_EXTRA_PASSES.has(reqs.type) ? { onlyTools: FIRST_VALUE_TOOLS } : {}),
    ...(focus ? {
      digest(tool: string, content: string) {
        const d = digestResult(tool, content, focus);
        if (d) {
          // One log entry per turn; its detail lists each digested result's tool, in order.
          const e = log.find((x): x is Extract<HarnessLogEntry, { step: 'feature' }> => x.step === 'feature' && x.feature === 'digest');
          if (e) e.detail.push(tool); else log.push({ step: 'feature', feature: 'digest', detail: [tool] });
        }
        return d;
      },
    } : {}),
    onAnswer(answer, calls) {
      const st = statusV2(reqs.requirements, calls);
      // Never after the final step (Gemini review of #3355): the turn is being written up, not researched further.
      const fixedCalls = NO_EXTRA_PASSES.has(reqs.type);
      // First value fixes the calls at one find; it is still sent back once if it answered with no find and no question.
      const firstValueGap = fixedCalls && continuations === 0 && !calls.some((c) => c.tool === 'find_opportunities') && !/\?\s*$/.test(answer.trim());
      // Keyword asks (gate r10:R6): a call narrowed to a code the customer never gave is redone once without it.
      const keywordGap = reqs.type === 'keywords' && !keywordsRetried && !finalised
        && keywordsNarrowedByCaller(question, calls.filter((c) => c.tool === 'derive_company_keywords' && !c.is_error).map((c) => c.result_excerpt));
      if (keywordGap) keywordsRetried = true;
      const more = firstValueGap ? FIRST_VALUE_NUDGE
        : keywordGap ? KEYWORDS_RETRY
        // After open_fit the order is fixed (Neon review of #3534): what opening found goes to the final step, not a new search.
        : !fixedCalls && !finalised && !openFitSent && continuations < HARNESS_MAX_CONTINUATIONS ? continuationV2(st, answer) : null;
      log.push({ step: 'status', statuses: st.map((x) => ({ id: x.id, core: x.core, status: x.status })), continued: !!more });
      if (more) { continuations++; return more; }
      // B: a required list search that came back thin is run once more, broader (uses the continuation budget).
      if (feat.has('widen_thin') && !widened && !finalised && continuations < HARNESS_MAX_CONTINUATIONS) {
        widened = true;
        const thin = thinRequirements(reqs.requirements, calls);
        if (thin.length) { continuations++; log.push({ step: 'feature', feature: 'widen_thin', detail: thin.map((x) => x.id) }); return widenStep(thin, answer); }
      }
      // Leads: buying offices this turn's records tie to the customer's place, never searched by code (once, its own budget).
      if (feat.has('leads') && !leadsChecked && !finalised) {
        leadsChecked = true;
        const leads = officeLeads(calls, asked);
        if (leads.length) { log.push({ step: 'feature', feature: 'leads', detail: leads.map((l) => l.office) }); return leadsStep(leads, answer); }
      }
      // D: the records the draft leads with are opened before they are recommended (once, its own budget).
      if (feat.has('open_fit') && !leadsOpened && !finalised) {
        leadsOpened = true;
        const ids = unopenedLeads(answer, calls);
        if (ids.length) { openFitSent = true; log.push({ step: 'feature', feature: 'open_fit', detail: ids }); return openFitStep(ids, answer); }
      }
      const allConfirmed = st.every((x) => x.status === 'confirmed');
      // C: retrieved records the draft never used are accounted for in the write-up (no tool calls).
      // Checked once, then latched, so a ledger can never fire after the claim check has used its one rewrite.
      let ledger: ReturnType<typeof unusedRecords> = [];
      if ((feat.has('ledger') || feat.has('key_records')) && !ledgered && !finalised) {
        ledgered = true;
        // Key records (place and trade fit) come first; the ledger's own picks fill the rest, each record once.
        const key = feat.has('key_records') ? keyRecords(answer, calls, asked) : [];
        if (key.length) log.push({ step: 'feature', feature: 'key_records', detail: key.map((x) => x.id) });
        const rest = feat.has('ledger') ? unusedRecords(answer, calls) : [];
        if (rest.length) log.push({ step: 'feature', feature: 'ledger', detail: rest.map((x) => x.id) });
        const seen = new Set(key.map((x) => x.id.replace(/[-_]/g, '').toUpperCase()));
        ledger = [...key, ...rest.filter((x) => !seen.has(x.id.replace(/[-_]/g, '').toUpperCase()))].slice(0, LEDGER_MAX);
      }
      if (!fixedCalls && !finalised && (continuations > 0 || !allConfirmed)) {
        finalised = true; log.push({ step: 'final' });
        const fin = finalStepV2(st, answer);
        if (!ledger.length) return fin;
        // Function replacements: a tool excerpt with $' or $& must be inserted as written (Neon review of #3534).
        const block = ledgerBlock(ledger);
        return fin
          .replace(NO_CLOSING, () => 'Every required part has evidence.')
          .replace('--- CURRENT DRAFT ---', () => `${block}\n--- CURRENT DRAFT ---`);
      }
      if (ledger.length) { finalised = true; return ledgerStep(ledger, answer); }
      const v = claimViolations(question, reqs.type, answer, calls, opts);
      const rewrite = v.length > 0 && !rewritten;
      log.push({ step: 'claim_check', violations: v.slice(0, 20), rewrite });
      if (rewrite) { rewritten = true; return claimFixV2(v); }
      return null;
    },
  };
}

const EMAILS = /[\w.+-]+@[\w-]+(?:\.[\w-]+)+/g;
const CITATION = /\[\d{1,2}\]/;
/**
 * Contacts the tools returned, on a line with no citation marker (in-app gate run 2026-12-13, bench sourcing). Every
 * email on a line counts, not only the first. An email the customer gave (their file, profile or message) is their
 * own and needs no citation, as in the grader's own-email exemption.
 */
export function uncitedToolContacts(answer: string, evidence: string, customerOwn = ''): string[] {
  const ev = evidence.toLowerCase();
  const own = customerOwn.toLowerCase();
  const out = new Set<string>();
  for (const line of answer.split('\n')) {
    if (CITATION.test(line)) continue;
    for (const m of line.matchAll(EMAILS)) {
      const e = m[0].toLowerCase();
      if (ev.includes(e) && !own.includes(e)) out.add(m[0]);
    }
  }
  return [...out];
}
