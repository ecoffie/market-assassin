import { describe, expect, it } from 'vitest';
import { execFileSync } from 'node:child_process';
import path from 'node:path';
import {
  buildTermsRegex,
  parseExpectedTerms,
  resolveChatV2E2EConfig,
} from '../../scripts/verify-chat-v2-e2e.mjs';

describe('verify-chat-v2-e2e config', () => {
  it('parses comma-separated pursuit terms and rejects empty lists', () => {
    expect(parseExpectedTerms(undefined)).toEqual([]);
    expect(parseExpectedTerms(' ,  , ')).toEqual([]);
    expect(parseExpectedTerms(' Alpha Pursuit , Beta (C++),Gamma ')).toEqual([
      'Alpha Pursuit',
      'Beta (C++)',
      'Gamma',
    ]);
    expect(() => buildTermsRegex([])).toThrow(/at least one/i);
  });

  it('escapes regex metacharacters in configured pursuit terms', () => {
    const re = buildTermsRegex(['Beta (C++)', 'NAICS 541.512']);
    expect(re.test('Tracking beta (c++) this quarter')).toBe(true);
    expect(re.test('NAICS 541X512')).toBe(false);
    expect(re.test('NAICS 541.512')).toBe(true);
  });

  it('fails closed when USER_A, USER_B_EMPTY, or USER_A_TERMS is missing or invalid', () => {
    expect(
      resolveChatV2E2EConfig(
        {
          CHAT_V2_E2E_USER_A: 'a@example.com',
          CHAT_V2_E2E_USER_B_EMPTY: 'b@example.com',
        },
        {},
      ),
    ).toEqual({
      ok: false,
      error: expect.stringMatching(/CHAT_V2_E2E_USER_A_TERMS/),
    });

    expect(
      resolveChatV2E2EConfig(
        {
          CHAT_V2_E2E_USER_A: 'a@example.com',
          CHAT_V2_E2E_USER_B_EMPTY: 'b@example.com',
          CHAT_V2_E2E_USER_A_TERMS: ' , ',
        },
        {},
      ),
    ).toEqual({
      ok: false,
      error: expect.stringMatching(/CHAT_V2_E2E_USER_A_TERMS/),
    });

    expect(
      resolveChatV2E2EConfig(
        {
          CHAT_V2_E2E_USER_A: 'same@example.com',
          CHAT_V2_E2E_USER_B_EMPTY: 'same@example.com',
          CHAT_V2_E2E_USER_A_TERMS: 'Orion Program',
        },
        {},
      ),
    ).toEqual({
      ok: false,
      error: expect.stringMatching(/distinct CHAT_V2_E2E_USER_A/),
    });
  });

  it('drives both grounding and isolation regexes from configured terms without false passes', () => {
    const cfg = resolveChatV2E2EConfig(
      {
        CHAT_V2_E2E_USER_A: 'UserA@Example.com',
        CHAT_V2_E2E_USER_B_EMPTY: 'UserB@Example.com',
        CHAT_V2_E2E_USER_A_TERMS: 'Orion Radar, W911-26-R-0009',
      },
      {},
    );
    expect(cfg.ok).toBe(true);
    if (!cfg.ok) return;

    // Grounding matches User A's configured terms and rejects unrelated answers
    expect(cfg.groundingRe.test('Your pipeline includes Orion Radar.')).toBe(true);
    expect(cfg.groundingRe.test('Your pipeline includes engineering and software.')).toBe(false);

    // Isolation catches leaks of User A's configured pursuit terms OR User A's email
    expect(cfg.isolationRe.test('Found pursuit W911-26-R-0009 in pipeline.')).toBe(true);
    expect(cfg.isolationRe.test('Owner: usera@example.com')).toBe(true);
    expect(cfg.isolationRe.test('You currently have no pursuits in your pipeline.')).toBe(false);
  });

  it('exits 1 from CLI when CHAT_V2_E2E_USER_A_TERMS is unset', () => {
    const scriptPath = path.resolve(process.cwd(), 'scripts/verify-chat-v2-e2e.mjs');
    let exitCode = 0;
    let stderr = '';
    try {
      execFileSync(process.execPath, [scriptPath], {
        env: {
          PATH: process.env.PATH ?? '',
          TWO_FACTOR_SECRET: 'test-signing-secret',
          CHAT_V2_E2E_USER_A: 'user-a@example.com',
          CHAT_V2_E2E_USER_B_EMPTY: 'user-b@example.com',
          CHAT_V2_E2E_USER_A_TERMS: '',
        },
        stdio: ['ignore', 'pipe', 'pipe'],
      });
    } catch (err: unknown) {
      const e = err as { status?: number; stderr?: Buffer };
      exitCode = e.status ?? -1;
      stderr = e.stderr?.toString('utf8') ?? '';
    }
    expect(exitCode).toBe(1);
    expect(stderr).toMatch(/CHAT_V2_E2E_USER_A_TERMS/);
  });
});
