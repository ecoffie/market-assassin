import { describe, it, expect } from 'vitest';
import { clearStoredSupabaseSession, mindySupabaseStorageKey, storedSupabaseSessionEmails } from './stored-session';

const mem = (o: Record<string, string>) => ({ getItem: (k: string) => o[k] ?? null, removeItem: (k: string) => { delete o[k]; } });
const KEY = 'sb-abcd-auth-token';

describe('Mindy stored Supabase session (no refresh, Mindy project only)', () => {
  it('derives the key the way supabase-js does', () => {
    expect(mindySupabaseStorageKey('https://abcd.supabase.co')).toBe(KEY);
    expect(mindySupabaseStorageKey(undefined)).toBeNull();
  });
  it('reads only Mindy\'s key; another project\'s session is ignored', () => {
    expect(storedSupabaseSessionEmails(mem({ [KEY]: JSON.stringify({ user: { email: 'B@Example.test ' } }) }), KEY)).toEqual(['b@example.test']);
    expect(storedSupabaseSessionEmails(mem({ 'sb-planner-auth-token': JSON.stringify({ user: { email: 'x@y.z' } }) }), KEY)).toEqual([]);
    expect(storedSupabaseSessionEmails(mem({ [KEY]: 'not json' }), KEY)).toEqual([]);
    expect(storedSupabaseSessionEmails(null, KEY)).toEqual([]);
  });
  it('clear removes Mindy\'s session and companions, never another project\'s', () => {
    const o: Record<string, string> = { [KEY]: '{}', [`${KEY}-code-verifier`]: 'v', [`${KEY}-user`]: '{}', 'sb-planner-auth-token': '{}' };
    clearStoredSupabaseSession(mem(o), KEY);
    expect(Object.keys(o)).toEqual(['sb-planner-auth-token']);
  });
});
