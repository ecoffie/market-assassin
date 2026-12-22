/**
 * Run every verify.* function as mindy_verifier and print the verdict (src/lib/release/customer-outcomes.ts).
 * Exit 0 pass, 1 a check failed, 2 unknown. Env: VERIFIER_DATABASE_URL (the read-only role; never the service key).
 * Called by .github/workflows/prod-serves-main.yml only when Eric has set VERIFIER_ENABLED=true.
 *
 * Exit 1 means ONE thing: a check ran and returned pass = false (a `FAIL ` line is printed). Anything that stops the
 * checks from running or finishing (a missing URL, a bad URL, a dropped connection, an unhandled error or rejection,
 * a missing module) is unknown: exit 2. A crash must never read as a customer-outcome failure, because exit 1 opens
 * an issue. Node's own default for an uncaught error is exit 1, so the handlers below take it over before any
 * work starts, and the imports happen inside main() so a failed import is caught too.
 */
import type { OutcomeResult } from '../../src/lib/release/customer-outcomes';

const UNKNOWN_EXIT = 2;

function crash(kind: string, e: unknown): never {
  console.error(`UNKNOWN ${kind}: ${e instanceof Error ? e.message : String(e)}`);
  process.exit(UNKNOWN_EXIT);
}
process.on('uncaughtException', (e) => crash('uncaught error', e));
process.on('unhandledRejection', (e) => crash('unhandled rejection', e));

async function main(): Promise<number> {
  const url = process.env.VERIFIER_DATABASE_URL;
  if (!url) { console.error('UNKNOWN VERIFIER_DATABASE_URL is not set'); return UNKNOWN_EXIT; }
  const { default: pg } = await import('pg');
  const { outcomeVerdict } = await import('../../src/lib/release/customer-outcomes');
  const client = new pg.Client({
    connectionString: url, statement_timeout: 10_000, query_timeout: 20_000, connectionTimeoutMillis: 15_000,
    ssl: { rejectUnauthorized: true },
  });
  // A connection that drops after connect is reported through this event, not through a query. Left unhandled it
  // would crash the process; the query that was in flight rejects with the same error and is reported as unknown.
  client.on('error', (e) => console.error(`UNKNOWN connection error: ${e.message}`));
  try {
    await client.connect();
    const who = await client.query<{ u: string }>('SELECT current_user AS u');
    if (who.rows[0]?.u !== 'mindy_verifier') { console.error(`UNKNOWN connected as ${who.rows[0]?.u}, not mindy_verifier: refusing to run`); return UNKNOWN_EXIT; }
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
    return UNKNOWN_EXIT;
  } finally {
    await client.end().catch(() => undefined); // trap-ok: closing after the verdict; a close failure changes nothing
  }
}

main().then((code) => process.exit(code), (e) => crash('runner failed', e));
