import { describe, expect, it } from 'vitest';
import { expiryFingerprint, type ExpiryFinding } from './expiry-watch';

const f = (o: Partial<ExpiryFinding> = {}): ExpiryFinding => ({
  email: 'a@example.com', briefingsAccess: 'paid', expiry: '2027-01-15', daysOut: 40, active: true, kind: 'lapsing', ...o,
} as ExpiryFinding);

describe('expiryFingerprint (entitlement-expiry dedupe)', () => {
  it('the same set one day later is the SAME condition (daysOut is not identity) — no daily repeat', () => {
    expect(expiryFingerprint([f({ daysOut: 40 })])).toBe(expiryFingerprint([f({ daysOut: 39 })]));
  });
  it('a new account, a changed date or a changed kind is new information', () => {
    const base = expiryFingerprint([f()]);
    expect(expiryFingerprint([f(), f({ email: 'b@example.com' })])).not.toBe(base);
    expect(expiryFingerprint([f({ expiry: '2027-02-15' })])).not.toBe(base);
    expect(expiryFingerprint([f({ kind: 'spurious' } as Partial<ExpiryFinding>)])).not.toBe(base);
  });
  it('entering the final week re-alerts once', () => {
    expect(expiryFingerprint([f({ daysOut: 8 })])).not.toBe(expiryFingerprint([f({ daysOut: 7 })]));
    expect(expiryFingerprint([f({ daysOut: 7 })])).toBe(expiryFingerprint([f({ daysOut: 2 })]));
  });
});
