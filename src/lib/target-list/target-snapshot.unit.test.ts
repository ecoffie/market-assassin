/**
 * Server-signed target snapshot (2026-12-05). Only a snapshot that verifies (signature, expiry, issued to
 * the verified caller, for the row being saved) yields saved values; everything else yields all-NULL.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { createHmac } from 'crypto';
import {
  buildTargetSnapshotPayload, signTargetSnapshot, verifyTargetSnapshot, spendFieldsFromSnapshot,
  snapshotTokenForRow, snapshotForRow, signTargetUndo, TARGET_UNDO_PURPOSE, rowKeyForTmrRow, targetRowKey, TARGET_SNAPSHOT_TTL_MS, NULL_SPEND_FIELDS,
} from './target-snapshot';

const NOW = Date.UTC(2026, 11, 5, 12);
const ME = 'pro@example.com';
const WINDOW = 'FY2023–2025 (3 fiscal years)';
const SCOPE = 'NAICS 484230';

const rollup = {
  contractingOffice: 'Federal Energy Regulatory Commission',
  name: 'Federal Energy Regulatory Commission',
  subAgency: 'Federal Energy Regulatory Commission',
  parentAgency: '',
  totalSpending: 9_000_000,
  savedTotalSpending: 9_000_000,
  totalSpendingBasis: 'agency_category' as const,
  totalSpendingWindow: WINDOW,
  topPrimes: [{ name: 'Leidos', matched_level: 'department' as const, matched_name: 'Department of Energy' }],
};
const office = { ...rollup, contractingOffice: 'FERC OFFICE OF ACQUISITION', totalSpendingBasis: 'office_sampled' as const, totalSpending: 2_000_000, savedTotalSpending: null };
// What the drawer / modal send for that row.
const sentKey = (r: typeof rollup) => targetRowKey({ office_name: r.contractingOffice || r.name, sub_agency_name: r.subAgency || null, agency_name: r.parentAgency || r.subAgency || r.name });

beforeEach(() => { vi.stubEnv('TWO_FACTOR_SECRET', 'test-secret-1'); vi.stubEnv('ADMIN_PASSWORD', 'admin-secret'); });
afterEach(() => { vi.unstubAllEnvs(); });

const tokenFor = (row: typeof rollup, scope: string | null = SCOPE, email = ME, now = NOW) =>
  signTargetSnapshot(buildTargetSnapshotPayload(row, { email, scopeLabel: scope, now }));

describe('snapshot contents come from server data only', () => {
  it('an agency_category row carries its total, window and the given (stored) scope', () => {
    const p = buildTargetSnapshotPayload(rollup, { email: ME, scopeLabel: SCOPE, now: NOW });
    expect(p).toMatchObject({ v: 2, email: ME, basis: 'agency_category', total_spending: 9_000_000, total_spending_window: WINDOW, total_spending_scope: SCOPE });
    expect(p.exp - p.iat).toBe(TARGET_SNAPSHOT_TTL_MS);
    expect(p.incumbents).toEqual([{ name: 'Leidos', matched_level: 'department', matched_name: 'Department of Energy' }]);
  });
  it('an office row carries NULL total (sampled), even with a scope', () => {
    const p = buildTargetSnapshotPayload(office, { email: ME, scopeLabel: SCOPE, now: NOW });
    expect([p.total_spending, p.total_spending_window, p.total_spending_scope]).toEqual([null, null, null]);
  });
  it('no stored scope → NULL total', () => {
    expect(buildTargetSnapshotPayload(rollup, { email: ME, scopeLabel: null, now: NOW }).total_spending).toBeNull();
  });
  it('the row key matches what the save paths send', () => {
    expect(rowKeyForTmrRow(rollup)).toBe(sentKey(rollup));
  });
  it('no verified caller → no snapshot', () => {
    expect(snapshotTokenForRow(rollup, { email: null, scopeLabel: SCOPE, now: NOW })).toBeNull();
  });
});

describe('row key is a structured tuple (v2)', () => {
  it('names containing "|" cannot shift a field boundary onto a different target', () => {
    const a = targetRowKey({ office_name: 'ALPHA|BRAVO', sub_agency_name: 'CHARLIE', agency_name: 'D' });
    const b = targetRowKey({ office_name: 'ALPHA', sub_agency_name: 'BRAVO|CHARLIE', agency_name: 'D' });
    expect(['ALPHA|BRAVO', 'CHARLIE', 'D', ''].join('|')).toBe(['ALPHA', 'BRAVO|CHARLIE', 'D', ''].join('|')); // the old collision
    expect(a).not.toBe(b);
    const rowA = { ...rollup, contractingOffice: 'ALPHA|BRAVO', subAgency: 'CHARLIE', parentAgency: 'D' };
    const r = verifyTargetSnapshot(tokenFor(rowA), { email: ME, rowKey: b, now: NOW + 1 });
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.reason).toBe('wrong_row');
  });

  it('a v1 token (old purpose, "|" row key) is rejected', () => {
    const v1 = { ...buildTargetSnapshotPayload(rollup, { email: ME, scopeLabel: SCOPE, now: NOW }), v: 1,
      rowKey: ['FEDERAL ENERGY REGULATORY COMMISSION', 'FEDERAL ENERGY REGULATORY COMMISSION', 'FEDERAL ENERGY REGULATORY COMMISSION'].join('|') };
    const body = Buffer.from(JSON.stringify(v1)).toString('base64url');
    const underV1 = `${body}.${createHmac('sha256', 'test-secret-1').update(`target-snapshot:v1.${body}`).digest('base64url')}`;
    const underV2 = `${body}.${createHmac('sha256', 'test-secret-1').update(`target-snapshot:v2.${body}`).digest('base64url')}`;
    expect(verifyTargetSnapshot(underV1, { email: ME, rowKey: v1.rowKey, now: NOW + 1 })).toEqual({ ok: false, reason: 'bad_signature' });
    expect(verifyTargetSnapshot(underV2, { email: ME, rowKey: v1.rowKey, now: NOW + 1 })).toEqual({ ok: false, reason: 'malformed' });
  });
});

describe('verification', () => {
  const ctx = { email: ME, rowKey: sentKey(rollup), now: NOW + 1000 };

  it('valid → the snapshot values', () => {
    expect(spendFieldsFromSnapshot(tokenFor(rollup), { ...ctx, logPrefix: '[t]' })).toEqual({
      total_spending: 9_000_000, total_spending_window: WINDOW, total_spending_scope: SCOPE,
      incumbents: [{ name: 'Leidos', matched_level: 'department', matched_name: 'Department of Energy' }],
    });
  });

  // No ADMIN_PASSWORD fallback (Reviewers A + B on #3021; Eric: "drop the fallback").
  it('a token MACed with ADMIN_PASSWORD never verifies', () => {
    vi.stubEnv('TWO_FACTOR_SECRET', 'admin-secret'); // simulate a token signed with the admin password value
    const t = tokenFor(rollup);
    vi.stubEnv('TWO_FACTOR_SECRET', 'test-secret-1');
    expect(verifyTargetSnapshot(t, ctx).ok).toBe(false);
  });

  it('without TWO_FACTOR_SECRET nothing is signed or verified, even when ADMIN_PASSWORD is set', () => {
    const t = tokenFor(rollup); // signed with test-secret-1
    vi.stubEnv('TWO_FACTOR_SECRET', '');
    expect(snapshotForRow(rollup as never, { email: ctx.email, scopeLabel: SCOPE }).token).toBeNull();
    expect(verifyTargetSnapshot(t, ctx).ok).toBe(false);
    expect(() => signTargetSnapshot({ v: 2 } as never)).toThrow(/TWO_FACTOR_SECRET\)/);
    // A token MACed with the admin-password value must not verify when TWO_FACTOR_SECRET is unset and
    // ADMIN_PASSWORD holds that value (no legacy password-signed acceptance in that configuration).
    vi.stubEnv('TWO_FACTOR_SECRET', 'admin-secret');
    const adminSigned = tokenFor(rollup);
    vi.stubEnv('TWO_FACTOR_SECRET', '');
    vi.stubEnv('ADMIN_PASSWORD', 'admin-secret');
    expect(verifyTargetSnapshot(adminSigned, ctx).ok).toBe(false);
  });

  it('undo receipts follow the same rule: no ADMIN_PASSWORD fallback for signing or verifying', () => {
    const deleted = {
      office_name: rollup.contractingOffice ?? rollup.name, sub_agency_name: rollup.subAgency ?? null,
      agency_name: rollup.parentAgency ?? null, office_code: (rollup as { officeId?: string }).officeId ?? null,
      total_spending: 9_000_000, total_spending_window: WINDOW, total_spending_scope: SCOPE, incumbents: [],
    };
    // With the real secret a receipt is issued and verifies under the undo purpose.
    const receipt = signTargetUndo(deleted, { email: ctx.email, now: NOW });
    expect(receipt).toBeTruthy();
    // A receipt MACed with the admin-password value never verifies.
    vi.stubEnv('TWO_FACTOR_SECRET', 'admin-secret');
    const forged = signTargetUndo(deleted, { email: ctx.email, now: NOW });
    vi.stubEnv('TWO_FACTOR_SECRET', 'test-secret-1');
    const undoCtx = { email: ctx.email, rowKey: targetRowKey({ office_name: deleted.office_name, sub_agency_name: deleted.sub_agency_name, agency_name: deleted.agency_name, office_code: deleted.office_code }), now: NOW + 1000, purpose: TARGET_UNDO_PURPOSE };
    expect(verifyTargetSnapshot(receipt as string, undoCtx).ok).toBe(true);
    expect(verifyTargetSnapshot(forged as string, undoCtx).ok).toBe(false);
    // Without TWO_FACTOR_SECRET no receipt is issued, even when ADMIN_PASSWORD is set.
    vi.stubEnv('TWO_FACTOR_SECRET', '');
    expect(signTargetUndo(deleted, { email: ctx.email, now: NOW })).toBeNull();
  });

  it.each([
    ['bad signature', () => tokenFor(rollup).replace(/.$/, (c) => (c === 'A' ? 'B' : 'A')), 'bad_signature'],
    ['tampered amount', () => {
      const [, sig] = tokenFor(rollup).split('.');
      const forged = Buffer.from(JSON.stringify({ ...buildTargetSnapshotPayload(rollup, { email: ME, scopeLabel: SCOPE, now: NOW }), total_spending: 9e12 })).toString('base64url');
      return `${forged}.${sig}`;
    }, 'bad_signature'],
    ['a different secret', () => { vi.stubEnv('TWO_FACTOR_SECRET', 'attacker'); vi.stubEnv('ADMIN_PASSWORD', 'attacker'); const t = tokenFor(rollup); vi.stubEnv('TWO_FACTOR_SECRET', 'test-secret-1'); vi.stubEnv('ADMIN_PASSWORD', 'admin-secret'); return t; }, 'bad_signature'],
    ['signed without the purpose prefix (session-token style)', () => {
      const body = Buffer.from(JSON.stringify(buildTargetSnapshotPayload(rollup, { email: ME, scopeLabel: SCOPE, now: NOW }))).toString('base64url');
      return `${body}.${createHmac('sha256', 'test-secret-1').update(body).digest('base64url')}`;
    }, 'bad_signature'],
    ['expired', () => tokenFor(rollup, SCOPE, ME, NOW - TARGET_SNAPSHOT_TTL_MS - 1), 'expired'],
    ['issued to another email', () => tokenFor(rollup, SCOPE, 'other@example.com'), 'wrong_email'],
    ['for another row', () => tokenFor({ ...rollup, contractingOffice: 'SOMEWHERE ELSE' }), 'wrong_row'],
    ['garbage', () => 'not-a-token', 'malformed'],
  ])('%s → rejected, all four fields NULL', (_label, make, reason) => {
    const token = (make as () => string)();
    const r = verifyTargetSnapshot(token, ctx);
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.reason).toBe(reason);
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    expect(spendFieldsFromSnapshot(token, { ...ctx, logPrefix: '[t]' })).toEqual(NULL_SPEND_FIELDS);
    warn.mockRestore();
  });

  it('missing snapshot → NULL (a client-supplied amount elsewhere is never read)', () => {
    expect(spendFieldsFromSnapshot(undefined, { ...ctx, logPrefix: '[t]' })).toEqual(NULL_SPEND_FIELDS);
  });
});
