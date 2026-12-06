import { describe, expect, it } from 'vitest';
import { ingestAnnouncementEmail, quarantineReason, type AnnouncementRow, type AnnouncementStore, type AwardRow, type InboundEmail } from './ingest';

// SYNTHETIC email (see parse.unit.test.ts). The real sender domain and header shape are confirmed from the first
// received email before the allowlist default is trusted.
const PARA = 'Sample Marine Services LLC,* Norfolk, Virginia, is awarded a $12,500,000 firm-fixed-price contract for ship repair. Work will be performed in Norfolk, Virginia, and is expected to be completed by June 30, 2027. This contract was competitively procured via the Navy Electronic Commerce Online website, with three offers received. Naval Sea Systems Command, Washington, D.C., is the contracting activity (N00024-26-C-4312).';
const good: InboundEmail = {
  provider_email_id: 'em_1', message_id: '<abc@govdelivery.com>', from: 'U.S. Department of War <war@public.govdelivery.com>',
  to: ['dod-contracts@inbound.example'], subject: 'Contracts for March 4, 2025', received_at: '2025-03-04T22:05:00Z',
  text: `Contracts for March 4, 2025\n\nNAVY\n\n${PARA}\n`, html: null,
  headers: { 'Authentication-Results': 'mx.resend.com; spf=pass smtp.mailfrom=public.govdelivery.com; dkim=pass header.d=govdelivery.com; dmarc=pass' },
};

function memStore() {
  const announcements = new Map<string, AnnouncementRow>();
  const awards = new Map<string, AwardRow[]>();
  const store: AnnouncementStore = {
    async upsertAnnouncement(r) { announcements.set(r.id, r); },
    async replaceAwards(id, rows) { awards.set(id, rows); },
  };
  return { store, announcements, awards };
}

describe('quarantineReason', () => {
  const allow = ['govdelivery.com', 'war.gov'];
  it('accepts an allowlisted sender with a matching DKIM pass and a release subject', () => {
    expect(quarantineReason(good, allow)).toBe(null);
  });
  it('quarantines a sender off the list, a missing header, a failed or mismatched DKIM, and another subject', () => {
    expect(quarantineReason({ ...good, from: 'press@evil.example' }, allow)).toMatch(/not on the allowlist/);
    expect(quarantineReason({ ...good, headers: null }, allow)).toMatch(/no Authentication-Results/);
    expect(quarantineReason({ ...good, headers: { 'authentication-results': 'dkim=fail header.d=govdelivery.com' } }, allow)).toMatch(/no dkim=pass/);
    expect(quarantineReason({ ...good, headers: { 'authentication-results': 'dkim=pass header.d=evil.example' } }, allow)).toMatch(/no dkim=pass/);
    expect(quarantineReason({ ...good, subject: 'Weekly newsletter' }, allow)).toMatch(/not a contract announcement/);
  });
});

describe('ingestAnnouncementEmail', () => {
  const env = { DOD_ANNOUNCEMENT_SENDER_DOMAINS: 'govdelivery.com' };
  it('stores the email and one award row per paragraph', async () => {
    const m = memStore();
    const r = await ingestAnnouncementEmail(m.store, good, env);
    expect(r).toMatchObject({ status: 'accepted', awards: 1 });
    const a = m.announcements.get(r.id)!;
    expect(a).toMatchObject({ announcement_date: '2025-03-04', paragraphs_total: 1, paragraphs_parsed: 1, status: 'accepted' });
    expect(m.awards.get(r.id)![0]).toMatchObject({ component: 'NAVY', amount_usd: 12500000, offers_received: 3, primary_contract_number: 'N00024-26-C-4312' });
  });
  it('is idempotent on redelivery', async () => {
    const m = memStore();
    const a = await ingestAnnouncementEmail(m.store, good, env);
    const b = await ingestAnnouncementEmail(m.store, { ...good, provider_email_id: 'em_2' }, env);
    expect(b.id).toBe(a.id);
    expect(m.announcements.size).toBe(1);
    expect(m.awards.get(a.id)).toHaveLength(1);
  });
  it('a forged email is kept for review but writes no awards', async () => {
    const m = memStore();
    const r = await ingestAnnouncementEmail(m.store, { ...good, from: 'fake@evil.example', message_id: '<x@evil>' }, env);
    expect(r).toMatchObject({ status: 'quarantined', awards: 0 });
    expect(m.awards.size).toBe(0);
    expect(m.announcements.get(r.id)!.quarantine_reason).toMatch(/allowlist/);
    expect(m.announcements.get(r.id)!.paragraphs_total).toBe(null);
  });
});
