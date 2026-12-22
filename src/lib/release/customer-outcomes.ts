/**
 * Post-deploy customer-outcome verdict from the read-only verifier (migration 20261222_mindy_verifier.sql). Pure: the
 * runner (scripts/release/customer-outcomes.ts) reads rows; this decides. A merged PR with green CI is not proof that
 * the customer problem is solved; these checks read what customers actually received.
 */
export type OutcomeRow = { check_name: string; pass: boolean | null; detail: unknown };
export type OutcomeResult = { fn: string; rows: OutcomeRow[] } | { fn: string; error: string };

/** 0 = every check passed; 1 = a check failed; 2 = unknown (a check errored, returned nothing, or no checks exist). */
export function outcomeVerdict(results: OutcomeResult[]): { code: 0 | 1 | 2; lines: string[] } {
  const lines: string[] = [];
  let failed = false;
  let unknown = results.length === 0;
  if (unknown) lines.push('UNKNOWN no verify.* functions were found');
  for (const r of results) {
    if ('error' in r) { unknown = true; lines.push(`UNKNOWN ${r.fn}: ${r.error}`); continue; }
    if (r.rows.length === 0) { unknown = true; lines.push(`UNKNOWN ${r.fn}: returned no rows`); continue; }
    for (const row of r.rows) {
      if (row.pass === true) lines.push(`PASS ${row.check_name} ${JSON.stringify(row.detail)}`);
      else if (row.pass === false) { failed = true; lines.push(`FAIL ${row.check_name} ${JSON.stringify(row.detail)}`); }
      else { unknown = true; lines.push(`UNKNOWN ${row.check_name}: pass is null`); }
    }
  }
  return { code: failed ? 1 : unknown ? 2 : 0, lines };
}
