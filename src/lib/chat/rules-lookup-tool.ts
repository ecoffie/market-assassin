/**
 * Ask Mindy tool: look up the rules register (kb_rule_claims), meaning the "How government buys now" rule entries plus the
 * OTA consortium status rows (docs/knowledge/consortia-status-2026-11-27.json). Read-only and chat-only (an MCP catalog
 * entry is a separate decision, as for get_lab_supplier_info).
 *
 * Why: the "channels no platform can see" rule tells the model to name an OTA consortium only when the register names
 * it, and the market-report template cites rules "through its lookup (searchRuleClaims / checkClaims)", but no tool
 * reached the register. This one does, with the same ranker and the same pre-use check the reports use.
 *
 * Each claim says how it may be used TODAY (checkClaims):
 *   as_written               current and within its recheck interval;
 *   not_currently_confirmed  stale, unverified, superseded or pending → the answer says "Not currently confirmed."
 *                            A consortium row is re-verified before every use (interval 0), so until a recheck job runs
 *                            its "issuing calls" part is never stated as current. The consortium's name, sponsor and
 *                            site may still be given.
 * No verification or freshness dates go back to the model (Eric's standing rule); sources are URLs.
 */
import type { SupabaseClient } from '@supabase/supabase-js';
import { getReadClient } from '@/lib/supabase/server-clients';
import { readRuleRegister } from '@/lib/knowledge/rules-kb-db';
import { checkClaims, rankRuleClaims, NOT_CURRENTLY_CONFIRMED, type RegisterRow } from '@/lib/knowledge/rules-kb';

export const LOOKUP_RULES = 'lookup_govcon_rules';

/**
 * When the register cannot be read: never rule facts from memory (CLAUDE.md: regulatory thresholds are fetched from the
 * live text, never from memory; Agent 4 review 2026-11-29), and never "no rule applies".
 */
export const REGISTER_UNAVAILABLE =
  'The rules register could not be read just now. Do not state rule specifics (thresholds, dates, deviations, consortium status) from memory and do not say no rule applies. '
  + 'Say it could not be checked right now and point the customer to the official source (acquisition.gov for FAR/DFARS, the consortium\'s own site).';

export const LOOKUP_RULES_TOOL_DEF = {
  type: 'function' as const,
  function: {
    name: LOOKUP_RULES,
    description:
      'Look up Mindy\'s verified register of current federal buying rules (set-aside order of precedence, Rule of Two, VA Veterans First, thresholds, '
      + 'PAEs, other transactions) and of OTA consortia (which consortium covers a technology area, its sponsor, its site). Call it for "what is the rule on …" '
      + 'and before naming an OTA consortium. Each claim says how it may be used today: as_written, or not_currently_confirmed (then say "Not currently '
      + 'confirmed." and never state it as current). For a consortium marked not_currently_confirmed you may name it, its sponsor and its site, but never '
      + 'say it is issuing calls. Cite the source URLs. Never give a verification date.',
    parameters: {
      type: 'object',
      properties: {
        query: { type: 'string', description: 'The rule or the technology area, in plain words (e.g. "Rule of Two", "medical prototype consortium", "space OTA").' },
      },
      required: ['query'],
      additionalProperties: false,
    },
  },
};

export interface RulesLookupDeps {
  db: () => Pick<SupabaseClient, 'from'> | null;
  today: () => string;
}

const DEFAULT_DEPS: RulesLookupDeps = {
  db: () => {
    try { return getReadClient(); } catch { return null; }
  },
  today: () => new Date().toISOString().slice(0, 10),
};

type Use = 'as_written' | 'not_currently_confirmed';

function shape(r: RegisterRow, use: Use, state: string) {
  const consortium = r.part === 'D' && r.legal_status === 'operational_fact';
  return {
    claim_id: r.claim_id,
    kind: consortium ? 'consortium' as const : 'rule' as const,
    // A claim not usable as written today is NOT sent as a present-tense statement: it travels as the wording last
    // verified, so the answer cannot repeat stale activity ("MTEC is issuing requests") as current (Codex on #2683).
    ...(use === 'as_written' ? { claim: r.claim } : { claim_as_last_verified: r.claim }),
    // The register's "change" line carries the current figure where a rule moved (e.g. a threshold). Never drop it.
    ...(r.change ? { change: r.change } : {}),
    use,
    ...(use === 'not_currently_confirmed'
      ? {
          use_note: consortium
            ? `${NOT_CURRENTLY_CONFIRMED} You may name this consortium, its sponsor and its site; do not say it is issuing calls now. Send the customer to its site to confirm (${state}).`
            : `${NOT_CURRENTLY_CONFIRMED} Do not state this rule as current (${state}).`,
        }
      : {}),
    ...(r.legal_status && !consortium ? { legal_status: r.legal_status } : {}),
    ...(r.how_to_use ? { how_to_use: r.how_to_use } : {}),
    ...(r.common_mistake ? { common_mistake: r.common_mistake } : {}),
    ...(r.caveats?.length ? { caveats: r.caveats } : {}),
    ...(r.notes ? { notes: r.notes } : {}),
    sources: (r.sources ?? []).map((s) => ({ url: s.url, kind: s.kind })),
  };
}

export function makeRulesLookupTool(deps: Partial<RulesLookupDeps> = {}) {
  const d = { ...DEFAULT_DEPS, ...deps };
  return {
    async execute(args: Record<string, unknown>): Promise<Record<string, unknown>> {
      const query = typeof args?.query === 'string' ? args.query.replace(/\s+/g, ' ').trim().slice(0, 160) : '';
      if (!query) return { ok: false, status: 'invalid', message: 'Pass the rule or technology area to look up.' };
      const db = d.db();
      if (!db) return { ok: false, status: 'unavailable', message: REGISTER_UNAVAILABLE };
      // Same ranker as searchRuleClaims, but an EMPTY register (table created, ingest not run) is "not loaded", never
      // "no entry matches" (Agent 3, 2026-11-29): both read as unavailable.
      const read = await readRuleRegister(db);
      if (!read.ok || read.rows.length === 0) {
        return { ok: false, status: 'unavailable', message: REGISTER_UNAVAILABLE };
      }
      const found = { claims: rankRuleClaims(query, read.rows, 3) };
      if (!found.claims.length) {
        return { ok: true, status: 'none_found', claims: [], message: 'No entry in Mindy\'s rules register matches. That is not proof no rule applies; say the register has no entry for it.' };
      }
      const checks = new Map(checkClaims(found.claims.map((c) => c.claim_id), found.claims, d.today()).map((c) => [c.claim_id, c]));
      const claims = found.claims.map((r) => {
        const c = checks.get(r.claim_id);
        // An entry marked [Not fully verified] (verified:false) is never usable as written, even with status 'current'.
        const state = r.verified === false ? 'unverified' : (c?.state ?? 'unknown_claim');
        return shape(r, state === 'ok' ? 'as_written' : 'not_currently_confirmed', state === 'stale' ? 'due for re-verification' : state.replace('_', ' '));
      });
      return {
        ok: true,
        status: 'found',
        coverage: `${claims.length} matching register entr${claims.length === 1 ? 'y' : 'ies'}; ${claims.filter((c) => c.use === 'as_written').length} usable as written today.`,
        claims,
      };
    },
  };
}
