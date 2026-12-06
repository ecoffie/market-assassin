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
      + 'and before naming an OTA consortium. Each claim says how it may be used today: as_written; as_written_with_caveats (state the rule, but never '
      + 'state a caveated detail as fact; say it was not checked); or not_currently_confirmed (then say "Not currently '
      + 'confirmed." and never state it as current). For a consortium marked not_currently_confirmed you may name it and its sponsor (and its site only when one is given), but never '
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

type Use = 'as_written' | 'as_written_with_caveats' | 'not_currently_confirmed';

export function isConsortiumRow(r: Pick<RegisterRow, 'part' | 'legal_status'>): boolean {
  return r.part === 'D' && r.legal_status === 'operational_fact';
}

/**
 * Rows whose figures are FACTS, never advice. KB-6's guidance ("Awards under $350,000 use simplified procedures. That's
 * your first-award lane.") reads as a promise of which procedure an agency will use; the contracting officer decides
 * (Codex P0 on #2683). Their how_to_use / common_mistake are never sent; the figures travel with this caveat instead.
 */
const FACT_ONLY_CLAIMS = new Set(['KB-6']);
export const FACT_ONLY_NOTE = 'State these figures as the thresholds the rule sets, with the source. Do not tell the customer which procedure an agency will use for a given buy, or that an award under a threshold will use simplified procedures: the contracting officer decides.';

/** States in which the wording was NEVER verified (as opposed to verified once and now due for a recheck). */
const NEVER_VERIFIED = new Set(['unverified', 'pending', 'unknown claim']);

function shape(r: RegisterRow, use: Use, state: string) {
  const consortium = isConsortiumRow(r);
  const usable = use !== 'not_currently_confirmed';
  const factOnly = FACT_ONLY_CLAIMS.has(r.claim_id);
  // "as last verified" only for wording that WAS verified (stale/superseded). Never-verified wording (COBRA: secondary
  // sources only) is labelled unverified (Codex on #2683).
  const neverVerified = !usable && NEVER_VERIFIED.has(state);
  // A consortium's own site is a consortium_primary source. Secondary hosts (a vendor list, a consultant's blog) are
  // never "its site": a row without one must not send the customer to a site (ERDC, DATC; Codex on #2683).
  const site = consortium ? ((r.sources ?? []).find((s) => s.kind === 'consortium_primary')?.url ?? null) : undefined;
  return {
    claim_id: r.claim_id,
    kind: consortium ? 'consortium' as const : 'rule' as const,
    // A claim not usable as written today is NOT sent as a present-tense statement: it travels as the wording last
    // verified, so the answer cannot repeat stale activity ("MTEC is issuing requests") as current (Codex on #2683).
    ...(usable ? { claim: r.claim } : neverVerified ? { claim_unverified: r.claim } : { claim_as_last_verified: r.claim }),
    // The register's "change" line carries the current figure where a rule moved (e.g. a threshold). Never dropped,
    // but on an unconfirmed claim it is labelled as last verified, like the claim.
    ...(r.change ? (usable ? { change: r.change } : neverVerified ? { change_unverified: r.change } : { change_as_last_verified: r.change }) : {}),
    use,
    ...(consortium ? { site } : {}),
    ...(use === 'as_written_with_caveats'
      ? { use_note: 'State this rule as current, but never state a caveated detail as fact: say that part was not checked and point the customer to the official source.' }
      : {}),
    ...(usable && factOnly ? { fact_only: true, fact_note: FACT_ONLY_NOTE } : {}),
    ...(use === 'not_currently_confirmed'
      ? {
          use_note: consortium
            ? (site
              ? `${NOT_CURRENTLY_CONFIRMED} You may name this consortium, its sponsor and its site; do not say it is issuing calls now. Send the customer to its site to confirm (${state}).`
              : `${NOT_CURRENTLY_CONFIRMED} You may name this consortium and its sponsor; do not say it is issuing calls now. No consortium site is on record: do not give a site link; send the customer to SAM.gov and the sponsoring office to confirm (${state}).`)
            : `${NOT_CURRENTLY_CONFIRMED} Do not state this rule as current (${state}).`,
        }
      : {}),
    ...(r.legal_status && !consortium ? { legal_status: r.legal_status } : {}),
    // how_to_use / common_mistake are instructions to APPLY the rule ("Use these figures…"). On a claim not usable today
    // they would contradict "Not currently confirmed", so they travel only with a usable claim (Codex on #2683).
    ...(usable && !factOnly && r.how_to_use ? { how_to_use: r.how_to_use } : {}),
    ...(usable && !factOnly && r.common_mistake ? { common_mistake: r.common_mistake } : {}),
    ...(r.caveats?.length ? { caveats: r.caveats } : {}),
    ...(r.notes ? { notes: r.notes } : {}),
    sources: (r.sources ?? []).map((s) => ({ url: s.url, kind: s.kind })),
  };
}

/** Words every OTA consortium query shares: they never make a consortium RELEVANT on their own. */
const GENERIC_CONSORTIUM_WORDS = new Set(['consortium', 'consortia', 'prototype', 'prototypes', 'prototyping', 'ota', 'otas', 'other', 'transaction', 'transactions', 'authority', 'agreement', 'agreements', 'technology', 'technologies', 'area', 'areas', 'the', 'a', 'an', 'for', 'of', 'and', 'in', 'on', 'with', 'to', 'which', 'what', 'who', 'is', 'are', 'covers', 'cover', 'runs', 'run', 'call', 'calls', 'project', 'projects',
  // Status and filler words a customer adds to any consortium question. They describe the ASK, never the topic, so they
  // must not qualify a consortium: "open medical prototype consortium" returned ERDC on "continuously open" (Codex on #2683).
  'open', 'opened', 'opening', 'current', 'currently', 'active', 'now', 'today', 'new', 'latest', 'recent', 'issuing', 'accepting',
  'available', 'any', 'all', 'some', 'there', 'that', 'this', 'these', 'those', 'where', 'how', 'when', 'why', 'does', 'do', 'did',
  'can', 'could', 'should', 'would', 'will', 'i', 'me', 'my', 'we', 'us', 'our', 'you', 'your', 'it', 'its', 'find', 'list', 'show',
  'tell', 'about', 'join', 'joining', 'member', 'members', 'membership', 'work', 'works', 'working', 'related', 'like', 'or', 'by',
  'at', 'from', 'be', 'has', 'have', 'get', 'good', 'best', 'top', 'government', 'federal', 'contract', 'contracts', 'contracting',
  'opportunity', 'opportunities', 'sell', 'selling']);

/** Small curated whole-word synonyms for OTA consortium domains (#3074: Map avoids Object.prototype collisions). */
const CONSORTIUM_SYNONYMS = new Map<string, readonly string[]>([
  ['naval', ['navy', 'maritime']],
  ['navy', ['naval', 'maritime']],
  ['maritime', ['naval', 'navy']],
  ['medical', ['biomedical', 'health']],
  ['biomedical', ['medical', 'health']],
  ['cyber', ['cybersecurity']],
  ['cybersecurity', ['cyber']],
  ['unmanned', ['autonomous', 'drone', 'uas']],
  ['autonomous', ['unmanned', 'drone']],
  ['drone', ['unmanned', 'autonomous', 'uas']],
  ['space', ['aerospace']],
  ['aerospace', ['space']],
  ['missile', ['munitions', 'armament']],
  ['munitions', ['missile', 'armament']],
  ['microelectronics', ['semiconductor']],
  ['semiconductor', ['microelectronics']],
]);

/**
 * Build single-substitution synonym queries for consortium recall (e.g. "naval OTA" → ["navy OTA", "maritime OTA"]).
 * Substituting rather than appending preserves query length so rankRuleClaims' Math.ceil(q.length / 2) threshold
 * is never inflated by extra synonym tokens (#3074).
 */
function consortiumSynonymQueries(query: string): string[] {
  const words = query.toLowerCase().match(/[a-z0-9]+/g) ?? [];
  const variants: string[] = [];
  const seen = new Set<string>([query.toLowerCase()]);
  for (const w of words) {
    const syns = CONSORTIUM_SYNONYMS.get(w);
    if (!syns) continue;
    const re = new RegExp(`\\b${w}\\b`, 'gi');
    for (const s of syns) {
      const next = query.replace(re, s);
      const key = next.toLowerCase();
      if (!seen.has(key)) {
        seen.add(key);
        variants.push(next);
      }
    }
  }
  return variants;
}

/**
 * A consortium row is returned only when a DISTINCTIVE query word (not "consortium", "prototype", "OTA"…) appears in it,
 * so "medical prototype consortium" never returns ERDC on the generic words alone (Codex on #2683). Status/filler words
 * ("open", "current", "any") are generic too, matching is whole-word (with a small synonym list for domain adjectives
 * like "naval"↔"navy", #3074), and at least half the distinctive words must appear. Rule rows are not filtered.
 * A query made only of generic words keeps the ranker's order.
 */
export function consortiumMatches(query: string, r: Pick<RegisterRow, 'search_text' | 'claim' | 'keywords'>): boolean {
  const words = query.toLowerCase().match(/[a-z0-9]+/g) ?? [];
  const distinctive = words.filter((w) => w.length > 1 && !GENERIC_CONSORTIUM_WORDS.has(w));
  if (!distinctive.length) return true;
  const hay = ` ${[r.search_text, r.claim, ...(r.keywords ?? [])].join(' ').toLowerCase()} `;
  // Whole words only (a plural "s"/"es" allowed) + small curated synonym list, so "naval" matches Navy/maritime
  // without prefix-matching "navigation", and "med" never matches "medical". At least half the distinctive words
  // must appear: one stray word is not topical relevance.
  const hits = distinctive.filter((w) => {
    const terms = [w, ...(CONSORTIUM_SYNONYMS.get(w) ?? [])];
    return terms.some((t) => new RegExp(`[^a-z0-9]${t}(?:e?s)?[^a-z0-9]`).test(hay));
  }).length;
  return hits >= Math.ceil(distinctive.length / 2);
}

/** A register outage is a system failure, never a billable success (Codex on #2683). */
const OUTAGE_META = { grounded: false, degraded: true, result_state: 'unavailable', billing_outcome: 'nonbillable_system_failure' } as const;

export function makeRulesLookupTool(deps: Partial<RulesLookupDeps> = {}) {
  const d = { ...DEFAULT_DEPS, ...deps };
  return {
    async execute(args: Record<string, unknown>): Promise<Record<string, unknown>> {
      const query = typeof args?.query === 'string' ? args.query.replace(/\s+/g, ' ').trim().slice(0, 160) : '';
      if (!query) return { ok: false, status: 'invalid', message: 'Pass the rule or technology area to look up.', _meta: { validation_error: 'query_required' } };
      const db = d.db();
      if (!db) return { ok: false, status: 'unavailable', error: 'register_unavailable', message: REGISTER_UNAVAILABLE, _meta: { ...OUTAGE_META } };
      // Same ranker as searchRuleClaims, but an EMPTY register (table created, ingest not run) is "not loaded", never
      // "no entry matches" (Agent 3, 2026-11-29): both read as unavailable.
      const read = await readRuleRegister(db);
      if (!read.ok || read.rows.length === 0) {
        return { ok: false, status: 'unavailable', error: 'register_unavailable', message: REGISTER_UNAVAILABLE, _meta: { ...OUTAGE_META } };
      }
      // The TRUE number of matching entries is counted before truncation; only the first three are sent (Codex on #2683).
      // Run single-substitution consortium synonym queries for candidate recall, then keep non-consortium rows from
      // the original query and consortium rows passing consortiumMatches(original query, r) (#3074).
      const directRanked = rankRuleClaims(query, read.rows, read.rows.length);
      const seenIds = new Set(directRanked.map((r) => r.claim_id));
      const extraConsortia: RegisterRow[] = [];
      for (const variant of consortiumSynonymQueries(query)) {
        for (const r of rankRuleClaims(variant, read.rows, read.rows.length)) {
          if (isConsortiumRow(r) && !seenIds.has(r.claim_id)) {
            seenIds.add(r.claim_id);
            extraConsortia.push(r);
          }
        }
      }
      const matching = [...directRanked, ...extraConsortia].filter((r) => !isConsortiumRow(r) || consortiumMatches(query, r));
      const found = { claims: matching.slice(0, 3) };
      if (!found.claims.length) {
        return { ok: true, status: 'none_found', claims: [], message: 'No entry in Mindy\'s rules register matches. That is not proof no rule applies; say the register has no entry for it.' };
      }
      const checks = new Map(checkClaims(found.claims.map((c) => c.claim_id), found.claims, d.today()).map((c) => [c.claim_id, c]));
      const claims = found.claims.map((r) => {
        const c = checks.get(r.claim_id);
        // A HEADING-level [Not fully verified] is status 'unverified' (checkClaims → not confirmed). A FIELD-level caveat on
        // a rule (VA Veterans First: "VA's own dollar limits were not checked") keeps the rule usable, as rules-kb
        // designs it, but never plain as_written: the caveats travel and the caveated detail is never stated as fact
        // (Codex on #2683, both rounds). A consortium row with verified:false is never confirmed.
        // Part D rows (consortia, 2808a) are verified as a WHOLE claim: verified:false means the headline itself is
        // unverified, so it never travels as current (Codex on #2683: 2808a). Field-level caveats exist only in A-C.
        const state = r.part === 'D' && r.verified === false ? 'unverified' : (c?.state ?? 'unknown_claim');
        const use: Use = state !== 'ok' ? 'not_currently_confirmed' : (r.verified === false || r.caveats?.length ? 'as_written_with_caveats' : 'as_written');
        return shape(r, use, state === 'stale' ? 'due for re-verification' : state.replace('_', ' '));
      });
      return {
        ok: true,
        status: 'found',
        coverage: `${matching.length} matching register entr${matching.length === 1 ? 'y' : 'ies'}${matching.length > claims.length ? `; showing ${claims.length}` : ''}; ${claims.filter((c) => c.use !== 'not_currently_confirmed').length} of those shown usable today.`,
        claims,
      };
    },
  };
}
