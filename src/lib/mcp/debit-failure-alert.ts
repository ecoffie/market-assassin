/**
 * Ops alert for a failed MCP debit (#1972, Reviewer A).
 *
 * When the debit RPC errors after a paid tool has already run, runMeteredTool still delivers the result and charges
 * 0. That is the right default, but a debit OUTAGE then turns every paid call into a free one, silently: the only
 * record is the mcp_call_log row (`debit_failed`), and the same database outage can stop that row being written.
 * This posts to the ops channel so a sustained failure is seen and reconciled against mcp_credit_ledger.
 *
 * Deduped to at most one post per tool per UTC hour:
 *   - in this instance, a memo stops a burst of failures from re-checking the store on every call;
 *   - across instances, shouldSendAlert(ops_alert_state) with the hour as the fingerprint, committed by sendOpsAlert
 *     only after Slack accepts the post. A store read failure fails OPEN (the alert is sent).
 * Never throws and never blocks the customer's result for more than ALERT_TIMEOUT_MS. No customer email in the post.
 */
import { sendOpsAlert } from '@/lib/ops-alert';
import { shouldSendAlert, fingerprint } from '@/lib/ops-alert-dedup';
import { getWriteClient } from '@/lib/supabase/server-clients';

export const ALERT_TIMEOUT_MS = 3000;

const sentThisHour = new Map<string, string>();

/** Exposed for tests. */
export function resetDebitFailureAlertMemo(): void {
  sentThisHour.clear();
}

const escapeHtml = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

export async function alertDebitFailed(
  info: { toolName: string; error: string; charge: number; payer: string; channel?: string | null },
  now: Date = new Date(),
): Promise<void> {
  const key = `mcp-debit-failed:${info.toolName}`;
  const hour = now.toISOString().slice(0, 13); // YYYY-MM-DDTHH, UTC
  if (sentThisHour.get(key) === hour) return;
  sentThisHour.set(key, hour);

  const work = (async () => {
    const print = fingerprint([key, hour]);
    let send = true;
    try {
      send = (await shouldSendAlert(getWriteClient(), key, print)).send;
    } catch {
      send = true; // fail open: losing the alert is worse than a duplicate
    }
    if (!send) return;
    const r = await sendOpsAlert({
      subject: `MCP debit failed: ${info.toolName} delivered free`,
      html: [
        `<p>The credit debit failed after <b>${escapeHtml(info.toolName)}</b> had already run. The customer got the result and was charged 0 (the debit did not confirm).</p>`,
        `<p>Error: <code>${escapeHtml(info.error.slice(0, 300))}</code></p>`,
        `<p>Would have charged ${info.charge} credit(s), payer ${escapeHtml(info.payer)}${info.channel ? `, channel ${escapeHtml(info.channel)}` : ''}.</p>`,
        '<p>Reconcile <code>mcp_call_log</code> rows with error_code <code>debit_failed</code> against <code>mcp_credit_ledger</code> (the RPC may have committed before the error). At most one alert per tool per hour.</p>',
      ].join(''),
      dedupe: { key, fingerprint: print },
    });
    if (!r.ok) {
      // Not delivered: log it, and forget the memo so the next failure in this hour tries again (the store was not
      // committed either, since sendOpsAlert commits the dedupe only after Slack accepts the post).
      console.error('[mcp/debit-failure-alert] ops alert not delivered:', r.error ?? 'unknown');
      if (sentThisHour.get(key) === hour) sentThisHour.delete(key);
    }
  })().catch((e) => {
    console.error('[mcp/debit-failure-alert] alert failed:', e instanceof Error ? e.message : e);
    if (sentThisHour.get(key) === hour) sentThisHour.delete(key); // not delivered: let the next failure retry
  });

  let timer: ReturnType<typeof setTimeout> | undefined;
  await Promise.race([work, new Promise<void>((resolve) => { timer = setTimeout(resolve, ALERT_TIMEOUT_MS); })]);
  if (timer) clearTimeout(timer);
}
