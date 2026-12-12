/**
 * Which Ask Mindy turns may keep their tool evidence in the chat trace (quality sample option A, Eric 2026-12-12:
 * "yes store evidence for internal and test accounts only", then "yes extend to free accounts with those safeguards").
 *
 * The privacy page promises business information goes only to vetted no-training providers and is never used to train
 * our own models. Evidence is kept ONLY when all of these hold, checked at write time AND again at sample time:
 *   1. the owner is eligible under EVIDENCE_ALLOWLIST: the internal domain, the listed test accounts, or an account on
 *      the FREE plan at that moment, resolved by the app's own access resolvers (never inferred). Paid, Team,
 *      Enterprise and trial accounts are excluded; an access read that fails is "unknown" and excluded;
 *   2. the turn touched none of the user's own business information (BUSINESS_INFO_TOOLS / BUSINESS_INFO_SOURCES):
 *      such a turn stores no evidence and is never sampled;
 *   3. the turn ran in the caller's OWN workspace (a client workspace or unresolved scope never stores evidence);
 *   4. the evidence is younger than EVIDENCE_RETENTION_DAYS: a scheduled purge deletes it after that, and the sampler
 *      never reads older evidence.
 * Adding Eric's beta/demo list later is a change to EVIDENCE_ALLOWLIST (or its env list), not new code.
 */
import { resolveAccessTriState } from '@/lib/access/resolve-access';
import { resolvePlan } from '@/lib/access/current-plan';
import { resolvePayer } from '@/lib/mcp/payer';

export const EVIDENCE_RETENTION_DAYS = 30;

/** The ONE allowlist source for evidence eligibility. */
export const EVIDENCE_ALLOWLIST = {
  /** Exact email domains of our own staff. */
  internalDomains: ['govcongiants.com'] as readonly string[],
  /** Env var holding exact support test addresses (comma-separated). Eric sets it. */
  testAccountsEnv: 'QUALITY_SAMPLE_TEST_ACCOUNTS',
  /** Accounts on the free plan at the time of the check (Eric 2026-12-12). */
  freePlan: true,
} as const;

/**
 * Tools that read or write the user's own business information, by category. A turn that ran any of them keeps no
 * evidence and is never sampled.
 */
export const BUSINESS_INFO_TOOLS = {
  vault: ['search_my_vault', 'search_my_pursuit_documents', 'find_my_documents'],
  company_profile: ['get_company_profile', 'derive_company_keywords', 'match_company_to_pathways', 'capability_market_match'],
  past_performance: ['save_past_performance'],
  capability_statements_and_documents: ['create_document'],
  proposal_drafting: ['draft_proposal', 'draft_proposal_section', 'build_proposal_structure', 'one_click_proposal', 'export_proposal', 'get_proposal_job', 'extract_compliance_matrix', 'scan_proposal_compliance'],
  referee: ['referee_proposal_compliance'],
  market_watches: ['list_market_schedules', 'schedule_market_search', 'update_market_schedule', 'delete_market_schedule'],
  email_drafts: ['create_email_draft'],
  pipeline_and_crm: ['get_my_pipeline', 'add_contacts_to_crm', 'build_pursuit_dossier', 'evaluate_bid_decision'],
} as const satisfies Record<string, readonly string[]>;

/** Non-tool sources of the user's business information on a turn. */
export const BUSINESS_INFO_SOURCES = ['uploaded_documents', 'connected_files', 'vault_revision', 'private_documents'] as const;
export type BusinessInfoSource = (typeof BUSINESS_INFO_SOURCES)[number];

const TOOL_CATEGORY = new Map<string, string>(Object.entries(BUSINESS_INFO_TOOLS).flatMap(([cat, tools]) => tools.map((t) => [t, cat] as [string, string])));

/** The business-information category a turn touched, or null. */
export function businessInfoTouched(turn: { tools: readonly string[]; sources?: readonly BusinessInfoSource[] }): string | null {
  for (const t of turn.tools) { const cat = TOOL_CATEGORY.get(t); if (cat) return `tool:${cat}:${t}`; }
  const src = turn.sources?.[0];
  return src ? `source:${src}` : null;
}

export type PlanStatus = 'free' | 'paid' | 'unknown';
export type PlanResolver = (email: string) => Promise<PlanStatus>;

/**
 * The app's own resolvers: free only when the tri-state check CONFIRMS no paid/trial access, the payer is the person
 * themselves (a Team/pool seat is never free, and an unresolved payer is unknown, never free), AND the plan reads free.
 * resolvePlan's own team-seat check fails OPEN to free on a payer error, so the payer is read here directly.
 */
export const appPlanResolver: PlanResolver = async (email) => {
  try {
    const tri = await resolveAccessTriState(email);
    if (tri.level === 'unknown') return 'unknown';
    if (tri.level !== 'free') return 'paid'; // paid, lifetime or trial
    const payer = await resolvePayer(email);
    if (payer.kind === 'unavailable') return 'unknown';
    if (payer.kind !== 'personal') return 'paid'; // pool, selection_required, pool_unavailable: an explicit Team seat
    const plan = await resolvePlan(email);
    return plan === 'free' ? 'free' : 'paid'; // team / enterprise
  } catch {
    return 'unknown';
  }
};

export function testAccountsFrom(env: Record<string, string | undefined> = process.env): string[] {
  return (env[EVIDENCE_ALLOWLIST.testAccountsEnv] || '').split(',').map((s) => s.trim().toLowerCase()).filter((s) => /^[^@\s]+@[^@\s]+$/.test(s));
}

export type Eligibility = { eligible: true; basis: 'internal' | 'test' | 'free_plan' } | { eligible: false; reason: 'malformed' | 'paid_plan' | 'plan_unknown' | 'not_listed' };

/** Strict owner check. Internal and test are exact; free plan is resolved, never inferred. */
export async function evidenceEligibility(email: unknown, opts: { plan?: PlanResolver; env?: Record<string, string | undefined> } = {}): Promise<Eligibility> {
  if (typeof email !== 'string') return { eligible: false, reason: 'malformed' };
  const e = email.trim().toLowerCase();
  if (!/^[^@\s]+@[^@\s]+$/.test(e)) return { eligible: false, reason: 'malformed' };
  if (EVIDENCE_ALLOWLIST.internalDomains.includes(e.split('@')[1])) return { eligible: true, basis: 'internal' };
  if (testAccountsFrom(opts.env).includes(e)) return { eligible: true, basis: 'test' };
  if (!EVIDENCE_ALLOWLIST.freePlan) return { eligible: false, reason: 'not_listed' };
  const plan = await (opts.plan ?? appPlanResolver)(e);
  if (plan === 'free') return { eligible: true, basis: 'free_plan' };
  return { eligible: false, reason: plan === 'paid' ? 'paid_plan' : 'plan_unknown' };
}

/** Caps so a trace stays small: at most this many results, each cut to this many characters. */
export const EVIDENCE_MAX_RESULTS = 12;
export const EVIDENCE_MAX_CHARS = 6000;

/** The evidence block stored on an eligible, non-business turn: `<tool>: <result>` per call, capped. */
export function buildEvidence(results: ReadonlyArray<{ tool: string; content: string }>): string[] {
  return results.slice(0, EVIDENCE_MAX_RESULTS).map((r) => `${r.tool}: ${r.content.length > EVIDENCE_MAX_CHARS ? `${r.content.slice(0, EVIDENCE_MAX_CHARS)}… [cut]` : r.content}`);
}

/**
 * The write-time decision, in one place. Returns the trace fields to add (evidence + its basis) or the reason none.
 * The route calls it once per turn, after the answer.
 */
export async function evidenceForTurn(args: {
  email: string;
  tools: readonly string[];
  sources: readonly BusinessInfoSource[];
  /** Whose workspace the turn ran in. Only the caller's own workspace may keep evidence; a client workspace or an unresolved scope never does. */
  actingScopeKind: 'own' | 'client' | 'unavailable';
  results: ReadonlyArray<{ tool: string; content: string }>;
}, opts: { plan?: PlanResolver; env?: Record<string, string | undefined> } = {}): Promise<{ evidence: string[]; evidence_basis: string } | { evidence_skipped: string }> {
  if (args.actingScopeKind !== 'own') return { evidence_skipped: `acting_scope:${args.actingScopeKind}` };
  if (!args.results.length) return { evidence_skipped: 'no_tool_results' };
  const business = businessInfoTouched({ tools: args.tools, sources: args.sources });
  if (business) return { evidence_skipped: `business_info:${business}` };
  const el = await evidenceEligibility(args.email, opts);
  if (!el.eligible) return { evidence_skipped: el.reason };
  return { evidence: buildEvidence(args.results), evidence_basis: el.basis };
}
