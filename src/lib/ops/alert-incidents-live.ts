/**
 * Production wiring for the ops alert policy (src/lib/ops/alert-incidents.ts): the Supabase incident store plus
 * sendOpsAlert as the sender (which records every post in ops_alert_fires with its incident key).
 * Returns null when there is no Supabase configuration, so callers can fall back to a plain sendOpsAlert.
 */
import { createSupabaseIncidentStore } from '@/lib/cron/watchdog-incident-store';
import { sendOpsAlert } from '@/lib/ops-alert';
import { getWriteClient } from '@/lib/supabase/server-clients';
import type { OpsDeps } from './alert-incidents';

export function liveOpsDeps(now = new Date()): OpsDeps | null {
  if (!process.env.NEXT_PUBLIC_SUPABASE_URL || !process.env.SUPABASE_SERVICE_ROLE_KEY) return null;
  return {
    store: createSupabaseIncidentStore(getWriteClient()),
    send: (m) => sendOpsAlert({ subject: m.subject, html: m.html, alertKey: m.alertKey, incidentKey: m.incidentKey }),
    now,
  };
}
