/**
 * Persist every Contact sales / pilot application BEFORE it goes to Slack (/gov audit, 2026-11-30: the pilot
 * application reached Slack only, so a Slack outage or a missed message lost it).
 *
 * Stored in the existing `leads` table through the SERVER write client (the route runs server-side; its JSON column is `context`, there is
 * no `metadata` column). If `leads.email` turns out to be unique, a returning visitor's request is APPENDED to the
 * existing row's context.additional_requests; the earlier request is kept as it was.
 */
import type { SupabaseClient } from '@supabase/supabase-js';
import type { ContactSalesInput } from './contact-sales';

export function contactSalesLeadRecord(i: ContactSalesInput, nowIso: string) {
  return {
    email: i.email,
    name: i.name,
    company: i.company,
    source: i.interest === 'Government agency' ? 'contact-sales-gov' : 'contact-sales',
    context: {
      kind: 'contact_sales',
      interest: i.interest,
      team_size: i.teamSize,
      phone: i.phone ?? null,
      message: i.message,
      page: i.page ?? null,
      offer: i.offer ?? null,
      submitted_at: nowIso,
    },
  };
}

const isUniqueViolation = (e: { code?: string | null; message?: string | null } | null | undefined) =>
  !!e && (e.code === '23505' || /duplicate key value/i.test(e.message ?? ''));

/** Earlier request kept as it was; this one appended. */
export function appendRequest(existing: unknown, next: Record<string, unknown>): Record<string, unknown> {
  const base = existing && typeof existing === 'object' && !Array.isArray(existing) ? { ...(existing as Record<string, unknown>) } : {};
  const prior = Array.isArray(base.additional_requests) ? (base.additional_requests as unknown[]) : [];
  return { ...base, additional_requests: [...prior, next] };
}

export async function saveContactSalesLead(
  sb: Pick<SupabaseClient, 'from'> | null,
  i: ContactSalesInput,
  nowIso = new Date().toISOString(),
): Promise<{ ok: boolean; error?: string }> {
  if (!sb) return { ok: false, error: 'no database client' };
  const record = contactSalesLeadRecord(i, nowIso);
  const ins = await sb.from('leads').insert(record);
  if (!ins.error) return { ok: true };
  if (!isUniqueViolation(ins.error)) return { ok: false, error: ins.error.message };
  // The caller passes the SERVER write client: under RLS an anon read is null and an anon update matches 0 rows, both
  // without an error. So a missing row or 0 rows touched is a failure, never a silent success (Reviewer A on #2839).
  const { data, error: readErr } = await sb.from('leads').select('context').eq('email', i.email).maybeSingle();
  if (readErr) return { ok: false, error: readErr.message };
  if (!data) return { ok: false, error: 'unique violation but no existing lead row was readable' };
  const upd = await sb.from('leads').update({ context: appendRequest((data as { context?: unknown }).context, record.context) }).eq('email', i.email).select('email');
  if (upd.error) return { ok: false, error: upd.error.message };
  return upd.data && upd.data.length > 0 ? { ok: true } : { ok: false, error: 'request matched 0 lead rows' };
}
