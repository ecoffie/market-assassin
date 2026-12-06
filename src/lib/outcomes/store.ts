/**
 * Production wiring for the Outcome Loop resolver (Supabase reads + the pursuit_outcomes upsert).
 * Every query is scoped to ONE pursuit's identifiers; nothing here lists pursuits.
 */
import type { SupabaseClient } from '@supabase/supabase-js';
import type { PursuitRow, ResolvedOutcome, ResolverDeps, SamNoticeRow, WarehouseAwardRow } from './resolver';
import { memberUsabilityOf, WorkspaceAccessUnknownError } from '@/lib/app/workspace';

export const PURSUIT_OUTCOMES_TABLE = 'pursuit_outcomes';

type Env = Record<string, string | undefined>;

/** The flag the PRD names (§11): off unless PURSUIT_OUTCOMES=true. */
export function pursuitOutcomesEnabled(env: Env = process.env): boolean {
  return env.PURSUIT_OUTCOMES === 'true';
}

/**
 * Internal-first rollout (Agent 4, 2026-11-29): the flag AND the allowlist, same parser as
 * ASK_MINDY_CLAIM_GUARD_ALLOWLIST. PURSUIT_OUTCOMES_ALLOWLIST is comma-separated emails, case-insensitive, '*' = all.
 * Flag on + allowlist empty = nobody. Gates the route, and so the badge (it renders nothing on 404).
 */
export function pursuitOutcomesEnabledFor(email: string | null | undefined, env: Env = process.env): boolean {
  if (!pursuitOutcomesEnabled(env) || !email) return false;
  const list = (env.PURSUIT_OUTCOMES_ALLOWLIST || '').split(',').map((s) => s.trim().toLowerCase()).filter(Boolean);
  return list.includes('*') || list.includes(email.trim().toLowerCase());
}

/** Warehouse corroboration has its own flag (off by default): it is a BigQuery read per pursuit open. */
export function warehouseCorroborationEnabled(): boolean {
  return process.env.PURSUIT_OUTCOMES_WAREHOUSE === 'true';
}

/**
 * Warehouse awards whose solicitation_identifier normalizes to `key`, from `minFiscalYear` on. Cache-first (24 h),
 * byte-capped; corroboration only. awards.solicitation_identifier is empty before 2026 until the approved backfills
 * run (tasks/awards-solicitation-identifier-gap-2026-11-29.md), so older pursuits get little corroboration: expected.
 */
export async function warehouseAwardsForKey(key: string, minFiscalYear: number): Promise<WarehouseAwardRow[]> {
  const [{ withCache }, { BQ_TABLES, bqJobOptions, bqQuery }] = await Promise.all([
    import('@/lib/mcp/external-cache'),
    import('@/lib/bigquery/client'),
  ]);
  const { value } = await withCache('pursuit_outcome_warehouse', { key, minFiscalYear, v: 1 }, 24 * 3600, () =>
    bqQuery<WarehouseAwardRow>({
      query: `
        SELECT award_id, ANY_VALUE(piid) AS piid, ANY_VALUE(recipient_uei) AS recipient_uei,
               ANY_VALUE(recipient_name) AS recipient_name, ANY_VALUE(solicitation_identifier) AS solicitation_identifier
        FROM ${BQ_TABLES.awards}
        WHERE fiscal_year >= @fy
          AND solicitation_identifier IS NOT NULL
          AND REGEXP_REPLACE(UPPER(solicitation_identifier), r'[-\s]', '') = @key
        GROUP BY award_id
        LIMIT 50`,
      params: { key, fy: minFiscalYear },
      ...bqJobOptions({ feature: 'pursuit-outcomes', tool: 'warehouse-corroboration', queryFamily: 'solicitation-identifier', maximumBytesBilled: String(5 * 1024 * 1024 * 1024) }),
    }),
  );
  return value;
}

export interface StoredOutcome extends ResolvedOutcome {
  pursuit_id: string;
  confirmed_by_user: boolean;
}

const NOTICE_COLS = 'notice_id, solicitation_number, notice_type, title, description, posted_date, awardee_uei, awardee_name, award_date, award_amount, ui_link, synced_at';
const ALIAS_TYPES = ['solicitation_number', 'customer_rfp'];

export function supabaseResolverDeps(db: SupabaseClient): ResolverDeps {
  return {
    async solicitationForNotice(noticeId) {
      const { data, error } = await db.from('sam_opportunities').select('solicitation_number').eq('notice_id', noticeId).maybeSingle();
      if (error) throw new Error(error.message);
      return (data as { solicitation_number?: string | null } | null)?.solicitation_number ?? null;
    },
    async familyAliases(familyId) {
      const { data, error } = await db.from('solicitation_identifiers').select('identifier_value').eq('family_id', familyId).in('identifier_type', ALIAS_TYPES).limit(20);
      if (error) throw new Error(error.message);
      return ((data ?? []) as Array<{ identifier_value: string }>).map((r) => r.identifier_value).filter(Boolean);
    },
    async samNoticesFor(spellings, prefix) {
      const [exact, near] = await Promise.all([
        db.from('sam_opportunities').select(NOTICE_COLS).in('solicitation_number', spellings).limit(100),
        // Near matches (amendment-style suffixes): CANDIDATE only. The prefix is the pursuit's own number.
        db.from('sam_opportunities').select(NOTICE_COLS).ilike('solicitation_number', `${prefix.replace(/[\\%_]/g, (c) => `\\${c}`)}%`).limit(50),
      ]);
      if (exact.error) throw new Error(exact.error.message);
      if (near.error) throw new Error(near.error.message);
      const byId = new Map<string, SamNoticeRow>();
      for (const r of [...(exact.data ?? []), ...(near.data ?? [])] as SamNoticeRow[]) byId.set(r.notice_id, r);
      return [...byId.values()];
    },
    async customerUei(ownerEmail) {
      const { data, error } = await db.from('user_identity_profile').select('uei').eq('user_email', ownerEmail.toLowerCase()).maybeSingle();
      if (error) throw new Error(error.message);
      const u = String((data as { uei?: string | null } | null)?.uei ?? '').trim().toUpperCase();
      return /^[A-Z0-9]{12}$/.test(u) ? u : null;
    },
    ...(warehouseCorroborationEnabled() ? { warehouseAwardsFor: warehouseAwardsForKey } : {}),
    now: () => new Date(),
  };
}

/** The pursuit, only if this caller may read it (same rule as PATCH /api/pipeline: owner or workspace). */
export async function loadOwnedPursuit(
  db: SupabaseClient, pursuitId: string, email: string, workspaceId: string | null,
  // Unknown membership throws (the route answers 503 "couldn't check access"), never "not found".
  authorMayShare: (author: string, workspaceId: string) => Promise<boolean> = async (a, w) => {
    const v = await memberUsabilityOf(a, w);
    if (v === 'unknown') throw new WorkspaceAccessUnknownError();
    return v === 'usable';
  },
  opts: { asClient?: boolean } = {},
): Promise<PursuitRow | null> {
  let q = db.from('user_pipeline').select('id, user_email, workspace_id, notice_id, family_id, stage').eq('id', pursuitId);
  q = workspaceId ? q.or(`workspace_id.eq.${workspaceId},user_email.eq.${email.toLowerCase()}`) : q.eq('user_email', email.toLowerCase());
  const { data, error } = await q.maybeSingle();
  if (error) throw new Error(error.message);
  const row = (data as PursuitRow | null) ?? null;
  // Through the workspace, only a pursuit whose author may share it (canAccessPursuit rule).
  // An authorized coach's client context reads the client's pursuits (as on main).
  if (row && workspaceId && !opts.asClient && String(row.user_email || '').toLowerCase() !== email.toLowerCase()
    && !(await authorMayShare(String(row.user_email || '').toLowerCase(), workspaceId))) return null;
  return row;
}

export async function readOutcome(db: SupabaseClient, pursuitId: string): Promise<StoredOutcome | null> {
  const { data, error } = await db.from(PURSUIT_OUTCOMES_TABLE).select('*').eq('pursuit_id', pursuitId).maybeSingle();
  if (error) throw new Error(error.message);
  return (data as StoredOutcome | null) ?? null;
}

export async function writeOutcome(db: SupabaseClient, pursuitId: string, r: ResolvedOutcome): Promise<void> {
  const { error } = await db.from(PURSUIT_OUTCOMES_TABLE).upsert({
    pursuit_id: pursuitId,
    outcome: r.outcome,
    evidence_class: r.evidence_class,
    solicitation_key: r.solicitation_key,
    awards: r.awards,
    customer_uei_matched: r.customer_uei_matched,
    cancellation: r.cancellation,
    reason: r.reason,
    checked_at: r.checked_at,
    source_watermark: r.source_watermark,
    updated_at: new Date().toISOString(),
  }, { onConflict: 'pursuit_id' });
  if (error) throw new Error(error.message);
}
