/** The regression token from an env var: cleaned of a trailing newline (real or literal) and quotes (2026-11-30). */
import { describe, it, expect } from 'vitest';
import { normalizeRegressionToken, isAuthFailure } from './chat-client';

const TOK = 'eyJlbWFpbCI6InJAZXhhbXBsZS5jb20ifQ.c2lnbmF0dXJl';

describe('normalizeRegressionToken', () => {
  it('a real trailing newline (and CRLF / spaces) is removed', () => {
    expect(normalizeRegressionToken(`${TOK}\n`)).toEqual({ token: TOK, changed: true, valid: true });
    expect(normalizeRegressionToken(`  ${TOK}\r\n`)).toMatchObject({ token: TOK, valid: true });
  });
  it('a LITERAL backslash-n (two characters, which trim keeps) is removed: the 202-character production value', () => {
    const raw = `${TOK}\\n`;
    expect(raw.length).toBe(TOK.length + 2);
    expect(raw.trim()).toBe(raw); // why .trim() alone was not enough
    expect(normalizeRegressionToken(raw)).toEqual({ token: TOK, changed: true, valid: true });
    expect(normalizeRegressionToken(`"${TOK}\\n"\n`)).toMatchObject({ token: TOK, valid: true });
  });
  it('a clean token is unchanged', () => {
    expect(normalizeRegressionToken(TOK)).toEqual({ token: TOK, changed: false, valid: true });
  });
  it('anything that is not token-shaped is invalid (never sent)', () => {
    expect(normalizeRegressionToken('')).toMatchObject({ valid: false });
    expect(normalizeRegressionToken('not a token')).toMatchObject({ valid: false });
    expect(normalizeRegressionToken(`${TOK}\\x`)).toMatchObject({ valid: false });
  });
});

describe('isAuthFailure', () => {
  it('401 and 403 are auth failures; other errors are not', () => {
    expect(isAuthFailure('HTTP 401')).toBe(true);
    expect(isAuthFailure('HTTP 403')).toBe(true);
    expect(isAuthFailure('HTTP 500')).toBe(false);
    expect(isAuthFailure('HTTP 4010')).toBe(false);
    expect(isAuthFailure(null)).toBe(false);
    // an upload refusal counts too (Reviewer A on #2803)
    expect(isAuthFailure('upload a.txt: HTTP 401')).toBe(true);
    expect(isAuthFailure('upload a.txt: HTTP 403 (redirect refused)')).toBe(true);
    expect(isAuthFailure('upload a.txt: HTTP 500')).toBe(false);
  });
});
