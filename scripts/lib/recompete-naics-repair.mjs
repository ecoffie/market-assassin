/**
 * Repair plan for recompete_opportunities rows whose naics_code is not a NAICS code.
 *
 * The cause (fixed in #2776): follow-on capture stored String(USASpending NAICS object) =
 * "[object Object]" as naics_code. JOB 28 (2026-11-29) counted 778 such rows.
 *
 * The repair copies the code from the row's PARENT: the expired contract it replaced, found by
 * predecessor_piid = parent.piid AT THE SAME AWARDING AGENCY (PIIDs repeat across agencies; see PLAN_SQL). It resolves a row ONLY when the parent's valid codes are exactly
 * one value. Rows with no parent, or with parents carrying several different codes, are reported and
 * LEFT AS THEY ARE: guessing a NAICS would be worse than the known-bad value, which the sync now
 * skips without calling USASpending.
 *
 * Shared by scripts/repair-recompete-followon-naics.mjs (pg) and its PGlite test, so the SQL that is
 * tested is the SQL that runs. `client.query(sql, params)` must return `{ rows }`.
 */
import { createHash } from 'node:crypto';
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';

export const VALID_NAICS = '^[0-9]{2,6}$';

/**
 * A parent counts ONLY at the child's own awarding agency. predecessor_piid is a bare PIID string, and PIIDs are
 * not unique across agencies: JOB 41 (2026-11-30) showed Commerce / USDA children "inheriting" NAICS from DHS and
 * Interior contracts that merely share the string (e.g. a parking-lot code on a Commerce contract). A child whose
 * only matches are at OTHER agencies is `parent_cross_agency`: reported, never resolved. (awarding_agency is
 * NOT NULL in the table DDL; the IS NOT NULL guard on parents is defensive.)
 */
export const PLAN_SQL = `
  WITH bad AS (
    SELECT contract_id, naics_code, predecessor_piid, data_source, awarding_agency
    FROM recompete_opportunities
    WHERE naics_code IS NOT NULL AND naics_code !~ '${VALID_NAICS}'
  ),
  parents_same_agency AS (
    SELECT piid, awarding_agency, array_agg(DISTINCT naics_code ORDER BY naics_code) AS codes
    FROM recompete_opportunities
    WHERE piid IS NOT NULL AND awarding_agency IS NOT NULL AND naics_code ~ '${VALID_NAICS}'
    GROUP BY piid, awarding_agency
  ),
  parents_any AS (
    SELECT DISTINCT piid
    FROM recompete_opportunities
    WHERE piid IS NOT NULL AND naics_code ~ '${VALID_NAICS}'
  )
  SELECT b.contract_id, b.naics_code AS bad_value, b.predecessor_piid, b.data_source, b.awarding_agency,
         ps.awarding_agency AS parent_awarding_agency,
         CASE WHEN cardinality(ps.codes) = 1 THEN ps.codes[1] END AS new_naics,
         CASE
           WHEN b.predecessor_piid IS NULL THEN 'no_predecessor'
           WHEN ps.codes IS NOT NULL AND cardinality(ps.codes) = 1 THEN 'resolvable'
           WHEN ps.codes IS NOT NULL THEN 'parent_ambiguous'
           WHEN pa.piid IS NOT NULL THEN 'parent_cross_agency'
           ELSE 'parent_not_found'
         END AS status
  FROM bad b
  LEFT JOIN parents_same_agency ps ON ps.piid = b.predecessor_piid AND ps.awarding_agency = b.awarding_agency
  LEFT JOIN parents_any pa ON pa.piid = b.predecessor_piid
  ORDER BY b.contract_id`;

/** Stable hash of exactly what would be written, so --go applies the plan Eric approved and nothing else. */
export function planHash(resolvable) {
  const body = resolvable.map((r) => `${r.contract_id}:${r.new_naics}`).sort().join('\n');
  return createHash('sha256').update(body).digest('hex').slice(0, 16);
}

export async function buildPlan(client) {
  const { rows } = await client.query(PLAN_SQL);
  const byStatus = {};
  for (const r of rows) byStatus[r.status] = (byStatus[r.status] ?? 0) + 1;
  const resolvable = rows.filter((r) => r.status === 'resolvable');
  return { total: rows.length, byStatus, resolvable, hash: planHash(resolvable), rows };
}

/**
 * PROVENANCE (CLAUDE.md rule 5): the repaired naics_code is INFERRED from the parent, not observed for this row.
 * recompete_opportunities has no notes / provenance / json column (verified on the live schema, JOB 39, and in
 * the migrations), so provenance lives OUTSIDE the table: a before/after file written BEFORE any row is
 * changed, plus the committed repair-ledger row. No customer data: contract ids, PIIDs and NAICS codes are
 * public federal award identifiers.
 */
export function provenanceRecord(plan, dateIso) {
  return {
    script: 'scripts/repair-recompete-followon-naics.mjs',
    plan_hash: plan.hash,
    created_at: dateIso,
    non_naics_rows_at_plan: plan.total,
    by_status: plan.byStatus,
    rows: plan.resolvable.map((r) => ({
      contract_id: r.contract_id,
      child_awarding_agency: r.awarding_agency,
      parent_piid: r.predecessor_piid,
      parent_awarding_agency: r.parent_awarding_agency,
      prior_naics: r.bad_value,
      new_naics: r.new_naics,
    })),
  };
}

/** Repo-relative path of the provenance file for a plan. */
export function provenancePath(plan, dateIso) {
  return join('tasks', 'repairs', `${dateIso.slice(0, 10)}-recompete-naics-${plan.hash}.json`);
}

/**
 * Write the provenance file under `baseDir` (the repo root). THROWS if it cannot be written; the script then
 * rolls back without touching a row, so a repair can never happen without its trace.
 */
export function writeProvenanceFile(plan, dateIso, baseDir) {
  const rel = provenancePath(plan, dateIso);
  const abs = join(baseDir, rel);
  mkdirSync(dirname(abs), { recursive: true });
  writeFileSync(abs, `${JSON.stringify(provenanceRecord(plan, dateIso), null, 2)}\n`);
  return rel;
}

/**
 * Apply ONLY the resolvable rows, each guarded on its current bad value (idempotent, and a row that
 * changed since planning is skipped, not overwritten). Returns rows actually updated. Changes naics_code only.
 *
 * contract_id is the table's conflict key (every writer upserts onConflict 'contract_id'), so each guarded
 * UPDATE touches at most one row. If that ever stopped holding, an UPDATE could touch several rows, the
 * returned count would no longer equal the resolvable count, and the script's postcondition ROLLS BACK.
 */
export async function applyPlan(client, plan) {
  let updated = 0;
  for (const r of plan.resolvable) {
    const res = await client.query(
      `UPDATE recompete_opportunities SET naics_code = $1
        WHERE contract_id = $2 AND naics_code = $3`,
      [r.new_naics, r.contract_id, r.bad_value],
    );
    updated += res.affectedRows ?? res.rowCount ?? 0;
  }
  return updated;
}

/** The repair-ledger row an operator commits (with the provenance file) after a successful --go run. */
export function ledgerRow(plan, updated, dateIso, provenanceRel) {
  const day = dateIso.slice(0, 10);
  return `| ${day} | recompete_opportunities naics_code repair (follow-on "[object Object]" rows) | `
    + `scripts/repair-recompete-followon-naics.mjs --go: ${updated} rows set to their parent's NAICS (plan ${plan.hash}, `
    + `${plan.total} non-NAICS rows at plan time, ${plan.total - updated} left unresolvable). The inferred values and `
    + `their parents are recorded in ${provenanceRel}. | \`writeProvenanceFile\` → \`scripts/lib/recompete-naics-repair.mjs\` | `
    + `post-run: 0 resolvable rows still invalid | DONE |`;
}
