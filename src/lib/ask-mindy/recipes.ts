/**
 * Ask Mindy recipes (Ask Mindy Backend Spec, Nov 21 2026, section 5): each kind of question maps to a fixed
 * tool sequence over Mindy's existing MCP tools. This file is the CONTRACT only. It is not wired into the chat
 * route; the orchestrator (orchestrator.ts) runs a recipe through an injected tool executor.
 *
 * Built so far: the three high-priority recipes the spec's build order names first (Where to start,
 * Opportunity deep dive, Profile setup). The other seven are declared (so the classifier can name them and a
 * caller can offer them as a next step) but have no steps yet: a plan for one says `not_implemented`.
 *
 * A step whose tool does not exist yet (the spec's "NEW" tools) has `tool: null` and a `requirement` written
 * for Data Core, which owns the tools. Ask Mindy never rebuilds a Data Core tool.
 */

export type RecipeId =
  | 'where_to_start'
  | 'profile_setup'
  | 'opportunity_deep_dive'
  | 'event_plan'
  | 'buyer_brief'
  | 'teaming_finder'
  | 'sources_sought_response'
  | 'price_check'
  | 'outreach_draft'
  | 'capability_statement'
  | 'general_research';

export const RECIPE_IDS: readonly RecipeId[] = [
  'where_to_start', 'profile_setup', 'opportunity_deep_dive', 'event_plan', 'buyer_brief',
  'teaming_finder', 'sources_sought_response', 'price_check', 'outreach_draft', 'capability_statement', 'general_research',
];

/** What Ask Mindy knows about the company. Every field is optional: absent means UNKNOWN, never guessed. */
export interface AskMindyProfile {
  companyName?: string;
  uei?: string;
  naicsCodes?: string[];
  /** Two-letter state codes the company works in. */
  states?: string[];
  agencies?: string[];
  setAsides?: string[];
  keywords?: string[];
  website?: string;
}

export interface RecipeContext {
  question: string;
  profile: AskMindyProfile;
  /** Identifiers the classifier pulled from the question (solicitation number, notice id, UEI, URL). */
  identifiers?: { solicitation?: string; noticeId?: string; uei?: string; url?: string };
  /** The agency a deliverable is tailored to, when the customer names one (capability statement). */
  targetAgency?: string;
}

/** Results of earlier steps, by step id. `value` is the tool's result as returned. */
export type PriorResults = Readonly<Record<string, { state: 'ok'; value: unknown } | { state: 'unavailable' | 'skipped' | 'missing_tool'; reason: string; unknownFields?: string[] }>>;

/** Args for a step, or why it cannot run from what is known. Never invents a value. */
export type StepArgs = { args: Record<string, unknown> } | { skip: string };

export interface RecipeStep {
  id: string;
  /** MCP tool name, or null when the spec's tool does not exist yet. */
  tool: string | null;
  /** Step ids whose results this step needs. Steps with no unmet needs run in parallel. */
  needs?: string[];
  args?: (ctx: RecipeContext, prior: PriorResults) => StepArgs;
  /** For tool:null steps: the interface Data Core would need to provide. */
  requirement?: string;
  /** For tool:null steps: profile fields only that tool can fill. They stay unknown, never guessed. */
  unknownFields?: string[];
}

export interface Recipe {
  id: RecipeId;
  name: string;
  priority: 'high' | 'medium' | 'low';
  /** Questions from the spec that this recipe answers. */
  examples: string[];
  steps: RecipeStep[];
  /** Answer sections, in order (spec section 8 shape). */
  output: string[];
  /** Recipes worth offering as a next-step button after this one. */
  offerNext?: RecipeId[];
  /** A named, versioned recipe is a product (Eric's Applied Compute note): its version, inputs, bar and limits. */
  version?: string;
  /** What the recipe needs from the customer or the record, and where each comes from. */
  inputs?: Array<{ name: string; required: boolean; from: string }>;
  /** What it will not do, said plainly to the customer. */
  wontDo?: string;
}

const first = <T>(xs: T[] | undefined): T | undefined => (xs && xs.length ? xs[0] : undefined);

/** A short "what they do" phrase for search tools: profile keywords, else the question itself. */
function workPhrase(ctx: RecipeContext): string {
  return ctx.profile.keywords?.length ? ctx.profile.keywords.slice(0, 3).join(' ') : ctx.question;
}

/** First record-like object in a tool result that carries one of these keys. */
function pick(prior: PriorResults, stepId: string, keys: string[]): string | undefined {
  const r = prior[stepId];
  if (!r || r.state !== 'ok') return undefined;
  const seen = new Set<unknown>();
  const walk = (v: unknown, depth: number): string | undefined => {
    if (!v || typeof v !== 'object' || depth > 4 || seen.has(v)) return undefined;
    seen.add(v);
    for (const k of keys) {
      const x = (v as Record<string, unknown>)[k];
      if (typeof x === 'string' && x.trim()) return x.trim();
    }
    for (const x of Array.isArray(v) ? v : Object.values(v)) {
      const found = walk(x, depth + 1);
      if (found) return found;
    }
    return undefined;
  };
  return walk(r.value, 0);
}

const WHERE_TO_START: Recipe = {
  id: 'where_to_start',
  name: 'Where to start (market map)',
  priority: 'high',
  examples: ['What should I go after?', "Where's the money for us?"],
  steps: [
    {
      id: 'open', tool: 'find_opportunities',
      args: (ctx) => ({ args: {
        query: workPhrase(ctx),
        ...(ctx.profile.uei ? { uei: ctx.profile.uei } : {}),
        ...(ctx.profile.states?.length ? { states: ctx.profile.states } : {}),
      } }),
    },
    {
      id: 'expiring', tool: 'get_expiring_contracts',
      args: (ctx) => ctx.profile.naicsCodes?.length
        ? { args: { naics: ctx.profile.naicsCodes.join(','), ...(ctx.profile.states?.length ? { state: ctx.profile.states.join(',') } : {}) } }
        : { skip: 'profile NAICS unknown' },
    },
    {
      id: 'forecasts', tool: 'get_agency_forecasts',
      args: (ctx) => {
        const naics = first(ctx.profile.naicsCodes);
        return naics || ctx.profile.keywords?.length
          ? { args: { ...(naics ? { naics } : { keyword: workPhrase(ctx) }), ...(first(ctx.profile.states) ? { state: first(ctx.profile.states) } : {}) } }
          : { skip: 'profile NAICS and keywords unknown' };
      },
    },
    {
      id: 'buyer_intel', tool: 'get_agency_intel', needs: ['open'],
      args: (ctx, prior) => {
        const agency = first(ctx.profile.agencies) ?? pick(prior, 'open', ['agency', 'department', 'buyer']);
        return agency ? { args: { agency } } : { skip: 'no buyer agency in the profile or the open results' };
      },
    },
    {
      id: 'competitors', tool: 'search_contractors',
      args: (ctx) => {
        const naics = first(ctx.profile.naicsCodes);
        return { args: { ...(naics ? { naics } : { keyword: workPhrase(ctx) }), ...(first(ctx.profile.states) ? { state: first(ctx.profile.states) } : {}), limit: 10 } };
      },
    },
  ],
  output: ['answer', 'top_picks', 'buyer_pain_point', 'who_to_contact', 'next_move'],
  offerNext: ['opportunity_deep_dive', 'buyer_brief', 'teaming_finder'],
};

const OPPORTUNITY_DEEP_DIVE: Recipe = {
  id: 'opportunity_deep_dive',
  name: 'Opportunity deep dive',
  priority: 'high',
  examples: ['Tell me about 36C25027R5412', '(clicks a map pin)'],
  steps: [
    {
      id: 'notice', tool: 'lookup_solicitation',
      args: (ctx) => {
        const q = ctx.identifiers?.noticeId ?? ctx.identifiers?.solicitation;
        return q ? { args: { query: q } } : { args: { query: ctx.question } };
      },
    },
    {
      id: 'documents', tool: 'get_solicitation_documents', needs: ['notice'],
      args: (ctx, prior) => {
        const id = pick(prior, 'notice', ['notice_id', 'noticeId']) ?? ctx.identifiers?.noticeId;
        return id ? { args: { notice_id: id } } : { skip: 'notice id not resolved' };
      },
    },
    {
      id: 'incumbent', tool: 'get_solicitation_incumbent', needs: ['notice'],
      args: (ctx, prior) => {
        const notice_id = pick(prior, 'notice', ['notice_id', 'noticeId']) ?? ctx.identifiers?.noticeId;
        const solicitation_number = pick(prior, 'notice', ['solicitation_number', 'solicitationNumber']) ?? ctx.identifiers?.solicitation;
        return notice_id || solicitation_number
          ? { args: { ...(notice_id ? { notice_id } : {}), ...(solicitation_number ? { solicitation_number } : {}) } }
          : { skip: 'neither notice id nor solicitation number resolved' };
      },
    },
    {
      id: 'customer', tool: 'understand_customer', needs: ['notice'],
      args: (ctx, prior) => {
        const notice_id = pick(prior, 'notice', ['notice_id', 'noticeId']) ?? ctx.identifiers?.noticeId;
        return notice_id ? { args: { notice_id } } : { skip: 'notice id not resolved' };
      },
    },
    {
      // evaluate_bid_decision scores gates/ratings that the answer model fills from the steps above.
      // The orchestrator never invents them, so this step is left to the answer turn.
      id: 'bid_decision', tool: 'evaluate_bid_decision', needs: ['documents', 'incumbent', 'customer'],
      args: () => ({ skip: 'needs gates and ratings from the answer model; not filled by the orchestrator' }),
    },
  ],
  output: ['pursue_or_pass', 'incumbent_and_price_history', 'what_the_buyer_cares_about', 'question_for_contracting_officer', 'next_move'],
  offerNext: ['teaming_finder', 'sources_sought_response', 'outreach_draft'],
};

const PROFILE_SETUP: Recipe = {
  id: 'profile_setup',
  name: 'Profile setup and readiness',
  priority: 'high',
  examples: ["Here's my website", '(a UEI)', '(first login)'],
  steps: [
    {
      id: 'sam', tool: 'lookup_sam_entity',
      args: (ctx) => {
        const uei = ctx.identifiers?.uei ?? ctx.profile.uei;
        if (uei) return { args: { uei } };
        if (ctx.profile.companyName) return { args: { name: ctx.profile.companyName, ...(first(ctx.profile.states) ? { state: first(ctx.profile.states) } : {}) } };
        return { skip: 'no UEI or company name to look up' };
      },
    },
    {
      id: 'sba_profile', tool: null,
      requirement: 'SBA profile lookup (spec section 6, NEW). Input: uei. Output: owner and contacts, capabilities narrative, keywords, past performance, certification types with dates and self-reported vs SBA-certified. Unknown fields returned as null, never empty strings.',
      // Eric, 2026-11-21: not accelerated. Profile Setup uses the verified fields above (SAM entity, award
      // history, derived keywords) and reports these as unknown until the tool exists.
      unknownFields: ['owner', 'sba_capabilities_narrative', 'sba_keywords', 'certification_dates', 'sba_certified_status'],
    },
    {
      id: 'awards', tool: 'get_contractor_award_history', needs: ['sam'],
      args: (ctx, prior) => {
        const uei = ctx.identifiers?.uei ?? ctx.profile.uei ?? pick(prior, 'sam', ['uei', 'ueiSAM']);
        const company = ctx.profile.companyName ?? pick(prior, 'sam', ['legal_business_name', 'legalBusinessName', 'name']);
        return uei || company ? { args: { ...(uei ? { uei } : { company }) } } : { skip: 'company not identified' };
      },
    },
    {
      id: 'keywords', tool: 'derive_company_keywords', needs: ['sam'],
      args: (ctx, prior) => {
        const company = ctx.profile.companyName ?? pick(prior, 'sam', ['legal_business_name', 'legalBusinessName', 'name']);
        const naics = first(ctx.profile.naicsCodes) ?? pick(prior, 'sam', ['primary_naics', 'primaryNaics']);
        return company || naics
          ? { args: { ...(company ? { brand_exclude: company } : {}), ...(naics ? { naics } : {}) } }
          : { skip: 'nothing known to derive keywords from' };
      },
    },
  ],
  output: ['saved_profile', 'readiness_checklist', 'missing_fields', 'next_move'],
  offerNext: ['where_to_start'],
};

/**
 * Capability Statement v1: the first named, versioned recipe (recipes as product). Inputs: UEI (or company name),
 * NAICS codes and a target agency. Output structure = the quality bar, shared with create_document's
 * CAPABILITY STATEMENT rules and graded by gradeCapabilityStatement() below.
 */
const CAPABILITY_STATEMENT: Recipe = {
  id: 'capability_statement',
  name: 'Capability Statement v1',
  version: '1',
  priority: 'high',
  examples: ['Make me a capability statement', 'Write a capability statement for the VA', 'Turn my UEI into a capability statement'],
  inputs: [
    { name: 'uei', required: true, from: 'the question, the saved profile, or lookup_sam_entity by company name' },
    { name: 'naics_codes', required: false, from: 'the SAM registration (primary first), else the saved profile' },
    { name: 'target_agency', required: false, from: 'the question or the saved profile; without it the statement is general, not tailored' },
  ],
  steps: [
    {
      id: 'sam', tool: 'lookup_sam_entity',
      args: (ctx) => {
        const uei = ctx.identifiers?.uei ?? ctx.profile.uei;
        if (uei) return { args: { uei } };
        if (ctx.profile.companyName) return { args: { name: ctx.profile.companyName, ...(first(ctx.profile.states) ? { state: first(ctx.profile.states) } : {}) } };
        return { skip: 'no UEI or company name to look up' };
      },
    },
    {
      id: 'awards', tool: 'get_contractor_award_history', needs: ['sam'],
      args: (ctx, prior) => {
        const uei = ctx.identifiers?.uei ?? ctx.profile.uei ?? pick(prior, 'sam', ['uei', 'ueiSAM']);
        const company = ctx.profile.companyName ?? pick(prior, 'sam', ['legal_business_name', 'legalBusinessName', 'name']);
        return uei || company ? { args: { ...(uei ? { uei } : { company }) } } : { skip: 'company not identified' };
      },
    },
    {
      id: 'keywords', tool: 'derive_company_keywords', needs: ['sam'],
      args: (ctx, prior) => {
        const company = ctx.profile.companyName ?? pick(prior, 'sam', ['legal_business_name', 'legalBusinessName', 'name']);
        const naics = first(ctx.profile.naicsCodes) ?? pick(prior, 'sam', ['primary_naics', 'primaryNaics']);
        return company || naics
          ? { args: { ...(company ? { brand_exclude: company } : {}), ...(naics ? { naics } : {}) } }
          : { skip: 'nothing known to derive keywords from' };
      },
    },
    {
      id: 'agency', tool: 'get_agency_intel',
      args: (ctx) => {
        const agency = ctx.targetAgency ?? first(ctx.profile.agencies);
        return agency ? { args: { agency } } : { skip: 'no target agency: the statement is general, not tailored' };
      },
    },
  ],
  output: ['core_competencies', 'past_performance', 'differentiators', 'company_data', 'point_of_contact'],
  wontDo: 'It will not invent past performance, award values, certifications or eligibility, will not present a certification the SAM record does not show as current, and carries no dates or bid-specific pitch.',
  offerNext: ['outreach_draft', 'where_to_start'],
};

/** The quality bar: exact section headings in order, and their limits (same as create_document's rules). */
export const CAPABILITY_STATEMENT_SECTIONS = ['Core Competencies', 'Past Performance', 'Differentiators', 'Company Data', 'Point of Contact'] as const;

interface CsBlock { type?: string; items?: unknown[]; rows?: unknown[]; columns?: unknown[]; text?: string; cites?: string[]; claim?: string }
interface CsSection { heading?: string; blocks?: CsBlock[] }
export interface CsModel { title?: string; subtitle?: string; kind?: string; sections?: CsSection[] }
export interface CsGrade { pass: boolean; failures: string[] }

const itemCount = (s: CsSection | undefined) => (s?.blocks ?? []).reduce((n, b) => n + (Array.isArray(b.items) ? b.items.length : b.type === 'paragraph' ? 1 : 0), 0);
const itemText = (it: unknown) => (typeof it === 'string' ? it : it && typeof it === 'object' ? String((it as { text?: unknown }).text ?? '') : '');

/**
 * Grade a capability statement run's STRUCTURE against the v1 bar. Content truth is enforced elsewhere (create_document
 * sources and labels, the claim guard); this checks the shape the recipe promises.
 */
export function gradeCapabilityStatement(model: CsModel, opts: { companyName?: string; targetAgency?: string } = {}): CsGrade {
  const f: string[] = [];
  if (model.kind !== 'capability_statement') f.push('kind is not capability_statement');
  if (!/ Capability Statement$/.test(model.title ?? '')) f.push('title is not "<Company> Capability Statement"');
  if (opts.companyName && !(model.title ?? '').toLowerCase().startsWith(opts.companyName.toLowerCase())) f.push('title does not name the company');
  if (!(model.subtitle ?? '').trim()) f.push('no one-line value statement (subtitle)');
  const headings = (model.sections ?? []).map((s) => (s.heading ?? '').trim());
  if (JSON.stringify(headings) !== JSON.stringify(CAPABILITY_STATEMENT_SECTIONS)) f.push(`sections must be exactly ${CAPABILITY_STATEMENT_SECTIONS.join(' / ')} in order (got ${headings.join(' / ') || 'none'})`);
  const sec = (h: string) => (model.sections ?? []).find((s) => (s.heading ?? '').trim() === h);
  if (itemCount(sec('Core Competencies')) > 8) f.push('more than 8 core competencies');
  if (itemCount(sec('Differentiators')) > 5) f.push('more than 5 differentiators');
  const pp = (sec('Past Performance')?.blocks ?? []).find((b) => b.type === 'table');
  if (sec('Past Performance')) {
    if (!pp) f.push('past performance is not a table');
    else {
      const cols = (pp.columns ?? []).map((c) => (typeof c === 'string' ? c : String((c as { label?: unknown; header?: unknown }).label ?? (c as { header?: unknown }).header ?? ''))).map((c) => c.trim());
      if (JSON.stringify(cols) !== JSON.stringify(['Agency', 'Work', 'Value'])) f.push('past performance columns must be Agency | Work | Value');
      if ((pp.rows ?? []).length > 4) f.push('more than 4 past performance rows');
    }
  }
  if (sec('Company Data') && itemCount(sec('Company Data')) === 0) f.push('Company Data is empty');
  for (const b of sec('Company Data')?.blocks ?? []) {
    // Cited when the block cites a source, or (the real DocModel: bullets carry no block cites) every item does.
    const items = (b.items ?? []) as unknown[];
    const itemsCited = items.length > 0 && items.every((it) => !!it && typeof it === 'object' && ((it as { cites?: unknown[] }).cites ?? []).length > 0);
    if (!(b.cites ?? []).length && !itemsCited) f.push('a Company Data block cites no source');
    for (const it of b.items ?? []) if (!/^[^:]{2,40}: \S/.test(itemText(it))) { f.push('Company Data lines must read "Label: value"'); break; }
  }
  const all = JSON.stringify(model);
  if (/How to read this|Executive Summary/i.test(all)) f.push('no "How to read this" or executive summary');
  if (/\b(19|20)\d\d-\d\d-\d\d\b|\b(Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)[a-z]* \d{1,2}, (19|20)\d\d\b/.test(all)) f.push('no dates on a capability statement');
  if (opts.targetAgency) {
    const tailored = [model.subtitle ?? '', ...['Core Competencies', 'Differentiators', 'Past Performance'].map((h) => JSON.stringify(sec(h) ?? {}))].join(' ');
    if (!tailored.toLowerCase().includes(opts.targetAgency.toLowerCase())) f.push(`not tailored to ${opts.targetAgency} (named nowhere in the value statement, competencies, differentiators or past performance)`);
  }
  return { pass: f.length === 0, failures: f };
}

/** Declared, not built yet: the classifier may name them; planning one says not_implemented. */
function declared(id: RecipeId, name: string, priority: Recipe['priority'], examples: string[]): Recipe {
  return { id, name, priority, examples, steps: [], output: [] };
}

export const RECIPES: Readonly<Record<RecipeId, Recipe>> = {
  where_to_start: WHERE_TO_START,
  opportunity_deep_dive: OPPORTUNITY_DEEP_DIVE,
  profile_setup: PROFILE_SETUP,
  event_plan: declared('event_plan', 'Event plan', 'high', ["I'm going to NVSBE", '(an event link)']),
  buyer_brief: declared('buyer_brief', 'Buyer brief', 'high', ['Tell me about the Coast Guard']),
  teaming_finder: declared('teaming_finder', 'Teaming finder', 'medium', ['Who should I team with on this?']),
  sources_sought_response: declared('sources_sought_response', 'Sources sought response', 'medium', ['Help me answer this RFI']),
  price_check: declared('price_check', 'Price check', 'medium', ['What should I charge for a General Clerk II?']),
  outreach_draft: declared('outreach_draft', 'Outreach draft', 'medium', ['Draft an email to the small business office']),
  capability_statement: CAPABILITY_STATEMENT,
  general_research: declared('general_research', 'General research', 'low', ['(anything that fits no recipe)']),
};

export function isImplemented(id: RecipeId): boolean {
  return RECIPES[id].steps.length > 0;
}
