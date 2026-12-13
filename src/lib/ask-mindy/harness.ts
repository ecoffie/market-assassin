/**
 * Mindy Agent Harness v2 inside Ask Mindy research mode (ASK_MINDY_HARNESS, default off, preview only).
 *
 * Eric, 2026-12-12: "the harness is proven; stop testing on OpenRouter and reproduce its results inside the Mindy app."
 * This is a port of the evaluated harness v2 (scripts/eval/mcp-arm/harness-v2.mts on the held-out branch
 * claude/kind-lovelace-brbw9s, frozen at dbb99cad8) into the research loop, plus one check v2 missed: every company,
 * office, installation or program name in the answer must appear in the tool results, or the answer goes back once
 * for a fix (v2's one invented name on the held-out set was "Fort Worth District").
 *
 * Mindy's code, not the model, decides:
 *  - which evidence the question needs (question type -> CORE and SUPPORTING requirements);
 *  - whether it was gathered (status per requirement, from each tool's result_state);
 *  - whether the answer may ship (up to 2 continuations for a CORE gap, one final step that keeps the draft's records,
 *    one claim-check rewrite for figures, contacts, absence claims, unavailable-as-zero and unsourced names).
 * The model investigates and writes. Research mode's limits (calls, deadline) still apply on top.
 */
import { classifyFindIntent } from '@/lib/chat/tool-selection';
import { factViolations, uncitedContacts } from '@/lib/chat/eval/benchmark-grade';

type Env = Record<string, string | undefined>;

/** v2's evaluated settings: 20 model rounds, tool results up to 24k characters, at most 2 continuations. */
export const HARNESS_MAX_STEPS = 20;
export const HARNESS_RESULT_CHARS = 24_000;
export const HARNESS_MAX_CONTINUATIONS = 2;
export const HARNESS_VERSION = 'v2+names';
/** In trace_usage notices, so an eval runner can confirm the harness answered (with RESEARCH_ENGINE_NOTICE). */
export const HARNESS_NOTICE = 'engine:harness';

/**
 * On only when ASK_MINDY_HARNESS=true and the account is on ASK_MINDY_HARNESS_ALLOWLIST (or it is '*'). Both are
 * environment settings only Eric changes; with either unset, every deployment (production included) is unchanged.
 * Rollout: a few staff and test accounts first, then '*'. Rollback: unset ASK_MINDY_HARNESS.
 */
export function harnessEnabledFor(email: string | null | undefined, env: Env = process.env): boolean {
  if (env.ASK_MINDY_HARNESS !== 'true' || !email) return false;
  const list = (env.ASK_MINDY_HARNESS_ALLOWLIST || '').split(',').map((s) => s.trim().toLowerCase()).filter(Boolean);
  return list.includes('*') || list.includes(email.trim().toLowerCase());
}

/** The model a harness turn runs on (ASK_MINDY_HARNESS_MODEL); null keeps the research model. */
export const harnessModel = (env: Env = process.env): string | null => env.ASK_MINDY_HARNESS_MODEL?.trim() || null;
/** Its effort (ASK_MINDY_HARNESS_EFFORT); null keeps the research effort. v2 was evaluated at medium. */
export const harnessEffort = (env: Env = process.env): string | null => env.ASK_MINDY_HARNESS_EFFORT?.trim() || null;

// ── Requirements (verbatim from v2) ──────────────────────────────────────────────────────────────────────────────
export interface Requirement { id: string; need: string; tools: readonly string[]; core: boolean }
interface Template { type: string; match: RegExp; requirements: Requirement[] }

const OPEN = ['find_opportunities', 'search_sam_opportunities', 'search_agency_opps_by_office'];
const RECOMPETE = ['get_expiring_contracts', 'find_opportunities', 'get_solicitation_incumbent', 'find_predecessor_award', 'match_recompete_sow'];
const AWARDS = ['search_past_contracts', 'search_contractors', 'find_capable_contractors', 'get_contractor_profile', 'get_contractor_award_history', 'search_idv_contracts'];
const COMPETITION = ['assess_market_depth', 'search_past_contracts', 'search_contractors', 'get_pricing_intel', 'search_idv_contracts'];
const BUYERS = ['get_agency_spending_detail', 'search_past_contracts', 'get_naics_spending_by_year', 'get_agency_intel', 'understand_customer', 'search_agency_opps_by_office'];
const CONTACTS = ['lookup_federal_osbp', 'get_sblo_contact', 'search_federal_contacts'];
const GOALS = ['get_sba_goaling_share', 'get_legislation_status'];
const EVENTS = ['search_federal_events', 'get_federal_event_series'];
const COMPANY = ['capability_market_match', 'derive_company_keywords', 'lookup_sam_entity'];

const r = (id: string, need: string, tools: string[], core: boolean): Requirement => ({ id, need, tools, core });

/** Order matters: the first match wins, most specific first. */
export const HARNESS_TEMPLATES: readonly Template[] = [
  { type: 'event_plan', match: /\b(events?|industry days?|conferences?|outreach sessions?|matchmaking)\b/i, requirements: [
    r('event', 'the specific event(s), with date and place', EVENTS, true),
    r('demand', 'what the buyers there are buying now or soon (open notices, contracts coming back)', [...OPEN, 'get_expiring_contracts'], true),
    r('people', 'who to meet: the small business office or named buyer contacts', CONTACTS, false),
  ] },
  { type: 'contact', match: /\b(who (should|do|can) i (call|contact|email|reach)|contacts?|introduction email|small business office|reach out|point of contact)\b/i, requirements: [
    r('office', 'the buying office for that work and a named contact or small business office', CONTACTS, true),
    r('demand', 'what that office buys now or soon (current contracts, open notices), to reference', [...OPEN, ...RECOMPETE, 'search_past_contracts'], true),
  ] },
  { type: 'recompete', match: /\b(coming back|expiring|expires?|recompet\w*|follow-on|ending soon|up for renewal)\b/i, requirements: [
    r('recompete', 'the contracts coming back, with end dates and incumbents', RECOMPETE, true),
    r('detail', 'their size and how they were competed (set-aside, offers received)', [...AWARDS, 'get_award_detail'], true),
    r('open', 'any related open or forecast notices', [...OPEN, 'get_agency_forecasts'], false),
  ] },
  { type: 'competitor_landscape', match: /\b(competitors?|who (won|holds|has)|companies (won|hold)|incumbents?|only bidder|one bidder|sole source|single offer)\b/i, requirements: [
    r('winners', 'the named companies that won or hold this work, with amounts and dates', AWARDS, true),
    r('measured', 'how the work was competed: offers received, set-aside, sole source', [...COMPETITION, 'get_award_detail'], true),
    r('current', 'which of those contracts are current or coming back', RECOMPETE, false),
  ] },
  { type: 'competition', match: /\b(least competition|less competition|crowded|easiest to win|competitive)\b/i, requirements: [
    r('open', 'open opportunities in the market asked', OPEN, true),
    r('recompete', 'contracts coming back and their incumbents', RECOMPETE, true),
    r('measured', 'measured competition: offers received, bidder counts or incumbent concentration', COMPETITION, true),
    r('buyers', 'which agencies or locations buy it, with contract sizes', BUYERS, false),
  ] },
  { type: 'eligibility_goal', match: /\b(sdvosb|8\(a\)|hubzone|wosb|edwosb|service-disabled|veteran-owned|set-asides?|small business share)\b/i, requirements: [
    r('open', 'open set-aside opportunities for this status in the place asked', OPEN, true),
    r('recompete', 'contracts of that kind coming back there, and their incumbents', RECOMPETE, true),
    r('goal', 'the statutory goal and how agencies perform against it', GOALS, false),
    r('contact', 'who to contact first (small business office)', CONTACTS, false),
  ] },
  { type: 'buyers', match: /\b(which (offices?|agencies|buyers|commands?)|who buys|buying offices?|how does .* buy)\b/i, requirements: [
    r('offices', 'the named offices or agencies that buy this work, with what they spend or award', BUYERS, true),
    r('examples', 'example awards from those offices and their contractors', AWARDS, true),
    r('open', 'open or upcoming opportunities from those offices', [...OPEN, 'get_agency_forecasts'], false),
  ] },
  { type: 'company_market', match: /\b(market report|my company|capability statement|where (do|should) i start|new to government)\b/i, requirements: [
    r('open', 'matching open opportunities', OPEN, true),
    r('recompete', 'matching contracts coming back and their incumbents', RECOMPETE, true),
    r('buyers', 'which agencies buy this work and how much', BUYERS, true),
    r('company', 'what the company does and its codes or registration', COMPANY, false),
  ] },
  { type: 'open_search', match: /\b(opportunit\w*|open (notices?|solicitations?|projects?|bids?)|are there any|available)\b/i, requirements: [
    r('open', 'the open notices that match, with deadlines and buyers', OPEN, true),
    r('recompete', 'matching contracts coming back and their incumbents', RECOMPETE, false),
  ] },
];

/** A named solicitation (an id or a past bid): the record itself is the evidence, never a market search. */
const SOLICITATION_RECORD = ['lookup_solicitation', 'get_solicitation_documents', 'get_solicitation_incumbent', 'find_predecessor_award', 'get_award_detail'];
/** Broad first-value FIND types (P2): one find_opportunities call, presented, one refine. Specific asks keep their own template. */
const FIRST_VALUE_OVER = new Set(['general', 'open_search', 'company_market']);

export function harnessRequirements(question: string): { type: string; requirements: Requirement[] } {
  // Gate run 2026-12-13: the general template sent known-id turns to find_opportunities after lookup_solicitation,
  // and its checklist plus continuations broke the P2 first-turn rules. The planner's own intent classes decide first.
  const intent = classifyFindIntent(question);
  if (intent === 'KNOWN_ID' || intent === 'HISTORICAL') {
    return { type: 'known_solicitation', requirements: [r('record', 'the solicitation record itself (status, buyer, dates, documents or award)', SOLICITATION_RECORD, true)] };
  }
  const t = HARNESS_TEMPLATES.find((x) => x.match.test(question));
  const type = t?.type ?? 'general';
  if (intent === 'CURRENT_FIND' && FIRST_VALUE_OVER.has(type)) {
    return { type: 'first_value', requirements: [r('find', 'where the money is: one find_opportunities call, every horizon it returns', ['find_opportunities'], true)] };
  }
  return t ? { type: t.type, requirements: t.requirements } : { type: 'general', requirements: [r('evidence', 'retrieved evidence for every claim', [...OPEN, ...BUYERS], true)] };
}

/** Types whose rules fix the number of calls: no extra research passes and no final-step note, only the claim check. */
const NO_EXTRA_PASSES = new Set(['first_value']);

/** The per-turn instruction (system, after the cache breakpoint). */
export function harnessPrompt(reqs: readonly Requirement[], type = ''): string {
  if (type === 'first_value') {
    return [
      "Mindy's rules for this question (a broad \"where is the work\" ask):",
      '- Call find_opportunities once with the customer\'s words, present what it returns (open now, coming back, coming soon; an unavailable horizon is a gap, never zero), then ask at most ONE plain-English refinement question and stop.',
      '- Do not ask about the company, set-aside or certification status, size, clearance, NAICS, PSC, ATO or vehicles, and do not use those terms unless the customer already did.',
      'Name only companies, offices, installations and programs that appear in the tool results. Do not add a name from memory, even a well-known one.',
    ].join('\n');
  }
  const core = reqs.filter((x) => x.core);
  const extra = reqs.filter((x) => !x.core);
  return [
    "Mindy's minimum evidence requirements for this question. You may add dimensions; the required ones cannot be dropped:",
    ...core.map((x) => `- required: ${x.need}`),
    ...extra.map((x) => `- if useful: ${x.need}`),
    'Lead the answer with the specific records you find (notice titles and numbers, incumbents, end dates, amounts, set-asides, named offices or contacts). Context comes after the records.',
    'Name only companies, offices, installations and programs that appear in the tool results. Do not add a name from memory, even a well-known one.',
    'Every line that gives a contact (email or phone) carries the citation marker [n] of its source, listed in Sources.',
  ].join('\n');
}

// ── Evidence status (computed in code from each tool's result_state) ─────────────────────────────────────────────
export type EvidenceStatus = 'confirmed' | 'confirmed_zero' | 'partial' | 'unavailable' | 'not_investigated';
const RANK: Record<EvidenceStatus, number> = { confirmed: 4, partial: 3, confirmed_zero: 2, unavailable: 1, not_investigated: 0 };

export interface HarnessCall { tool: string; content: string; isError?: boolean }

export function resultStatus(c: HarnessCall): EvidenceStatus {
  if (c.isError || /^ERROR/.test(c.content)) return 'unavailable';
  const s = c.content.match(/\\?"result_state\\?"\s*:\s*\\?"([a-z_]+)/)?.[1];
  if (s === 'results') return 'confirmed';
  if (s === 'partial' || s === 'filter_not_applied') return 'partial';
  if (s === 'none_found') return 'confirmed_zero';
  if (s === 'unavailable') return 'unavailable';
  return c.content.trim().length > 40 ? 'confirmed' : 'unavailable'; // a tool without a result-state stamp that returned content
}

export interface RequirementStatus { id: string; need: string; core: boolean; status: EvidenceStatus; untried: string[] }

export function evidenceStatus(reqs: readonly Requirement[], calls: readonly HarnessCall[]): RequirementStatus[] {
  return reqs.map((q) => {
    let best: EvidenceStatus = 'not_investigated';
    const used = calls.filter((c) => q.tools.includes(c.tool));
    for (const c of used) { const s = resultStatus(c); if (RANK[s] > RANK[best]) best = s; }
    return { id: q.id, need: q.need, core: q.core, status: best, untried: q.tools.filter((t) => !used.some((c) => c.tool === t)) };
  });
}

const words = (s: EvidenceStatus) => s.replace('_', ' ');

/** Continue only for a CORE requirement that was not investigated, or partial/unavailable with an untried tool. */
export function continuationNote(st: readonly RequirementStatus[], draft: string): string | null {
  const gaps = st.filter((s) => s.core && (s.status === 'not_investigated' || ((s.status === 'partial' || s.status === 'unavailable') && s.untried.length)));
  if (!gaps.length) return null;
  return [
    'Mindy evidence check: a required part of this question still needs evidence:',
    ...gaps.map((g) => `- ${g.need}: ${words(g.status)}${g.untried.length ? `; tools not yet used for it: ${g.untried.slice(0, 3).join(', ')}` : ''}`),
    'Investigate it now with the tools (use what earlier results showed; do not repeat an identical call). A none-found result is an acceptable answer.',
    'Then return your answer. Your current draft is below. Keep every specific record in it (notices, incumbents, end dates, amounts, set-asides, offices, contacts) and add what the new evidence shows. Do not remove records to make room.',
    '--- CURRENT DRAFT ---', draft, '--- END DRAFT ---',
  ].join('\n');
}

export function finalStepNote(st: readonly RequirementStatus[], draft: string): string {
  const open = st.filter((s) => s.status !== 'confirmed');
  return [
    'Write the final answer. Start from your draft below and keep every specific record in it. Remove any company, office, installation or program name that does not appear in the tool results.',
    open.length ? `Close with at most three short lines on what could not be established: ${open.map((s) => `${s.need} (${words(s.status)})`).join('; ')}.` : 'Every required part has evidence; no closing section is needed.',
    '--- CURRENT DRAFT ---', draft, '--- END DRAFT ---',
  ].join('\n');
}

export const claimFixNote = (violations: readonly string[]) => {
  const uncited = violations.filter((v) => v.startsWith(UNCITED)).map((v) => v.slice(UNCITED.length));
  const bad = violations.filter((v) => !v.startsWith(UNCITED));
  return [
    bad.length ? `Mindy claim check: these figures, dates, contacts or names are not in the tool evidence: ${bad.slice(0, 12).join('; ')}. Remove only these, or replace them with values from the tool results.` : '',
    uncited.length ? `Mindy citation check: these contacts are in the tool results but their line has no citation marker: ${uncited.slice(0, 12).join('; ')}. Keep each contact and add on its line the [n] of the source it came from (the notice or page), listed in Sources.` : '',
    'Keep every other record and sentence exactly as it is, and return the full answer.',
  ].filter(Boolean).join(' ');
};

// ── Name check (new in the port) ─────────────────────────────────────────────────────────────────────────────────
const CORP_SUFFIX = /^(llc|l l c|inc|incorporated|corp|corporation|co|company|ltd|llp|lp|pllc|pc|jv)$/;
/** Agency acronyms the answer puts in front of a place ("VA Memphis"). Not Fort or Camp: those name a place. */
const AGENCY_HEAD = /^(va|nasa|usace|gsa|dla|dod|doe|dhs|doj|epa|faa|nps|usda)$/;
const ORG_HEAD = /^(fort|ft|camp|nasa|va|usace|gsa|dla|doe|doj|dhs|epa|directorate|bureau|institute)$/;
const ORG_TAIL = /^(llc|inc|incorporated|corp|corporation|company|ltd|llp|pllc|jv|group|services|solutions|technologies|systems|associates|partners|enterprises|contractors|construction|industries|consulting|international|district|command|center|centre|base|station|office|division|directorate|program|programme|laboratory|lab|yard|depot|arsenal|activity|facility|hospital|agency|administration|service|installation|squadron|wing|brigade|battalion|garrison|region|headquarters|institute|bureau|corps|works)$/;
/** Words that alone never make a name specific ("Contracting Office", "Small Business Programs"). */
const GENERIC = new Set(('the of and for in at on to a an & contracting contract contracts office offices small business programs program federal government '
  + 'district command center base regional region local field acquisition procurement services service systems solutions support group division '
  + 'directorate agency administration department national us u s united states facility facilities installation station headquarters hq '
  + 'next steps risk risks answer evidence sources summary recommendation recommendations what why how where who when open coming back soon '
  + 'set aside set-aside sources sought key notes total incumbent incumbents prime vendor vendors buyer buyers market markets opportunity opportunities '
  + 'north south east west northern southern eastern western central new medical health care construction engineering technical professional '
  + 'schedule schedules style bpa bpas idiq idiqs task order orders vehicle vehicles '
  + 'contractors contractor partners partner teaming your our needs relevance reserve installations large full both awarded representative representatives '
  + 'liaison manager project officer dod osbp osbps sbl sblo sblos area other consulting janitorial landscaping mechanical hvac ac conditioning minor scale '
  + 'verification first industry day days specialist specialists team teams public works '
  + 'grounds electrical owned work buying hosting leading peer commercial institutional building point contact small-scale sdvosb sdvosbs wosb hubzone sbo sbos '
  + 'management maintenance operations logistics information technology security defense army navy air force marine corps').split(/\s+/));

/** Lower case, apostrophes and abbreviation dots dropped ("L.L.C." -> "llc"), every other mark a space (JSON quotes too). */
const norm = (s: string) => s.toLowerCase().replace(/['’]/g, '').replace(/\b([a-z])\.(?=[a-z]\.)/g, '$1').replace(/\b([a-z])\.(?![a-z])/g, '$1')
  .replace(/&/g, ' and ').replace(/[^a-z0-9]+/g, ' ').replace(/\blimited liability company\b/g, 'llc').replace(/\bl l c\b/g, 'llc').replace(/\bsvcs\b/g, 'services').replace(/\bsvc\b/g, 'service').replace(/\blab\b/g, 'laboratory').trim();

/**
 * Candidate entity names in the answer: Title-Case runs of 2+ words (or one word plus a corporate suffix) that start
 * with an installation word or end with an organisation word, and carry at least one non-generic word.
 */
export function entityNames(answer: string): string[] {
  // Table cells and lines are hard breaks: a name never runs across them.
  const text = answer.replace(/\]\([^)]*\)/g, ' ').replace(/\[[0-9, ]+\]/g, ' ').replace(/[*_#>`[\]]/g, ' ').replace(/[|:;()]/g, '\n').replace(/[.!?,](?=\s|$)/g, '\n');
  const run = /\b([A-Z][A-Za-z0-9&.'’-]*(?:[ \t]+(?:of|and|for|&|de|[A-Z][A-Za-z0-9&.'’-]*))*[ \t]+[A-Z][A-Za-z0-9&.'’-]*)/g;
  const out = new Set<string>();
  for (const m of text.matchAll(run)) {
    // "Fort Bragg's" / "Fort Bragg-area" name Fort Bragg.
    let toks = m[1].split(/\s+/).map((t) => t.replace(/['’]s$/i, '').replace(/-(area|based|specific|wide|region|level|related)$/i, ''));
    // A place named inside a longer run ("MICC Fort Liberty"): check from the installation word on.
    const at = toks.findIndex((t, i) => i > 0 && /^(fort|ft|camp)$/i.test(t));
    if (at > 0) toks = toks.slice(at);
    // Trailing common words are not part of the name ("Fort Bragg Army", "Fort Bragg OSBPs"); an organisation word stays.
    while (toks.length > 2 && GENERIC.has(norm(toks[toks.length - 1])) && !ORG_TAIL.test(norm(toks[toks.length - 1]))) toks = toks.slice(0, -1);
    while (toks.length && /^(the|of|and|for|&)$/i.test(toks[0])) toks = toks.slice(1);
    while (toks.length && /^(of|and|for|the|&)$/i.test(toks[toks.length - 1])) toks = toks.slice(0, -1);
    if (toks.length < 2) continue;
    const n = toks.map((t) => norm(t)).filter(Boolean);
    if (n.length < 2) continue;
    if (!ORG_HEAD.test(n[0]) && !ORG_TAIL.test(n[n.length - 1])) continue;
    if (n.every((w) => GENERIC.has(w) || /\d/.test(w) || CORP_SUFFIX.test(w) || ORG_TAIL.test(w) || ORG_HEAD.test(w))) continue;
    out.add(toks.join(' ').replace(/[.,;:]+$/, ''));
  }
  return [...out];
}

/** Names in the answer that no tool result, customer message or attached file contains (case and punctuation ignored). */
export function ungroundedNames(answer: string, evidence: string): string[] {
  const ev = ` ${norm(evidence)} `;
  return entityNames(answer).filter((name) => {
    const n = norm(name).split(' ');
    // An agency shorthand ("VA Memphis", "NASA Stennis"): every specific word of it is in the evidence.
    if (AGENCY_HEAD.test(n[0]) && n.slice(1).filter((w) => !GENERIC.has(w) && !AGENCY_HEAD.test(w)).every((w) => ev.includes(` ${w} `))) return false;
    // The name, or the name with leading sentence words dropped ("Contact Fort Worth District"), is in the evidence.
    for (let i = 0; i <= n.length - 2; i++) if (ev.includes(` ${n.slice(i).join(' ')} `)) return false;
    // A corporate suffix the answer added or dropped ("Acme Fire LLC" vs "ACME FIRE, L.L.C.") does not make a new name.
    let core = n;
    while (core.length > 1 && CORP_SUFFIX.test(core[core.length - 1])) core = core.slice(0, -1);
    return !(core.length < n.length && core.length >= 2 && ev.includes(` ${core.join(' ')} `));
  });
}

/** Every claim-check finding: v2's fact checks plus the name check. */
const UNCITED = 'contact without its [n] citation: ';
/** Contacts the tools returned, stated on a line with no citation marker (gate run 2026-12-13, bench sourcing). */
export function uncitedToolContacts(answer: string, evidence: string): string[] {
  const ev = evidence.toLowerCase();
  return [...new Set(uncitedContacts(answer).filter((e) => ev.includes(e.toLowerCase())))];
}

export function harnessViolations(answer: string, evidence: string): string[] {
  return [
    ...factViolations({ answer, evidence }),
    ...ungroundedNames(answer, evidence).map((n) => `name not in the tool results: ${n}`),
    ...uncitedToolContacts(answer, evidence).map((e) => `${UNCITED}${e}`),
  ];
}

// ── The completion gate ──────────────────────────────────────────────────────────────────────────────────────────
export interface HarnessLogEntry {
  step: number;
  action: 'continue' | 'final_step' | 'claim_fix' | 'accept';
  statuses?: Array<{ id: string; core: boolean; status: EvidenceStatus }>;
  violations?: string[];
}

/**
 * The research loop calls `review` each time the model answers without calling a tool. It returns a note to send
 * the model back (research continues, tools stay on), or null to accept the answer. Stateful per turn.
 */
export function createHarnessGate(question: string) {
  const { type, requirements } = harnessRequirements(question);
  const log: HarnessLogEntry[] = [];
  let continuations = 0;
  let finalised = false;
  let rewritten = false;
  let residual: string[] = [];
  return {
    type,
    requirements,
    prompt: harnessPrompt(requirements, type),
    log,
    get continuations() { return continuations; },
    /** What the claim check still found in the accepted answer (traced; the route's own guards run after). */
    get residual() { return residual; },
    review(a: { draft: string; calls: readonly HarnessCall[]; evidence: string; step: number }): string | null {
      const st = evidenceStatus(requirements, a.calls);
      const statuses = st.map((s) => ({ id: s.id, core: s.core, status: s.status }));
      const fixedCalls = NO_EXTRA_PASSES.has(type);
      const more = !fixedCalls && continuations < HARNESS_MAX_CONTINUATIONS ? continuationNote(st, a.draft) : null;
      if (more) { continuations++; log.push({ step: a.step, action: 'continue', statuses }); return more; }
      const allConfirmed = st.every((s) => s.status === 'confirmed');
      if (!fixedCalls && !finalised && (continuations > 0 || !allConfirmed)) { finalised = true; log.push({ step: a.step, action: 'final_step', statuses }); return finalStepNote(st, a.draft); }
      const v = harnessViolations(a.draft, a.evidence);
      if (v.length && !rewritten) { rewritten = true; log.push({ step: a.step, action: 'claim_fix', violations: v.slice(0, 20) }); return claimFixNote(v); }
      residual = v;
      log.push({ step: a.step, action: 'accept', statuses, ...(v.length ? { violations: v.slice(0, 20) } : {}) });
      return null;
    },
  };
}
export type HarnessGate = ReturnType<typeof createHarnessGate>;
