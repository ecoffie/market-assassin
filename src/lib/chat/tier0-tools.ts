/**
 * Mindy Chat v2 — Tier-0 (PRIVATE) chat tools.
 *
 * Tier 0 = the crown jewels: the caller's OWN pipeline + Vault (CPARS,
 * references, clearances, contract values, teaming). See
 * tasks/PRD-mindy-chat-data-core.md §5a.
 *
 * ISOLATION CONTRACT (the whole point of this file):
 *   - `email` is bound ONCE, from the authenticated session, when the toolset is
 *     constructed. It is a CLOSURE variable, NOT a tool parameter.
 *   - The JSON Schema handed to the model exposes ZERO email/user/workspace
 *     argument. The model literally cannot ask for another user's data — there is
 *     no field to put it in.
 *   - Every query filters `.eq('user_email', email)` with that bound value.
 *   - Empty result => an honest "you have none" payload. Never fabricate (Rule #1);
 *     the fabrication guard is enforced by returning explicit `count: 0` + `items: []`
 *     so the model has nothing to embellish.
 *
 * This module has NO knowledge of HTTP, the request, or the model. It is a pure
 * data layer so it can be unit-tested with a stub Supabase client, and so the
 * isolation guarantee is auditable in one place.
 */

import { loadVaultContext, ALL_VAULT_SECTIONS } from '@/lib/proposal/loaders';
import { vaultEmailFor, WORKSPACE_UNCONFIRMED_NOTE, type ChatActingScope } from '@/lib/chat/chat-acting-scope';
import { matchRequirementsToEvidence } from '@/lib/proposal/evidence-match';
import { parseRetrieveArgs, retrieveVault, RETRIEVAL_POOL_LIMITS, type VaultRetrievalDeps } from './vault-retrieval';
import { selectPursuitDocExcerpts, type PursuitDocText } from '@/lib/proposal/pursuit-doc-excerpts';
import { visiblePipelineRows, pipelineCounts, type PipelineCounts, type PipelineVisibilityRow } from '@/lib/pipeline/visibility';

/** Production retrieval deps: the shared loader (all sections) + the shared hybrid matcher. */
const defaultVaultDeps: VaultRetrievalDeps = {
  loadVault: (email) => loadVaultContext(email, 'exec_summary', { sections: ALL_VAULT_SECTIONS, limits: RETRIEVAL_POOL_LIMITS }),
  matchEvidence: async (email, query) => {
    // useRerank:false keeps this a retrieval step (no LLM call). One "requirement" = the question.
    const [res] = await matchRequirementsToEvidence(email, [{ id: 'q', requirement: query }], { useRerank: false, topN: 12 });
    return res?.evidence ?? [];
  },
};

// The subset of the Supabase client surface these tools use. Kept structural so
// tests can pass a stub without importing the real client.
type Tier0Result = { data: unknown[] | null; error: { message?: string } | null; count?: number | null };
/** The query surface Tier-0 tools use (a structural slice of the Supabase builder). */
export interface Tier0Query extends PromiseLike<Tier0Result> {
  eq(col: string, val: string): Tier0Query;
  order(col: string, opts: { ascending: boolean; nullsFirst?: boolean }): Tier0Query;
  limit(n: number): PromiseLike<Tier0Result>;
  range(from: number, to: number): PromiseLike<Tier0Result>;
}
export interface Tier0Db {
  from(table: string): { select(cols: string, opts?: { count?: 'exact' }): Tier0Query };
}

// OpenAI/Groq-compatible tool (function) definitions. NOTE: `parameters` never
// contains an email/user field — caller identity is server-side only.
export const TIER0_TOOL_DEFS = [
  {
    type: 'function' as const,
    function: {
      name: 'get_my_pipeline',
      description:
        "Return the signed-in user's OWN tracked pursuits (their pipeline). Call this whenever they ask about their pipeline, their pursuits, their deadlines, what they're bidding/tracking, or 'which of mine is due first'. Returns their real rows only. Each item carries pursuit_id and notice_id; pass notice_id to the solicitation tools (lookup_solicitation, get_solicitation_documents, get_solicitation_incumbent) when the user asks about one of their pursuits. notice_id is null when the pursuit has no SAM notice.",
      parameters: {
        type: 'object',
        properties: {
          stage: {
            type: 'string',
            enum: ['tracking', 'pursuing', 'bidding', 'submitted', 'won', 'lost'],
            description: 'Optional: only return pursuits in this stage.',
          },
        },
        required: [],
        additionalProperties: false,
      },
    },
  },
  {
    type: 'function' as const,
    function: {
      name: 'search_my_vault',
      description:
        "Retrieve records from the signed-in user's OWN Vault (company identity, past performance/CPARS, capability library, team and key personnel) that are relevant to the question. Pass `query` with what the user is asking about in their words (e.g. 'DLA spare parts', 'cybersecurity past performance', 'who is cleared'); only the matching records come back. Without `query` you get an overview (identity summary, counts and titles), not full records. If nothing matches, say so; never substitute unrelated records.",
      parameters: {
        type: 'object',
        properties: {
          query: {
            type: 'string',
            description: "What the user is asking about, in their words. Used to pick the relevant Vault records.",
          },
          sections: {
            type: 'array',
            items: { type: 'string', enum: ['past_performance', 'capabilities', 'team'] },
            description: 'Optional: only these record sections.',
          },
        },
        required: [],
        additionalProperties: false,
      },
    },
  },
  {
    type: 'function' as const,
    function: {
      name: 'search_my_pursuit_documents',
      description:
        "Read the stored documents of ONE of the user's tracked pursuits (the RFP, SOW/PWS, Q&A, amendments, instructions, evaluation factors, and files they uploaded) and return the passages relevant to their question — never whole files. Identify the pursuit by its pursuit_id (from get_my_pipeline) or by words from its title as the user said them. Use when they ask what a pursuit's documents say (page limits, evaluation criteria, due dates, required certifications, a clause). Quote only what is returned; if no passage matches, say so. If several pursuits match, ask which one.",
      parameters: {
        type: 'object',
        properties: {
          pursuit: { type: 'string', description: "The pursuit_id from get_my_pipeline, or words from the pursuit's title (e.g. 'Fort Bragg janitorial')." },
          question: { type: 'string', description: "The user's question, in their words (used to pick relevant passages)." },
        },
        required: ['pursuit', 'question'],
        additionalProperties: false,
      },
    },
  },
];

/**
 * Reads a pursuit's stored documents for Ask Mindy. Built by the chat route with the
 * service-role client, the request (for x-active-workspace) and the VERIFIED email:
 * `authorize` MUST be authorizePursuitDocumentRead (owner, an authorized coach, or an explicit member whose pursuit
 * author is a real member; never workspace_id alone; unknown -> 'error'); `load` runs only after it allows.
 */
export interface PursuitDocsReader {
  authorize(pipelineId: string): Promise<{ ok: true } | { ok: false; reason: 'not_found' | 'error' }>;
  /** `truncated`: more documents exist than were read (the load is capped); the answer must say it is PARTIAL. */
  load(pipelineId: string): Promise<{ data: PursuitDocText[] | null; error: { message?: string } | null; truncated?: boolean }>;
}

export interface Tier0Options {
  /** Present only when the chat route can read pursuit documents. */
  pursuitDocs?: PursuitDocsReader;
  /** True only when the caller passed the same strong authentication the Vault routes require. */
  strongAuth?: boolean;
}

export const TIER0_TOOL_NAMES = new Set(TIER0_TOOL_DEFS.map((t) => t.function.name));

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const PIPELINE_STAGES = new Set(['tracking', 'pursuing', 'bidding', 'submitted', 'won', 'lost']);

/** Items returned to the model (deadline-first). The total is counted separately and never capped. */
export const PIPELINE_ITEM_CAP = 25;
/**
 * #3240: PostgREST returns at most 1,000 rows per response, whatever `.limit()` asks for, so the scan pages with
 * `.range()` in windows well under that cap, ordered by deadline then id so pages do not overlap or skip.
 */
export const PIPELINE_PAGE_SIZE = 500;
/** Rows in scope read for the visibility rule + counts. Rows past it leave the counts unknown (null), never a floor. */
export const PIPELINE_SCAN_CAP = 5000;

/**
 * Pure. total / showing / stage_counts / active_total / completed_total for get_my_pipeline.
 * Unknown is never zero: a failed or missing count leaves total null unless the item list itself was not capped.
 */
export function pipelineTotals(shown: number, counts: PipelineCounts | null, scopeKind: 'own' | 'client' = 'own'): Record<string, unknown> {
  // Own scope reads only the user's own rows; the Pipeline page also shows team-workspace pursuits. Say so on every
  // count, so a lower number is never presented as the page's total (Agent 4, 2026-11-28).
  const whose = scopeKind === 'client' ? "This client workspace's pursuits" : 'Your own pursuits';
  const gap = scopeKind === 'client' ? '' : ' Team-workspace pursuits, if you have any, are counted only on the Pipeline page.';
  if (!counts) {
    return {
      total: null, showing: shown, truncated: null, stage_counts: null, active_total: null, completed_total: null,
      count_note: `${whose}: showing ${shown} (soonest deadlines first). The total and stage breakdown could not be counted — do not state a total or per-stage counts; point to the Pipeline page for them.`,
    };
  }
  return {
    total: counts.total,
    showing: shown,
    truncated: counts.total > shown,
    stage_counts: counts.stage_counts,
    active_total: counts.active_total,
    completed_total: counts.completed_total,
    count_note: counts.total > shown
      ? `${whose}: showing ${shown} of ${counts.total} (soonest deadlines first; ${counts.active_total} active, ${counts.completed_total} completed), counted the way the Pipeline page counts (duplicates and archived pursuits excluded).${gap} Use total, stage_counts, active_total and completed_total — never the number of items.`
      : `${whose}: all ${counts.total} are listed (${counts.active_total} active, ${counts.completed_total} completed; duplicates and archived pursuits excluded, as on the Pipeline page).${gap}`,
  };
}

interface PipelineRow extends PipelineVisibilityRow {
  title?: string;
  agency?: string;
  stage?: string;
  response_deadline?: string | null;
  value_estimate?: string | null;
  naics_code?: string | null;
  set_aside?: string | null;
  priority?: string | null;
  next_action?: string | null;
}

/**
 * Build a Tier-0 toolset bound to ONE authenticated email. The returned
 * `execute(name, args)` runs the named tool; `args` is whatever the model
 * supplied and is treated as UNTRUSTED — only whitelisted, validated fields are
 * ever used, and NEVER an identity field.
 */
export function makeTier0Tools(
  db: Tier0Db,
  emailOrScope: string | ChatActingScope,
  vaultDeps: VaultRetrievalDeps = defaultVaultDeps,
  options: Tier0Options = {},
) {
  // Closure — the model cannot reach or override any of this. A plain email is the
  // caller's own scope (unchanged behaviour). A coach acting in an authorized client
  // workspace gets that client's rows ONLY (see chat-acting-scope.ts).
  const scope: ChatActingScope =
    typeof emailOrScope === 'string' ? { kind: 'own', email: emailOrScope } : emailOrScope;
  const boundEmail = scope.email;
  const workspaceNote = scope.kind === 'client' ? { workspace: 'client' as const } : {};
  const unavailable = { ok: false, error: 'workspace_unavailable', count: 0, items: [],
    note: WORKSPACE_UNCONFIRMED_NOTE };

  async function getMyPipeline(args: { stage?: unknown }): Promise<Record<string, unknown>> {
    // Validate the ONLY model-supplied field. Anything unexpected is ignored.
    const stage =
      typeof args?.stage === 'string' && PIPELINE_STAGES.has(args.stage) ? args.stage : null;

    // The page's visibility fields come along so the SAME rule (src/lib/pipeline/visibility.ts) decides what counts.
    const cols =
      'id, notice_id, owner_email, user_email, created_at, is_archived, title, agency, stage, response_deadline, value_estimate, naics_code, set_aside, priority, next_action';
    if (scope.kind === 'unavailable') return unavailable;
    // Scope unchanged: client workspace = that workspace's pursuits (pipeline GET's asClient branch); otherwise the
    // signed-in user's own rows. (The page also ORs in team-workspace rows; widening that here is an access review.)
    const page = (from: number) => {
      const q = scope.kind === 'client'
        ? db.from('user_pipeline').select(cols, { count: 'exact' }).eq('workspace_id', scope.workspaceId)
        : db.from('user_pipeline').select(cols, { count: 'exact' }).eq('user_email', boundEmail);
      return q.order('response_deadline', { ascending: true, nullsFirst: false }).order('id', { ascending: true })
        .range(from, from + PIPELINE_PAGE_SIZE - 1);
    };
    // All rows in scope (archived included): the page de-dupes BEFORE hiding archived rows, so de-dupe must see the
    // complete set. Paged (#3240); a failed page fails the tool rather than returning a partial list.
    const all: PipelineRow[] = [];
    const seenIds = new Set<string>();
    let exactCount: number | null = null;
    let lastPageShort = false;
    for (let from = 0; from < PIPELINE_SCAN_CAP; from += PIPELINE_PAGE_SIZE) {
      const { data, error, count } = await page(from);
      if (error) {
        return { ok: false, error: 'pipeline_unavailable', count: 0, items: [], ...workspaceNote };
      }
      if (typeof count === 'number') exactCount = count;
      const rowsOnPage = (data || []) as PipelineRow[];
      for (const r of rowsOnPage) {
        // A row that moved between pages while paging is counted once.
        const id = typeof r.id === 'string' ? r.id : null;
        if (id && seenIds.has(id)) continue;
        if (id) seenIds.add(id);
        all.push(r);
      }
      if (rowsOnPage.length < PIPELINE_PAGE_SIZE || (exactCount !== null && all.length >= exactCount)) {
        lastPageShort = true;
        break;
      }
    }
    // Complete only when every row in scope was read: the exact count when PostgREST gives it, else a short last page.
    const complete = exactCount !== null ? all.length >= exactCount : lastPageShort;
    const visible = visiblePipelineRows(all);
    const inStage = stage ? visible.filter((r) => r.stage === stage) : visible;
    // Soonest deadline first, nulls last (the de-dupe keeps first-seen order; re-sort to be exact).
    const sorted = [...inStage].sort((a, b) => {
      const da = a.response_deadline ? Date.parse(a.response_deadline) : Number.POSITIVE_INFINITY;
      const dbb = b.response_deadline ? Date.parse(b.response_deadline) : Number.POSITIVE_INFINITY;
      return da - dbb;
    });
    const rows = sorted.slice(0, PIPELINE_ITEM_CAP);
    // Rows may exist past what was read: counts are then unknown (null), never a floor read as a total.
    const totals = pipelineTotals(rows.length, complete ? pipelineCounts(inStage) : null, scope.kind === 'client' ? 'client' : 'own');
    if (rows.length === 0) {
      return {
        ok: true,
        count: 0,
        ...totals,
        items: [],
        note: scope.kind === 'client'
          ? (stage ? `This client workspace has no pursuits in the "${stage}" stage.` : 'This client workspace has no pursuits yet.')
          : stage
            // Own scope reads only rows saved under the user's own email (team-workspace rows
            // are not searched here), so the note must not claim the user has nothing.
            ? `No pursuits in the "${stage}" stage are saved under your own account. Team-workspace pursuits aren't searched here.`
            : "No pursuits are saved under your own account. Team-workspace pursuits aren't searched here.",
        ...workspaceNote,
      };
    }
    return {
      ok: true,
      ...workspaceNote,
      count: rows.length,
      ...totals,
      items: rows.map((r) => ({
        // pursuit_id (user_pipeline.id) is the handle Proposal AI opens a pursuit by;
        // notice_id is the SAM id the solicitation tools take (lookup_solicitation,
        // get_solicitation_documents, get_solicitation_incumbent). Both are already on
        // the row; exposing them lets the model chain from "my pursuit" to its notice
        // instead of asking the user to retype the number. notice_id is null for a
        // pursuit saved without a SAM notice; never guess one.
        pursuit_id: r.id ?? null,
        notice_id: r.notice_id ?? null,
        title: r.title ?? null,
        agency: r.agency ?? null,
        stage: r.stage ?? null,
        deadline: r.response_deadline ?? null,
        value: r.value_estimate ?? null,
        naics: r.naics_code ?? null,
        set_aside: r.set_aside ?? null,
        priority: r.priority ?? null,
        next_action: r.next_action ?? null,
      })),
    };
  }

  async function searchMyVault(args: Record<string, unknown>): Promise<Record<string, unknown>> {
    // Retrieval, not a dump: the whole Vault is loaded server-side as the pool, and
    // only the records relevant to `query` go back to the model (vault-retrieval.ts).
    // The Vault is the acting scope's: a coach in an authorized client workspace reads
    // the client's Vault (its synthetic owner email), never their own. Loader AND
    // matcher get the same email. Unresolved scope → read nothing.
    const vaultEmail = vaultEmailFor(scope);
    if (!vaultEmail) return unavailable;
    const out = await retrieveVault(vaultEmail, parseRetrieveArgs(args), vaultDeps, {
      owner: scope.kind === 'client' ? 'client' : 'own',
    });
    return { ...out, ...workspaceNote };
  }

  type TitlePick =
    | { kind: 'one'; id: string }
    | { kind: 'ambiguous'; candidates: Array<{ pursuit_id: string; title: string | null; agency: string | null }> }
    | { kind: 'none' }
    | { kind: 'error' };

  async function resolvePursuitByTitle(ref: string): Promise<TitlePick> {
    if (scope.kind === 'unavailable') return { kind: 'error' };
    const cols = 'id, title, agency, notice_id';
    const base = scope.kind === 'client'
      ? db.from('user_pipeline').select(cols).eq('workspace_id', scope.workspaceId)
      : db.from('user_pipeline').select(cols).eq('user_email', boundEmail);
    const SCAN_CAP = 200;
    const { data, error } = await base.order('response_deadline', { ascending: true, nullsFirst: false }).limit(SCAN_CAP);
    if (error) return { kind: 'error' };
    // Words of 3+ characters, plus short ALL-CAPS acronyms ("VA", "AF"): dropping those let "VA roofing" match an
    // Army roofing pursuit on "roofing" alone. Acronyms match on word boundaries (never "va" inside "navy").
    const rawTokens = ref.split(/[^A-Za-z0-9]+/).filter(Boolean);
    const acronyms = rawTokens.filter((t) => t.length === 2 && /^[A-Z]{2}$/.test(t)).map((t) => t.toLowerCase());
    const words = [...rawTokens.map((t) => t.toLowerCase()).filter((w) => w.length >= 3), ...acronyms];
    if (words.length === 0) return { kind: 'none' };
    const acronymSet = new Set(acronyms);
    const hasWord = (hay: string, w: string) => acronymSet.has(w) ? new RegExp(`\\b${w}\\b`).test(hay) : hay.includes(w);
    const rows = (data || []) as Array<{ id?: string; title?: string | null; agency?: string | null; notice_id?: string | null }>;
    const scored = rows
      .map((r) => {
        const hay = `${r.title || ''} ${r.agency || ''} ${r.notice_id || ''}`.toLowerCase();
        return { r, hits: words.filter((w) => hasWord(hay, w)).length };
      })
      .filter((x) => x.hits > 0 && x.r.id)
      .sort((a, b) => b.hits - a.hits);
    if (scored.length === 0) return { kind: 'none' };
    // Auto-read ONLY an unambiguous strong match: exactly one pursuit matching EVERY word of the reference. A partial
    // match ("Fort Bragg custodial" vs the only "Fort Bragg roofing") is never answered from; the candidates are
    // returned and the user is asked (an exact pursuit_id bypasses this entirely).
    const full = scored.filter((x) => x.hits === words.length);
    // A capped scan can't prove a match is unique (another full match may sit past the cap): ask, never auto-read.
    const scanCapped = rows.length >= SCAN_CAP;
    if (full.length === 1 && !scanCapped) return { kind: 'one', id: full[0].r.id! };
    const pool = full.length > 1 ? full : scored;
    return {
      kind: 'ambiguous',
      candidates: pool.slice(0, 8).map((x) => ({ pursuit_id: x.r.id!, title: x.r.title ?? null, agency: x.r.agency ?? null })),
    };
  }

  async function pursuitInClientWorkspace(pursuitId: string, workspaceId: string): Promise<boolean | 'error'> {
    const { data, error } = await db
      .from('user_pipeline')
      .select('id')
      .eq('workspace_id', workspaceId)
      .order('id', { ascending: true })
      .eq('id', pursuitId)
      .order('id', { ascending: true })
      .limit(1);
    if (error) return 'error';
    return (data || []).length > 0;
  }

  async function searchMyPursuitDocuments(args: { pursuit?: unknown; question?: unknown }): Promise<Record<string, unknown>> {
    const denied = (error: string, note: string) => ({ ok: false, error, count: 0, excerpts: [], note });
    // Private documents: the Vault routes' strong authentication, then an ownership check.
    if (!options.strongAuth || !options.pursuitDocs) {
      return denied('strong_auth_required', 'Reading pursuit documents requires a full sign-in. Ask the user to sign in again.');
    }
    if (scope.kind === 'unavailable') return unavailable;
    const pursuitRef = typeof args?.pursuit === 'string' ? args.pursuit.trim().slice(0, 200) : '';
    const question = typeof args?.question === 'string' ? args.question.slice(0, 500) : '';
    if (!pursuitRef) return denied('pursuit_required', "Name the pursuit (its title words, or the pursuit_id from get_my_pipeline).");
    if (!question.trim()) return denied('question_required', 'Pass the question so the relevant passages can be chosen.');

    // Resolve a title reference within THIS workspace's pipeline (the same rows get_my_pipeline
    // returns). An id is used as given; either way authorize() below is the access decision.
    let pursuitId = pursuitRef;
    if (!UUID_RE.test(pursuitRef)) {
      const pick = await resolvePursuitByTitle(pursuitRef);
      if (pick.kind === 'error') return denied('pipeline_unavailable', 'Your pursuits could not be read right now.');
      if (pick.kind === 'none') return denied('pursuit_not_found', 'No tracked pursuit matches that name in this workspace. Call get_my_pipeline to list them.');
      if (pick.kind === 'ambiguous') {
        return { ok: false, error: 'pursuit_ambiguous', count: 0, excerpts: [], ...workspaceNote,
          candidates: pick.candidates, note: 'Several pursuits match. Ask the user which one (by title), then call again with its pursuit_id.' };
      }
      pursuitId = pick.id;
    }

    // Acting scope first, like the pipeline and Vault: in a client workspace only that
    // workspace's pursuits are readable — not even a pursuit the coach owns personally.
    if (scope.kind === 'client') {
      const inScope = await pursuitInClientWorkspace(pursuitId, scope.workspaceId);
      if (inScope === 'error') return denied('pursuit_unavailable', 'The pursuit could not be checked right now. Do not treat this as "no documents".');
      if (!inScope) return denied('pursuit_not_found', 'No pursuit with that id in this workspace. Use a pursuit_id from get_my_pipeline.');
    }
    const access = await options.pursuitDocs.authorize(pursuitId);
    if (!access.ok) {
      // Not found and not yours are deliberately the same answer (no id probing).
      return access.reason === 'error'
        ? denied('pursuit_unavailable', 'The pursuit could not be checked right now. Do not treat this as "no documents".')
        : denied('pursuit_not_found', 'No pursuit with that id in this workspace. Use a pursuit_id from get_my_pipeline.');
    }
    const { data, error, truncated: loadCapped } = await options.pursuitDocs.load(pursuitId);
    // A capped load is a PARTIAL set: say so, never imply the documents read are all of them.
    const partial = loadCapped
      ? { documents_partial: true, partial_note: 'Only some of this pursuit\'s documents were read (the read is capped). Do not say a term is absent from the documents; say it was not found in the documents read.' }
      : {};
    if (error) {
      return denied('documents_unavailable', 'The documents could not be read right now. Do not treat this as "no documents".');
    }
    const docs = (data || []).filter((d) => (d.extracted_text || '').trim().length > 0);
    if (docs.length === 0) {
      return { ok: true, ...workspaceNote, ...partial, document_count: 0, count: 0, excerpts: [],
        note: 'This pursuit has no readable documents stored yet (none fetched, or text could not be extracted).' };
    }
    const { excerpts, terms, truncated } = selectPursuitDocExcerpts(docs, question);
    const fromAmendment = excerpts.some((e) => e.amendment !== undefined);
    return {
      ok: true,
      ...workspaceNote,
      ...partial,
      document_count: docs.length,
      documents: docs.map((d) => ({ filename: d.filename, doc_kind: d.doc_kind ?? null })),
      searched_terms: terms,
      count: excerpts.length,
      excerpts,
      ...(fromAmendment ? { amendment_note: 'Some excerpts come from an amendment (marked with its number). Where an amendment and the base solicitation disagree, the latest amendment governs: answer from it and say it changed.' } : {}),
      more_matches: truncated,
      ...(excerpts.length === 0
        ? { note: 'No passage in these documents matched the question. Say so; do not guess what they contain. Ask the user which section or term to look for.' }
        : {}),
    };
  }

  return {
    async execute(name: string, args: Record<string, unknown>): Promise<Record<string, unknown>> {
      switch (name) {
        case 'get_my_pipeline':
          return getMyPipeline(args || {});
        case 'search_my_vault':
          return searchMyVault(args || {});
        case 'search_my_pursuit_documents':
          return searchMyPursuitDocuments(args || {});
        default:
          // A name outside the Tier-0 set must never silently succeed.
          return { ok: false, error: `unknown_tool:${name}` };
      }
    },
  };
}
