import { describe, it, expect } from 'vitest';
import { parseTraceAccounts, traceAccountEnabled } from './trace-accounts';

describe('ASK_MINDY_TRACE_ACCOUNTS', () => {
  it('exact, case-insensitive emails only; wildcards and junk are rejected', () => {
    expect([...parseTraceAccounts(' Regression@GetMindy.ai , *, all, @x.com, a@b, ok@x.com ')]).toEqual(['regression@getmindy.ai', 'ok@x.com']);
    expect(parseTraceAccounts('*').size).toBe(0);
    expect(parseTraceAccounts(undefined).size).toBe(0);
  });
  it('enabled only for a listed verified email; default off', () => {
    const env = { ASK_MINDY_TRACE_ACCOUNTS: 'regression@getmindy.ai' };
    expect(traceAccountEnabled('REGRESSION@getmindy.ai', env)).toBe(true);
    expect(traceAccountEnabled('eric@getmindy.ai', env)).toBe(false);
    expect(traceAccountEnabled(null, env)).toBe(false);
    expect(traceAccountEnabled('regression@getmindy.ai', {})).toBe(false);
    expect(traceAccountEnabled('anyone@x.com', { ASK_MINDY_TRACE_ACCOUNTS: '*' })).toBe(false);
  });
});
