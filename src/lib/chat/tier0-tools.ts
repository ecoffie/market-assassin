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
export interface Tier0Db {
  from(table: string): {
    select(cols: string): {
      eq(col: string, val: string): {
        order(
          col: string,
          opts: { ascending: boolean; nullsFirst?: boolean },
        ): {
          limit(n: number): Promise<{ data: unknown[] | null; error: { message?: string } | null }>;
          eq(col: string, val: string): {
            order(
              col: string,
              opts: { ascending: boolean; nullsFirst?: boolean },
            ): { limit(n: number): Promise<{ data: unknown[] | null; error: { message?: string } | null }> };
          };
        };
      };
    };
  };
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
];

export const TIER0_TOOL_NAMES = new Set(TIER0_TOOL_DEFS.map((t) => t.function.name));

const PIPELINE_STAGES = new Set(['tracking', 'pursuing', 'bidding', 'submitted', 'won', 'lost']);

/** Items returned to the model (deadline-first). The total is counted separately and never capped. */
export const PIPELINE_ITEM_CAP = 25;
/** Rows in scope read for the visibility rule + counts. A full page leaves the counts unknown. */
const PIPELINE_SCAN_CAP = 2000;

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
    const q = scope.kind === 'client'
      ? db.from('user_pipeline').select(cols).eq('workspace_id', scope.workspaceId)
      : db.from('user_pipeline').select(cols).eq('user_email', boundEmail);
    // All rows in scope (archived included): the page de-dupes BEFORE hiding archived rows, and the order matters.
    const { data, error } = await q.order('response_deadline', { ascending: true, nullsFirst: false }).limit(PIPELINE_SCAN_CAP);

    if (error) {
      return { ok: false, error: 'pipeline_unavailable', count: 0, items: [], ...workspaceNote };
    }
    const all = (data || []) as PipelineRow[];
    const visible = visiblePipelineRows(all);
    const inStage = stage ? visible.filter((r) => r.stage === stage) : visible;
    // Soonest deadline first, nulls last (the de-dupe keeps first-seen order; re-sort to be exact).
    const sorted = [...inStage].sort((a, b) => {
      const da = a.response_deadline ? Date.parse(a.response_deadline) : Number.POSITIVE_INFINITY;
      const dbb = b.response_deadline ? Date.parse(b.response_deadline) : Number.POSITIVE_INFINITY;
      return da - dbb;
    });
    const rows = sorted.slice(0, PIPELINE_ITEM_CAP);
    // A full scan page means rows may exist past it: counts are then unknown (null), never a floor read as a total.
    const totals = pipelineTotals(rows.length, all.length >= PIPELINE_SCAN_CAP ? null : pipelineCounts(inStage), scope.kind === 'client' ? 'client' : 'own');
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

  return {
    async execute(name: string, args: Record<string, unknown>): Promise<Record<string, unknown>> {
      switch (name) {
        case 'get_my_pipeline':
          return getMyPipeline(args || {});
        case 'search_my_vault':
          return searchMyVault(args || {});
        default:
          // A name outside the Tier-0 set must never silently succeed.
          return { ok: false, error: `unknown_tool:${name}` };
      }
    },
  };
}
