import { describe, expect, it } from 'vitest';
import { appendRequest, contactSalesLeadRecord, saveContactSalesLead } from './contact-sales-store';
import type { ContactSalesInput } from './contact-sales';

const input: ContactSalesInput = { name: 'Buyer', email: 'buyer@example.gov', company: 'Example Office', teamSize: '2–10', interest: 'Government agency', message: 'Pilot please' };

function fakeDb(opts: { insertError?: { code?: string; message: string } | null; existing?: unknown }) {
  const calls = { inserts: [] as unknown[], updates: [] as Array<Record<string, unknown>> };
  const db = {
    from: () => ({
      insert: async (r: unknown) => { calls.inserts.push(r); return { error: opts.insertError ?? null }; },
      select: () => ({ eq: () => ({ maybeSingle: async () => ({ data: { context: opts.existing ?? null }, error: null }) }) }),
      update: (p: Record<string, unknown>) => ({ eq: async () => { calls.updates.push(p); return { error: null }; } }),
    }),
  };
  return { db: db as never, calls };
}

describe('contact-sales leads persistence', () => {
  it('record uses the leads columns (context, not metadata) and tags government applications', () => {
    const r = contactSalesLeadRecord(input, '2026-11-30T00:00:00Z');
    expect(r).toMatchObject({ email: 'buyer@example.gov', company: 'Example Office', source: 'contact-sales-gov' });
    expect(r.context).toMatchObject({ kind: 'contact_sales', interest: 'Government agency', message: 'Pilot please' });
    expect(contactSalesLeadRecord({ ...input, interest: 'Team plan' }, 'x').source).toBe('contact-sales');
  });

  it('saves with one insert', async () => {
    const { db, calls } = fakeDb({});
    expect(await saveContactSalesLead(db, input)).toEqual({ ok: true });
    expect(calls.inserts).toHaveLength(1);
  });

  it('a returning visitor (unique email) is appended, the earlier request kept', async () => {
    const { db, calls } = fakeDb({ insertError: { code: '23505', message: 'duplicate key value' }, existing: { message: 'First' } });
    expect((await saveContactSalesLead(db, input)).ok).toBe(true);
    const ctx = calls.updates[0].context as Record<string, unknown>;
    expect(ctx.message).toBe('First');
    expect((ctx.additional_requests as Array<{ message: string }>)[0].message).toBe('Pilot please');
  });

  it('other errors and no client are reported, never thrown', async () => {
    expect(await saveContactSalesLead(fakeDb({ insertError: { code: '42703', message: 'no column' } }).db, input)).toEqual({ ok: false, error: 'no column' });
    expect((await saveContactSalesLead(null, input)).ok).toBe(false);
  });

  it('appendRequest keeps every earlier request', () => {
    expect(appendRequest(appendRequest({ a: 1 }, { b: 2 }), { c: 3 })).toEqual({ a: 1, additional_requests: [{ b: 2 }, { c: 3 }] });
  });
});
