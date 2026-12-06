/**
 * The briefing watchdog calls other cron routes (retry a dead-lettered send, re-run precompute). Since the
 * 2026-11-02 cron-auth change every cron route requires the CRON_SECRET bearer (src/lib/cron/cron-request-auth.ts),
 * and the watchdog sent NO Authorization header: every retry got 401 {error:'Unauthorized'}, was counted as a failed
 * attempt and ended `exhausted` with reason "Unauthorized" (7 weekly rows for week 2026-11-30), and every precompute
 * self-heal silently failed. These are the headers /api/cron/dispatch sends.
 */
export function watchdogCronHeaders(env: Record<string, string | undefined> = process.env): Record<string, string> {
  const secret = env.CRON_SECRET;
  // No secret = the call cannot authenticate. Say so rather than send "Bearer " and record a misleading 401.
  if (!secret) throw new Error('CRON_SECRET is not set: the watchdog cannot call cron routes');
  return { authorization: `Bearer ${secret}`, 'x-cron-dispatch': '1' };
}
