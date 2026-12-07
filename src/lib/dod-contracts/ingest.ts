/**
 * Ingest one Department of War daily contract announcement email (received by Resend on Mindy's inbound address)
 * into dod_contract_announcements (the email, always) and dod_contract_awards (one row per paragraph).
 *
 * Award ingestion requires an explicitly configured sender domain and trusted receiving service.
 * Rejected deliveries use a separate, provider-keyed quarantine and never modify accepted awards.
 * Accepted deliveries deduplicate by Message-ID, or by provider id when Message-ID is absent.
 */
import { createHash } from 'node:crypto';
import { htmlToText, parseAnnouncement, PARSER_VERSION, type AwardParagraph } from './parse';

export interface InboundEmail {
  provider_email_id: string;
  message_id: string;
  from: string;
  to: string[];
  subject: string;
  received_at: string;
  text: string | null;
  html: string | null;
  headers: Record<string, string> | null;
}

export type AnnouncementStatus = 'accepted' | 'quarantined';

export interface AnnouncementRow {
  id: string;
  message_id: string;
  provider_email_id: string;
  from_address: string;
  subject: string;
  received_at: string;
  status: AnnouncementStatus;
  quarantine_reason: string | null;
  announcement_date: string | null;
  body_text: string;
  parser_version: string;
  paragraphs_total: number | null;
  paragraphs_parsed: number | null;
  paragraphs_partial: number | null;
  paragraphs_unparsed: number | null;
}

export interface AwardRow extends Omit<AwardParagraph, 'contractors'> {
  id: string;
  announcement_id: string;
  announcement_date: string | null;
  contractors: AwardParagraph['contractors'];
  parser_version: string;
}

export interface AnnouncementStore {
  upsertAnnouncement(row: AnnouncementRow): Promise<void>;
  replaceAwards(announcementId: string, rows: AwardRow[]): Promise<void>;
}

export function senderDomains(env: Record<string, string | undefined> = process.env): string[] {
  const v = env.DOD_ANNOUNCEMENT_SENDER_DOMAINS;
  return (v ?? '').split(',').map((d) => d.trim().toLowerCase()).filter(Boolean);
}

const sha = (s: string) => createHash('sha256').update(s).digest('hex').slice(0, 32);
const addr = (from: string) => (from.match(/<([^>]+)>/)?.[1] ?? from).trim().toLowerCase();
const domainOf = (email: string) => email.split('@')[1] ?? '';
const onList = (domain: string, list: string[]) => list.some((d) => domain === d || domain.endsWith(`.${d}`));

/** Why an email is not a trusted announcement, or null if it is. */
export function quarantineReason(email: InboundEmail, allow: string[], authservId?: string): string | null {
  const from = addr(email.from);
  const domain = domainOf(from);
  if (!allow.length) return 'sender allowlist is not configured';
  if (!onList(domain, allow)) return 'sender is not on the allowlist';
  const expected = authservId?.trim().toLowerCase();
  if (!expected || !/^[a-z0-9.-]+$/.test(expected)) return 'trusted Authentication-Results service is not configured';
  const authHeaders = Object.entries(email.headers ?? {}).filter(([name]) => name.toLowerCase() === 'authentication-results');
  if (authHeaders.length !== 1 || !authHeaders[0][1]) return 'no single Authentication-Results header: DKIM cannot be checked';
  const [reported, ...results] = authHeaders[0][1].split(';');
  const service = reported.trim().toLowerCase().match(/^([a-z0-9.-]+)(?:\s+\d+)?$/)?.[1];
  if (service !== expected) return 'Authentication-Results service is not trusted';
  const passes = results.flatMap((result) => {
    const value = result.replace(/\([^()]*\)/g, ' ').trim();
    if (/[()"]/.test(value) || !/^dkim\s*=\s*pass(?:\s|$)/i.test(value)) return [];
    const signingDomain = value.match(/(?:^|\s)header\.d\s*=\s*([a-z0-9.-]+)(?=\s|$)/i)?.[1];
    return signingDomain ? [signingDomain.toLowerCase()] : [];
  });
  if (!passes.some((d) => onList(d, allow) && (domain === d || domain.endsWith(`.${d}`) || d.endsWith(`.${domain}`))))
    return `no dkim=pass for ${domain}`;
  if (!/\bcontracts?\s+for\b/i.test(email.subject)) return `subject "${email.subject.slice(0, 80)}" is not a contract announcement`;
  return null;
}

export async function ingestAnnouncementEmail(store: AnnouncementStore, email: InboundEmail, env: Record<string, string | undefined> = process.env) {
  const body = email.text?.trim() ? email.text : email.html ? htmlToText(email.html) : '';
  const reason = quarantineReason(email, senderDomains(env), env.DOD_ANNOUNCEMENT_AUTHSERV_ID) ?? (body ? null : 'empty body');
  const id = reason
    ? sha(`quarantine:${email.provider_email_id}`)
    : sha(email.message_id ? `accepted:message:${email.message_id}` : `accepted:provider:${email.provider_email_id}`);
  const parsed = reason ? null : parseAnnouncement(body, email.subject);
  const row: AnnouncementRow = {
    id, message_id: email.message_id, provider_email_id: email.provider_email_id, from_address: addr(email.from),
    subject: email.subject, received_at: email.received_at, status: reason ? 'quarantined' : 'accepted', quarantine_reason: reason,
    announcement_date: parsed?.announcement_date ?? null, body_text: body, parser_version: PARSER_VERSION,
    // A quarantined email is not parsed, so its counts are unknown (null), never 0.
    paragraphs_total: parsed ? parsed.counts.total : null, paragraphs_parsed: parsed ? parsed.counts.parsed : null,
    paragraphs_partial: parsed ? parsed.counts.partial : null, paragraphs_unparsed: parsed ? parsed.counts.unparsed : null,
  };
  await store.upsertAnnouncement(row);
  if (!parsed) return { id, status: row.status, reason, awards: 0 };
  const awards: AwardRow[] = parsed.paragraphs.map((p) => ({
    ...p, id: sha(`${id}:${p.ordinal}`), announcement_id: id, announcement_date: parsed.announcement_date, parser_version: PARSER_VERSION,
  }));
  await store.replaceAwards(id, awards);
  return { id, status: row.status, reason: null, awards: awards.length, counts: parsed.counts };
}

/** Supabase-backed store (service role). Awards for one announcement are replaced together on re-parse. */
export function supabaseAnnouncementStore(client: {
  from(table: string): {
    upsert(rows: unknown, opts: { onConflict: string; ignoreDuplicates?: boolean }): PromiseLike<{ error: { message: string } | null }>;
    delete(): { eq(col: string, v: string): PromiseLike<{ error: { message: string } | null }> };
  };
}): AnnouncementStore {
  return {
    async upsertAnnouncement(row) {
      const { error } = await client.from('dod_contract_announcements').upsert(row, { onConflict: 'id', ignoreDuplicates: row.status === 'quarantined' });
      if (error) throw new Error(`dod_contract_announcements upsert: ${error.message}`);
    },
    async replaceAwards(announcementId, rows) {
      const del = await client.from('dod_contract_awards').delete().eq('announcement_id', announcementId);
      if (del.error) throw new Error(`dod_contract_awards delete: ${del.error.message}`);
      if (!rows.length) return;
      const { error } = await client.from('dod_contract_awards').upsert(rows, { onConflict: 'id' });
      if (error) throw new Error(`dod_contract_awards upsert: ${error.message}`);
    },
  };
}
