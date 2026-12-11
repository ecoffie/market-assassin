/**
 * The logic behind scripts/check-zero-alert-drop.mjs, kept free of env and process.exit so it can be tested
 * (tests/unit/check-zero-alert-drop.test.ts). See the script for what the check is for.
 *
 * Fixes from the Codex review of #2775 (issue #3068):
 *  - a day with no daily rows yet still runs the requested --email lookup (it used to exit first);
 *  - the address is matched AS TYPED and lowercased (alert_log.user_email holds mixed-case rows, and the old
 *    lowercase-only .eq() found nothing for an address copied straight from such a row). An IN on the two
 *    spellings keeps the indexed equality: a case-insensitive ilike over alert_log hits the statement timeout.
 *  - argument order is free: `YYYY-MM-DD --email=…` and `--email=… YYYY-MM-DD` read the same.
 */

/**
 * PRE-FIX BASELINE — measured 2026-07-17, before the fix deployed (~11:30 UTC).
 * Dead flat at ~110/day, which is itself the tell: a genuinely thin market would
 * fluctuate with SAM's posting volume; a broken filter returns the same zero
 * every single day.
 */
export const BASELINE = [
  { date: '2026-07-14', processed: 1551, noOpps: 102 },
  { date: '2026-07-15', processed: 1572, noOpps: 111 },
  { date: '2026-07-16', processed: 1577, noOpps: 108 },
  { date: '2026-07-17', processed: 1599, noOpps: 116 }, // last PRE-fix day
];

/**
 * The falsifiable prediction. 308 users were affected (257 business_type=
 * 'Small Business' + 51 slug variants like 'small-business'/'women-owned'), out
 * of 1,723 alert-enabled. Not all were in the noOpps bucket — many matched
 * SOMETHING despite the filter.
 *
 * If the set-aside bug was the main driver, ~110 should fall to roughly 20-40.
 * If it barely moves, the diagnosis was INCOMPLETE — say so. The remaining zeros
 * would then be a different cause (likely genuinely narrow profiles or
 * placeholder NAICS, which the zero-alert-nudge cron already targets).
 */
export const PREDICTION = { low: 20, high: 40 };

/** `[YYYY-MM-DD] [--email=…]` in either order. The day defaults to yesterday (UTC); the address is kept as typed. */
export function parseZeroAlertArgs(argv, now = new Date()) {
  const emailArg = argv.find((a) => a.startsWith('--email='));
  const email = emailArg ? emailArg.slice('--email='.length).trim() || null : null;
  const target = argv.find((a) => !a.startsWith('--')) || new Date(now.getTime() - 86400_000).toISOString().split('T')[0];
  return { target, email };
}

/** The spellings to look an address up by: exactly as typed, and lowercased (how most rows are stored). */
export function emailSpellings(email) {
  return [...new Set([email, email.toLowerCase()])];
}

/** Runs the check. Returns the exit code; throws on a failed or unknown read (null is UNKNOWN, never 0). */
export async function runZeroAlertCheck({ sb, argv, now = new Date(), log = console.log }) {
  const { target, email } = parseZeroAlertArgs(argv, now);

  const count = async (filters) => {
    let q = sb.from('alert_log').select('id', { count: 'exact', head: true }).eq('alert_type', 'daily');
    for (const [k, v] of Object.entries(filters)) q = q.eq(k, v);
    const { count: n, error } = await q;
    if (error) throw new Error(error.message);
    // null = UNKNOWN, never 0 — the whole reason this codebase has rule #11.
    if (n === null || n === undefined) throw new Error('count came back null (table missing?) — NOT zero');
    return n;
  };

  log(`\n  Zero-alert check — did PR #332 drop the noOpps count?\n`);
  log(`  ${'date'.padEnd(12)} ${'processed'.padStart(10)} ${'noOpps'.padStart(7)} ${'pct'.padStart(5)}`);
  for (const b of BASELINE) {
    log(`  ${b.date.padEnd(12)} ${String(b.processed).padStart(10)} ${String(b.noOpps).padStart(7)} ${String(Math.round((100 * b.noOpps) / b.processed)).padStart(4)}%   (pre-fix)`);
  }

  const processed = await count({ alert_date: target });
  if (processed === 0) {
    log(`\n  ${target}: NO ROWS YET — the batch may still be draining (the cron starts ~11:00 UTC`);
    log(`  and takes ~7 dispatcher passes to clear ~1,700 users). This is NOT a result.`);
  } else {
    const noOpps = await count({ alert_date: target, error_message: 'no_new_or_active_opportunities' });
    const pct = Math.round((100 * noOpps) / processed);
    log(`  ${target.padEnd(12)} ${String(processed).padStart(10)} ${String(noOpps).padStart(7)} ${String(pct).padStart(4)}%   <- POST-FIX`);

    const dropped = BASELINE.at(-1).noOpps - noOpps;
    log(`\n  ${dropped >= 0 ? 'Dropped' : 'ROSE'} by ${Math.abs(dropped)} vs the last pre-fix day (${BASELINE.at(-1).noOpps}).`);
    if (noOpps <= PREDICTION.high) {
      log(`  ✓ Within the predicted ${PREDICTION.low}-${PREDICTION.high}. The set-aside bug was the main driver.`);
    } else if (dropped > 20) {
      log(`  ~ Moved, but above the predicted ${PREDICTION.low}-${PREDICTION.high}. Partly it; something else remains.`);
    } else {
      log(`  ✗ Barely moved. The diagnosis was INCOMPLETE — do not explain this away.`);
      log(`    Remaining zeros are a different cause: likely narrow profiles or placeholder`);
      log(`    NAICS (the zero-alert-nudge cron already targets those).`);
    }
  }

  // Optional: one reported user's recent alerts, whatever the selected day holds. The address comes from
  // --email=, never from the repo (it is public; customer addresses do not belong in it).
  if (email) {
    // Bind `error`: a renamed column would null the WHOLE query and print "no rows", which reads
    // identically to "they weren't sent an alert".
    const { data, error } = await sb
      .from('alert_log')
      .select('alert_date, opportunities_count, delivery_status, sent_at, error_message')
      .in('user_email', emailSpellings(email))
      .order('alert_date', { ascending: false })
      .limit(3);
    if (error) throw new Error(`alert_log lookup for --email failed: ${error.message}`);
    if (!data) throw new Error('alert_log lookup for --email returned no data (UNKNOWN, not "no rows")');
    log(`\n  ${email} — last 3 alert_log rows:`);
    if (data.length === 0) log('    (no alert_log rows for this address)');
    for (const r of data) {
      log(`    ${r.alert_date}  count=${String(r.opportunities_count).padStart(3)}  ${String(r.delivery_status).padEnd(8)} ${r.error_message || ''}`);
    }
  }
  log('');
  return 0;
}
