/**
 * Linked-email owner authorization must use exact equality (.eq), never SQL LIKE/ILIKE.
 *
 * Regression: with .ilike('owner_email', owner), a user signed in as `sam_lee@example.com` or
 * `sam%lee@example.com` matched verified rows belonging to `samXlee@example.com` (because `_` and
 * `%` are SQL pattern wildcards), allowing cross-account billing portal access via `billedTo` and
 * cross-account unlinking.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';

type Row = { owner_email: string; linked_email: string; verified_at: string | null };

const state = vi.hoisted(() => ({
  rows: [] as Row[],
  ilikeCalled: false,
  countNull: false,
}));

function likeMatches(value: string, pattern: string): boolean {
  const escaped = pattern
    .replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
    .replace(/%/g, '.*')
    .replace(/_/g, '.');
  return new RegExp(`^${escaped}$`, 'i').test(value);
}

vi.mock('@supabase/supabase-js', () => ({
  createClient: () => ({
    from: (table: string) => {
      if (table === 'two_factor_codes') {
        return {
          select: () => ({
            eq: () => ({
              gte: () => ({
                is: () => ({
                  limit: () => ({
                    maybeSingle: async () => ({ data: null, error: null }),
                  }),
                }),
              }),
            }),
          }),
          insert: async () => ({ error: null }),
        };
      }
      // account_linked_emails
      let op: 'select' | 'delete' = 'select';
      let headCount = false;
      const preds: Array<(r: Row) => boolean> = [];
      const exec = () => {
        const matched = state.rows.filter((r) => preds.every((fn) => fn(r)));
        if (op === 'delete') {
          state.rows = state.rows.filter((r) => !preds.every((fn) => fn(r)));
          return { data: null, error: null };
        }
        if (headCount) {
          return { count: state.countNull ? null : matched.length, error: null };
        }
        return { data: matched, error: null };
      };
      const q = {
        select: (_cols: string, opts?: { count?: string; head?: boolean }) => {
          op = 'select';
          headCount = Boolean(opts?.head);
          return q;
        },
        delete: () => {
          op = 'delete';
          return q;
        },
        upsert: async () => ({ error: null }),
        limit: () => q,
        eq: (col: keyof Row, val: string) => {
          preds.push((r) => r[col] === val);
          return q;
        },
        ilike: (col: keyof Row, pat: string) => {
          state.ilikeCalled = true;
          preds.push((r) => typeof r[col] === 'string' && likeMatches(r[col] as string, pat));
          return q;
        },
        not: (col: keyof Row, _op: string, val: null) => {
          preds.push((r) => r[col] !== val);
          return q;
        },
        maybeSingle: async () => {
          const res = exec();
          const list = (res.data as Row[] | null) ?? [];
          return { data: list[0] ?? null, error: res.error };
        },
        then: (res: (v: unknown) => void) => res(exec()),
      };
      return q;
    },
  }),
}));

vi.mock('@/lib/send-email', () => ({ sendEmail: vi.fn(async () => true) }));
vi.mock('@/lib/auth/two-factor-secret', () => ({ twoFactorSecret: () => 'test-secret' }));

import { getLinkedEmails, requestEmailLink, unlinkEmail } from './linked-emails';

beforeEach(() => {
  state.rows = [
    { owner_email: 'samxlee@example.com', linked_email: 'victim-billing@example.com', verified_at: '2025-01-15T00:00:00Z' },
    { owner_email: 'sam123lee@example.com', linked_email: 'other-billing@example.com', verified_at: '2025-01-15T00:00:00Z' },
    { owner_email: 'sam_lee@example.com', linked_email: 'own-billing@example.com', verified_at: '2025-01-15T00:00:00Z' },
  ];
  state.ilikeCalled = false;
  state.countNull = false;
});

describe('linked-emails exact owner matching (no SQL wildcard leakage)', () => {
  it('underscore in owner email (sam_lee@) never matches samxlee@ linked rows', async () => {
    const emails = await getLinkedEmails('sam_lee@example.com');
    expect(emails).toEqual(['sam_lee@example.com', 'own-billing@example.com']);
    expect(emails).not.toContain('victim-billing@example.com');
    expect(state.ilikeCalled).toBe(false);
  });

  it('percent wildcard in owner email (sam%lee@) never matches samxlee@ or sam123lee@ rows', async () => {
    const emails = await getLinkedEmails('sam%lee@example.com');
    expect(emails).toEqual(['sam%lee@example.com']);
    expect(state.ilikeCalled).toBe(false);
  });

  it('unlinkEmail with underscore never deletes another owner’s link', async () => {
    await unlinkEmail('sam_lee@example.com', 'victim-billing@example.com');
    expect(state.rows.some((r) => r.owner_email === 'samxlee@example.com' && r.linked_email === 'victim-billing@example.com')).toBe(true);
    expect(state.ilikeCalled).toBe(false);
  });

  it('requestEmailLink uses exact equality and fails closed when link count is unknown (null) without sending OTP', async () => {
    const { sendEmail } = await import('@/lib/send-email');
    vi.mocked(sendEmail).mockClear();
    state.countNull = true;
    const res = await requestEmailLink('sam_lee@example.com', 'new-target@example.com');
    expect(res).toEqual({ ok: false, reason: 'error', error: 'Unable to verify linked email count' });
    expect(vi.mocked(sendEmail)).not.toHaveBeenCalled();
    expect(state.ilikeCalled).toBe(false);
  });

  it('getLinkedEmails ignores rows missing owner_email (defense in depth)', async () => {
    state.rows.push({ owner_email: '', linked_email: 'stranger@example.com', verified_at: '2025-01-15T00:00:00Z' });
    const emails = await getLinkedEmails('sam_lee@example.com');
    expect(emails).not.toContain('stranger@example.com');
  });
});
