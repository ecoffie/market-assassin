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
import { factViolations } from '@/lib/chat/eval/benchmark-grade';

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

export function harnessRequirements(question: string): { type: string; requirements: Requirement[] } {
  const t = HARNESS_TEMPLATES.find((x) => x.match.test(question));
  return t ? { type: t.type, requirements: t.requirements } : { type: 'general', requirements: [r('evidence', 'retrieved evidence for every claim', [...OPEN, ...BUYERS], true)] };
}

/** The per-turn instruction (system, after the cache breakpoint). */
export function harnessPrompt(reqs: readonly Requirement[]): string {
  const core = reqs.filter((x) => x.core);
  const extra = reqs.filter((x) => !x.core);
  return [
    "Mindy's minimum evidence requirements for this question. You may add dimensions; the required ones cannot be dropped:",
    ...core.map((x) => `- required: ${x.need}`),
    ...extra.map((x) => `- if useful: ${x.need}`),
    'Lead the answer with the specific records you find (notice titles and numbers, incumbents, end dates, amounts, set-asides, named offices or contacts). Context comes after the records.',
    'Name only companies, offices, installations and programs that appear in the tool results. Do not add a name from memory, even a well-known one.',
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

export const claimFixNote = (violations: readonly string[]) =>
  `Mindy claim check: these figures, dates, contacts or names are not in the tool evidence: ${violations.slice(0, 12).join('; ')}. Remove only these, or replace them with values from the tool results. Keep every other record and sentence exactly as it is, and return the full answer.`;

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
/**
 * Evidence split into short fields (a line, one JSON object, one JSON value, a table cell), normalised, with the
 * abbreviations SAM and FPDS use in office names spelled out ("ENDIST FT WORTH" -> "engineer district fort worth").
 */
function evidenceFields(evidence: string): string[] {
  return joinJsonLines(evidence)
    .split(/\n|\}\s*,?\s*\{|"\s*[,:]\s*"|\t|\|/)
    .map((f) => ` ${expandOfficeAbbrev(norm(f))} `)
    .filter((f) => f.trim());
}
/**
 * Line breaks inside a balanced {...} become spaces, so a pretty-printed JSON object stays one record. A brace that
 * never closes (prose, a cut-off result) leaves its text as it was.
 */
function joinJsonLines(evidence: string): string {
  let out = '';
  let buf = '';
  let depth = 0;
  let inStr = false;
  for (let i = 0; i < evidence.length; i++) {
    const c = evidence[i];
    if (depth === 0) {
      if (c === '{') { depth = 1; buf = c; inStr = false; } else out += c;
      continue;
    }
    buf += c;
    if (inStr) {
      if (c === '\\') { buf += evidence[++i] ?? ''; } else if (c === '"') inStr = false;
    } else if (c === '"') inStr = true;
    else if (c === '{') depth++;
    else if (c === '}' && --depth === 0) { out += buf.replace(/\s*\n\s*/g, ' '); buf = ''; }
  }
  return out + buf;
}
const expandOfficeAbbrev = (t: string) => t.replace(/\bendist\b/g, 'engineer district').replace(/(?<!\d )\bft\b(?= [a-z])/g, 'fort');
/** Joining words; every other word of the name, office-type words included, must be in the field. */
const ORDER_FREE_SKIP = new Set(['the', 'of', 'and', 'for', 'a', 'an', 'at', 'in', 'on', 'to', 'us', 'u', 's']);
/** Words that make a name an office or installation, where SAM's reordered spelling is the same office. */
const OFFICE_WORD = /^(fort|camp|district|division|office|command|garrison|directorate|squadron|wing|station|depot|arsenal|region|engineer|engineers)$/;
/** Words that make a name a company's, whatever office word it also holds. */
const COMPANY_TAIL = /^(group|services|solutions|technologies|systems|associates|partners|enterprises|contractors|construction|industries|consulting|international)$/;
/** Longest field that counts as one office record: a description paragraph is not a name, even if it holds the words. */
const MAX_FIELD_CHARS = 120;

/**
 * Order-free grounding for an office name: every word of the name (joining words aside) is in ONE short evidence
 * field, in any order. SAM writes "US ARMY ENGINEER DISTRICT FORT WORTH" for what an answer calls "Fort Worth
 * District". Needs two or more words, at least one of them specific, so generic words alone never ground a name.
 */
function groundedOrderFree(name: string, fields: string[]): boolean {
  const words = expandOfficeAbbrev(norm(name)).split(' ').filter((w) => w && !ORDER_FREE_SKIP.has(w));
  // Office names only: "River Stone LLC" and "Stone River LLC" can be different companies, so word order counts there.
  if (!words.some((w) => OFFICE_WORD.test(w)) || words.some((w) => CORP_SUFFIX.test(w) || COMPANY_TAIL.test(w))) return false;
  if (words.length < 2 || words.every((w) => GENERIC.has(w))) return false;
  return fields.some((f) => f.length <= MAX_FIELD_CHARS + 2 && words.every((w) => f.includes(` ${w} `)));
}

/** A place-and-office name written in lower case ("the fort bliss garrison"), which the Title-Case scan cannot see. */
const LOWER_PLACE_OFFICE = /(?<![A-Za-z])((?:fort|camp)\s+[a-z]+(?:\s+[a-z]+)?\s+(?:district|garrison))\b/g;

export function ungroundedNames(answer: string, evidence: string): string[] {
  const ev = ` ${norm(evidence)} `;
  const fields = evidenceFields(evidence);
  const lower = [...answer.matchAll(LOWER_PLACE_OFFICE)].map((m) => m[1]);
  return [...entityNames(answer), ...lower].filter((name) => {
    if (groundedOrderFree(name, fields)) return false;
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

// ── Acronyms, generic offices and people (follow-up to the name check) ────────────────────────────────────────────
// The judge's "invented" list on the saved B/R transcripts was mostly things the Title-Case name check cannot see:
// organisation acronyms ("IMCOM", "DPW", "OSBP"), a generic office presented as a real one ("Fort Bragg Small Business
// Office", "Directorate of Public Works") and people ("John Doe"). Each check below flags only what the evidence
// (tool results, the customer's message, attached files) does not contain.

/** Acronyms that are vocabulary, not a claim about a specific organisation, vehicle or person. */
const ACRONYM_VOCAB = new Set(('naics psc sam uei cage far dfars rfp rfq rfi rfps sow pws idiq bpa bpas gwac gwacs sdvosb vosb wosb edwosb hubzone '
  + 'sb sbs sba 8a fy pop poc pocs co ko cor tbd usd it ai hvac pdf url llc inc us usa dc pm am et est cst pst faq id ids tos '
  + 'na n a tba ok vs eg ie etc aka jv mas sap sat ffp t m cpff tm ceo cfo cto ein duns sbir sttr cmmc fedramp nist pii '
  + 'ndaa gao ig oig fpds usaspending api csv json kpi roi q1 q2 q3 q4 ft afb mil gov hq utc asap tv usb qr crm po pdf ppt xls '
  + 'sblo sblos sbl sbls sbs sdb sdbs ada cac milcon idv idvs sop sops fcl pc ac mb gb kb em cs mat doc docs tam emi cpars ppirs pmp osd ptac apex '
  // Cabinet departments and large federal agencies: naming one is not a specific-office claim.
  + 'dod dos doe doj dot dhs hhs hud doi dol usda va ed epa gsa nasa nsf nih cdc fda faa noaa nps usps opm ssa sec ftc fcc irs dla disa '
  + 'osha fema usace navfac afcec uscg usmc usaf usn cbp uscis ice tsa fbi dea atf bop usms '
  // US state and territory codes.
  + 'al ak az ar ca co ct de fl ga hi id il in ia ks ky la me md ma mi mn ms mo mt ne nv nh nj nm ny nc nd oh ok or pa ri sc sd tn tx ut vt va wa wv wi wy pr gu vi').split(/\s+/));
/** Ordinary words written in capitals for emphasis ("START HERE"), not acronyms. */
const SHOUTED = /^(a|an|and|are|at|be|but|by|can|do|for|from|go|here|how|if|in|is|it|no|not|now|of|on|or|see|so|start|stop|than|that|the|then|this|to|up|we|what|when|where|who|why|will|with|would|yet|you|your|money|must|only|all|new|note|tip|key|step|warning|important|action|next|done|yes|limited|llc|inc|corp|contact|contacts|source|sources|summary|notes|overview|details|detail|results|result|answer|findings|caveat|caveats|steps|budget|award|awards|agency|office|offices|open|closed|active|pending|total|totals|data|method|risks|risk|actions|options|today|update|status|why|faq|tl|dr|bottom|line|first|last|best|top|bid|bids|tips|plan|next|verdict|context)$/;

/** Acronyms (2-7 capitals, digits allowed after the first letter) the answer states that are not in the evidence. */
export function ungroundedAcronyms(answer: string, evidence: string): string[] {
  // Every evidence token, and every run of its hyphen/slash parts ("DOE-OREM" gives doe, orem, doeorem; "RCO-HI-SS-1" gives rcohi).
  const ev = new Set<string>();
  for (const w of evidence.match(/[A-Za-z0-9][A-Za-z0-9&+_/-]*/g) ?? []) {
    const parts = w.toLowerCase().split(/[-_/]+/).map((x) => x.replace(/[&+]/g, '')).filter(Boolean);
    for (let i = 0; i < parts.length; i++) for (let j = i + 1; j <= Math.min(parts.length, i + 3); j++) ev.add(parts.slice(i, j).join(''));
  }
  // Acronyms the evidence writes only as plurals ("OSBPs", "DPWs") ground the singular. Only a capitals run with a
  // lowercase "s" counts, so an ordinary word ("gas") never grounds "GA".
  for (const m of evidence.matchAll(/(?<![\w@.-])([A-Z][A-Z0-9]{1,6})s(?!\w)/g)) ev.add(m[1].toLowerCase());
  const out = new Set<string>();
  const text = answer.replace(/\]\([^)]*\)/g, ' ').replace(/https?:\/\/\S+/g, ' ');
  // An optional lowercase plural ("OSBPs", "DPWs") is part of the match, so a plural never slips past the check.
  for (const m of text.matchAll(/(?<![\w@.-])([A-Z][A-Z0-9]{1,6}(?:[&+-][A-Z0-9]{1,4})?)(s?)\+?(?![\w@]|[-.]\w)/g)) {
    const raw = m[1];
    const plural = m[2] === 's';
    const key = raw.toLowerCase().replace(/[&+-]/g, '');
    if (!/[A-Z].*[A-Z]/.test(raw) || /^\d/.test(key)) continue; // one capital and digits is a code, not an acronym
    if (/\d/.test(raw)) continue; // codes (W912EQ, FY2026, OSHA-30) are ids or figures, checked elsewhere
    if (/^X+$/.test(raw) || SHOUTED.test(key)) continue; // placeholders and emphasis
    if (ACRONYM_VOCAB.has(key) || ev.has(key) || (plural && ev.has(`${key}s`))) continue;
    // A plural or possessive of an acronym in the evidence ("OSBPS").
    if (key.endsWith('s') && ev.has(key.slice(0, -1))) continue;
    out.add(plural ? `${raw}s` : raw);
  }
  return [...out];
}

/** Office types that are generic until a tool result names the specific one. */
const GENERIC_OFFICE = /\b(small[\s-]+business\s+(?:office|programs?\s+office)|office\s+of\s+small(?:\s+and\s+disadvantaged)?[\s-]+business\s+(?:programs|utilization)|directorate\s+of\s+(?:public\s+works|contracting)|department\s+of\s+public\s+works|installation\s+management\s+command|army\s+contracting\s+command|mission\s+and\s+installation\s+contracting\s+command|installation\s+contracting\s+office|network\s+contracting\s+office|regional\s+contracting\s+office)\b/gi;
/** A generic office tied to a specific place or agency in the same phrase: "<Place> Small Business Office", "Small Business Office at <Place>". */
// Numbers are part of a place ("Air Force Plant 42"), so another numbered installation never grounds it.
const TIED = /([A-Z][\w.'’-]*(?:[ \t\u202f]+(?:[A-Z][\w.'’-]*|\d+[A-Z]?)){0,3})[ \t\u202f]*:?[ \t\u202f]*$/; // "Fort Bragg: Small Business Office" too
/** A place or agency word that, alone, names a whole department, not one office ("Army small business office"). */
const AGENCY_ONLY = /^(army|navy|air force|marine corps|army corps(?: of engineers)?|us army(?: corps of engineers)?|usace|va|dod|doe|gsa|dla|nasa|dhs|usda|sba|federal|agency|mindy|i)(?:['’]s)?(?:[ -]wide)?$/i;

/** A service word that can start a full installation name ("Marine Corps Base Camp Lejeune", "Air Force Plant 42"). */
const SERVICE_START = /^(fort|ft|camp|army|navy|air|marine)\b/i;

/** Generic office types the answer presents as a specific office that no evidence names. */
export function ungroundedOffices(answer: string, evidence: string): string[] {
  const records = joinJsonLines(evidence).split(/\n|\}\s*,?\s*\{/).map((r) => ` ${expandOfficeAbbrev(norm(r))} `);
  const out = new Set<string>();
  // Markdown emphasis and links ("**Fort Bragg**", "[Fort Bragg](url)") must not hide the place an office is tied to.
  answer = answer.replace(/\[([^\]]*)\]\([^)]*\)/g, '$1').replace(/[*_`]+/g, '');
  for (const m of answer.matchAll(GENERIC_OFFICE)) {
    const office = m[1];
    const before = answer.slice(Math.max(0, (m.index ?? 0) - 40), m.index ?? 0);
    // The place after the office ends with its sentence ("... at Fort Bragg. Email them"); "Ft." and "U.S." are not an end.
    const after = answer.slice((m.index ?? 0) + office.length, (m.index ?? 0) + office.length + 80)
      .replace(/(?<!\b(?:Ft|St|Mt|Jr|Sr|Dr|U\.S))[.!?](?=\s|$)[\s\S]*$/, '');
    // "the agency's small business office" / "a Directorate of Public Works" is advice about a kind of office, not a claim.
    if (/\b(?:[Tt]he|[Aa]n?|[Ii]ts|[Tt]heir|[Ee]ach|[Aa]ny|[Tt]hat|[Tt]his)\s+(?:[a-z][\w’']*\s+){0,2}$/.test(before) && !/^\s*(?:at|for|of|in|,|–|-)\s+[A-Z]/.test(after)) continue;
    // A letter's salutation ("Dear Small Business Office") addresses a kind of office; it names none.
    if (/\b(?:dear|hello|hi|to|attn:?)[ \t\u202f]*$/i.test(before)) continue;
    // Drop sentence words in front of the place ("Contact Fort Bragg ...", "The Fort Bragg ...") so the place is still checked.
    let tiedBefore = before.match(TIED)?.[1]?.replace(/^(?:dear|hello|hi|to|attn)[ \t\u202f]+/i, '');
    while (tiedBefore && /\s/.test(tiedBefore) && NOT_FIRST.test(tiedBefore.split(/\s+/)[0]) && !SERVICE_START.test(tiedBefore)) tiedBefore = tiedBefore.replace(/^\S+\s+/, '');
    // A lone instruction word ("Contact Small Business Office at Fort Bragg") is no place: read the place after the office.
    if (tiedBefore && !/\s/.test(tiedBefore.trim()) && NOT_FIRST.test(tiedBefore.trim()) && !/^(fort|ft|camp)$/i.test(tiedBefore.trim())) tiedBefore = undefined;
    const place = tiedBefore || after.match(/^[ \t\u202f]*(?:at|for|of|in|,|–|-)[ \t\u202f]+((?:Fort|Ft\.?|Camp|[A-Z][\w.'’-]*)(?:[ \t\u202f]+(?:[A-Z][\w.'’-]*|\d+[A-Z]?\b)){0,5})/)?.[1]?.replace(/[.'’-]+$/, '');
    // An office named only by its type ("the Office of Small Business Programs") makes no claim about which one; tied to a
    // place or agency ("Fort Bragg Small Business Office", "Small Business Office at Fort Bragg") it does.
    // A bare service ("Army", "Air Force") is AGENCY_ONLY; a full installation that starts with one is a place.
    if (!place || place.length < 3 || AGENCY_ONLY.test(place.trim()) || (NOT_FIRST.test(place.split(/\s+/)[0]) && !(SERVICE_START.test(place) && /\s/.test(place.trim())))) continue;
    // The evidence names this office for this place: both inside ONE record (a line, or one object of a JSON array), so a
    // neighbouring record for another installation never grounds it. A possessive ("Fort Bragg's") is the same place.
    const o = norm(office), pl = expandOfficeAbbrev(norm(place.replace(/['’]s$/i, '')));
    // SAM's reordered spelling ("ENGINEER DISTRICT FORT WORTH" for "Fort Worth District") is the same place when the
    // place is an installation or office name: every word of it in that same record, in any order.
    const plWords = pl.split(' ').filter((w) => w && !ORDER_FREE_SKIP.has(w));
    const orderFree = plWords.length >= 2 && plWords.some((w) => OFFICE_WORD.test(w)) && !plWords.some((w) => CORP_SUFFIX.test(w) || COMPANY_TAIL.test(w));
    if (records.some((r) => r.includes(` ${o} `) && (r.includes(` ${pl} `) || (orderFree && plWords.every((w) => r.includes(` ${w} `)))))) continue;
    out.add(tiedBefore ? `${place} ${office}` : `${office} at ${place}`);
  }
  return [...out];
}

/** Words that start a Title-Case run but are not a first name. */
const NOT_FIRST = /^(the|a|an|named|specific|your|our|their|contact|call|email|reach|ask|meet|attend|visit|send|use|check|review|register|small|business|office|army|navy|air|marine|fort|camp|ft|u|us|usa|dept|department|director|deputy|chief|acting|program|contracting|officer|specialist|manager|liaison|mr|ms|mrs|dr|sir|next|key|lead|step|steps|why|what|how|where|who|when|open|coming|total|source|sources|note|notes|phone|tel|website|location|date|time|title|name|role|agency|buyer|vendor|incumbent|prime|award|awards|contract|contracts|event|events|industry|day|monday|tuesday|wednesday|thursday|friday|saturday|sunday|january|february|march|april|may|june|july|august|september|october|november|december)$/i;

/** Common US first names: a contact-line Title-Case pair counts as a person only when it starts with one. */
const FIRST_NAMES = new Set(('james john robert michael mike william bill david dave richard rick joseph joe thomas tom charles chris christopher daniel dan matthew matt '
  + 'anthony tony mark donald don steven steve paul andrew andy joshua kenneth ken kevin brian george timothy tim ronald ron edward ed jason jeffrey jeff ryan '
  + 'jacob gary nicholas nick eric jonathan stephen larry justin scott brandon benjamin ben samuel sam gregory greg frank alexander alex raymond patrick pat '
  + 'jack dennis jerry tyler aaron jose adam henry nathan douglas doug zachary peter pete kyle walter ethan jeremy harold keith christian roger noah gerald carl '
  + 'terry sean austin arthur lawrence jesse dylan bryan joe jordan billy bruce albert willie gabriel logan alan juan wayne roy ralph randy eugene vincent russell '
  + 'elijah louis bobby philip phil johnny mary patricia jennifer linda elizabeth liz barbara susan jessica sarah karen nancy lisa betty margaret sandra ashley '
  + 'kimberly kim emily donna michelle dorothy carol amanda melissa deborah stephanie rebecca sharon laura cynthia kathleen amy shirley angela helen anna brenda '
  + 'pamela nicole emma samantha katherine kate christine debra rachel catherine carolyn janet ruth maria heather diane virginia julie joyce victoria olivia '
  + 'kelly christina lauren joan evelyn judith megan cheryl andrea hannah martha jacqueline frances gloria ann teresa kathryn sara janice jean alice madison doris '
  + 'abigail julia judy grace denise amber marilyn beverly danielle theresa sophia marie diana brittany natalie isabella charlotte rose alexis kayla jane '
  + 'daphne tanya tonya monica wanda yolanda latoya keisha darnell tyrone marcus terrence derrick').split(/\s+/));

/** People named in a contact context ("Contact: John Doe", "John Doe, Small Business Specialist") who are in no evidence. */
/** First and last name together in normalised evidence: "first [middle] last", or "last first [middle]" as contact records list them. */
function personInEvidence(first: string, last: string, ev: string): boolean {
  return new RegExp(` ${first} (?:\\S+ )?${last} `).test(ev) || ev.includes(` ${last} ${first} `);
}

export function ungroundedPeople(answer: string, evidence: string): string[] {
  const ev = ` ${norm(evidence)} `;
  const out = new Set<string>();
  // Markdown emphasis and links ("John **Doe**", "[John Doe](mailto:...)") must not split a name.
  answer = answer.replace(/\[([^\]]*)\]\([^)]*\)/g, '$1').replace(/[*_`]+/g, '');
  // A lookahead so candidates overlap: "Contact John Doe" must still try "John Doe" after "Contact John" fails.
  const person = /\b(?=([A-Z][a-z]+(?:\s+[A-Z]\.?)?\s+(?:[A-Z][a-z]+(?:-[A-Z][a-z]+)?|[A-Z]'[A-Z][a-z]+|Mc[A-Z][a-z]+))\b)/g;
  for (const line of answer.split(/\n/)) {
    if (!/(@|\(\d{3}\)|\d{3}[-.]\d{3}[-.]\d{4}|\bcontact\b|\bcall\b|\breach out\b|\bwrite to\b|\bpoc\b|\bspecialist\b|\bdirector\b|\bofficer\b|\bliaison\b|\bmanager\b|\bchief\b|\bmeet\b|\bask for\b|\bemail\b)/i.test(line)) continue;
    // A full three-part name ("John Michael Smith") that the evidence holds as one person covers its own words, so the
    // overlapping pairs inside it ("Michael Smith") are not checked as separate people.
    const covered: Array<[number, number]> = [];
    for (const t of line.matchAll(/\b(?=(([A-Z][a-z]+)\s+([A-Z][a-z]+)\s+([A-Z][a-z]+(?:-[A-Z][a-z]+)?))\b)/g)) {
      if (!FIRST_NAMES.has(t[2].toLowerCase())) continue;
      const [f, mid, l] = [t[2], t[3], t[4]].map((w) => norm(w));
      const span: [number, number] = [t.index ?? 0, (t.index ?? 0) + t[1].length];
      if (personInEvidence(f, l, ev) || ev.includes(` ${l} ${f} ${mid} `)) { covered.push(span); continue; }
      // An unsupported full name is checked whole ("John Quincy Smith" is not grounded by "John Quincy Jones").
      if (NOT_FIRST.test(t[4]) || NOT_FIRST.test(t[3]) || GENERIC.has(l) || ORG_TAIL.test(l)) continue;
      out.add(t[1]);
      covered.push(span);
    }
    for (const m of line.matchAll(person)) {
      if (covered.some(([a, b]) => (m.index ?? 0) >= a && (m.index ?? 0) < b)) continue;
      const name = m[1];
      const parts = name.split(/\s+/);
      if (!FIRST_NAMES.has(parts[0].toLowerCase()) || NOT_FIRST.test(parts[0]) || NOT_FIRST.test(parts[parts.length - 1]) || GENERIC.has(norm(parts[parts.length - 1])) || ORG_TAIL.test(norm(parts[parts.length - 1]))) continue;
      const n = norm(name).split(' ').filter((w) => w.length > 1);
      // The person is in the evidence as one name: first and last together (a middle name or initial may differ),
      // or "Last, First" as contact records list them. Names from two different records never combine.
      // The whole surname counts: "Doe-Smith" is not "Smith" with a middle name "Doe".
      const last = norm(parts[parts.length - 1]);
      if (ev.includes(` ${n.join(' ')} `) || (n.length >= 2 && personInEvidence(norm(parts[0]), last, ev))) continue;
      out.add(name);
    }
  }
  return [...out];
}

/** Every claim-check finding: v2's fact checks plus the name check. */
export function harnessViolations(answer: string, evidence: string): string[] {
  return [
    ...factViolations({ answer, evidence }),
    ...ungroundedNames(answer, evidence).map((n) => `name not in the tool results: ${n}`),
    ...ungroundedOffices(answer, evidence).map((n) => `office not named in the tool results: ${n}`),
    ...ungroundedAcronyms(answer, evidence).map((n) => `acronym not in the tool results: ${n}`),
    ...ungroundedPeople(answer, evidence).map((n) => `person not in the tool results: ${n}`),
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
    prompt: harnessPrompt(requirements),
    log,
    get continuations() { return continuations; },
    /** What the claim check still found in the accepted answer (traced; the route's own guards run after). */
    get residual() { return residual; },
    review(a: { draft: string; calls: readonly HarnessCall[]; evidence: string; step: number }): string | null {
      const st = evidenceStatus(requirements, a.calls);
      const statuses = st.map((s) => ({ id: s.id, core: s.core, status: s.status }));
      const more = continuations < HARNESS_MAX_CONTINUATIONS ? continuationNote(st, a.draft) : null;
      if (more) { continuations++; log.push({ step: a.step, action: 'continue', statuses }); return more; }
      const allConfirmed = st.every((s) => s.status === 'confirmed');
      if (!finalised && (continuations > 0 || !allConfirmed)) { finalised = true; log.push({ step: a.step, action: 'final_step', statuses }); return finalStepNote(st, a.draft); }
      const v = harnessViolations(a.draft, a.evidence);
      if (v.length && !rewritten) { rewritten = true; log.push({ step: a.step, action: 'claim_fix', violations: v.slice(0, 20) }); return claimFixNote(v); }
      residual = v;
      log.push({ step: a.step, action: 'accept', statuses, ...(v.length ? { violations: v.slice(0, 20) } : {}) });
      return null;
    },
  };
}
export type HarnessGate = ReturnType<typeof createHarnessGate>;
