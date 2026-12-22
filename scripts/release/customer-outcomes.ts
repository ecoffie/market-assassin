/**
 * Run every verify.* function as mindy_verifier and print the verdict (src/lib/release/customer-outcomes.ts).
 * Exit 0 pass, 1 a check failed, 2 unknown. Env: VERIFIER_DATABASE_URL (the read-only role; never the service key).
 * Called by .github/workflows/prod-serves-main.yml only when Eric has set VERIFIER_ENABLED=true.
 */
import pg from 'pg';
import { outcomeVerdict, type OutcomeResult } from '../../src/lib/release/customer-outcomes';

async function main(): Promise<number> {
  const url = process.env.VERIFIER_DATABASE_URL;
  if (!url) { console.error('UNKNOWN VERIFIER_DATABASE_URL is not set'); return 2; }
  const client = new pg.Client({ connectionString: url, statement_timeout: 10_000, ssl: { rejectUnauthorized: true } });
  try {
    await client.connect();
    const who = await client.query<{ u: string }>('SELECT current_user AS u');
    if (who.rows[0]?.u !== 'mindy_verifier') { console.error(`UNKNOWN connected as ${who.rows[0]?.u}, not mindy_verifier: refusing to run`); return 2; }
    const fns = await client.query<{ proname: string }>(
      "SELECT p.proname FROM pg_proc p WHERE p.pronamespace = 'verify'::regnamespace AND has_function_privilege(p.oid, 'EXECUTE') AND p.pronargs = 0 ORDER BY 1");
    const results: OutcomeResult[] = [];
    for (const { proname } of fns.rows) {
      if (!/^[a-z_][a-z0-9_]*$/.test(proname)) { results.push({ fn: proname, error: 'unexpected function name' }); continue; }
      try {
        const r = await client.query(`SELECT check_name, pass, detail FROM verify.${proname}()`);
        results.push({ fn: proname, rows: r.rows });
      } catch (e) {
        results.push({ fn: proname, error: (e as Error).message });
      }
    }
    const { code, lines } = outcomeVerdict(results);
    for (const l of lines) console.log(l);
    return code;
  } catch (e) {
    console.error(`UNKNOWN could not run the checks: ${(e as Error).message}`);
    return 2;
  } finally {
    await client.end().catch(() => undefined); // trap-ok: closing after the verdict; a close failure changes nothing
  }
}

main().then((code) => process.exit(code));
