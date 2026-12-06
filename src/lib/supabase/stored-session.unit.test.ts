import { describe, it, expect } from 'vitest';
import { storedSupabaseSessionEmails } from './stored-session';

const store = (o: Record<string, string>) => ({ length: Object.keys(o).length, key: (i: number) => Object.keys(o)[i] ?? null, getItem: (k: string) => o[k] ?? null });

describe('storedSupabaseSessionEmails (no refresh, storage only)', () => {
  it('reads the account of the stored sb-<ref>-auth-token session', () => {
    expect(storedSupabaseSessionEmails(store({ 'sb-abcd-auth-token': JSON.stringify({ user: { email: 'B@Example.test ' } }) }))).toEqual(['b@example.test']);
  });
  it('ignores the code-verifier / user companions, other keys and junk', () => {
    expect(storedSupabaseSessionEmails(store({
      'sb-abcd-auth-token-code-verifier': '"x"', 'sb-abcd-auth-token-user': JSON.stringify({ user: { email: 'x@y.z' } }),
      mi_beta_email: 'a@b.c', 'sb-abcd-auth-token': 'not json',
    }))).toEqual([]);
    expect(storedSupabaseSessionEmails(null)).toEqual([]);
  });
});
