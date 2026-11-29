/** UEI prompt rules: never ask when unknown / set / Coach Mode; ask twice at most, the second time a week later. */
import { describe, expect, it } from 'vitest';
import {
  EMPTY_MEMORY, UEI_PROMPT_REASK_DAYS, memoryKey, normalizeUei, parseMemory, recordDismissal, shouldShowUeiPrompt, ueiFormatError,
} from './uei-prompt';

const DAY = 24 * 60 * 60 * 1000;
const NOW = Date.UTC(2026, 10, 29);

describe('UEI format', () => {
  it('normalizes spaces, dashes and case', () => {
    expect(normalizeUei(' abc1-23de f456 ')).toBe('ABC123DEF456');
  });
  it('accepts 12 alphanumerics and explains anything else', () => {
    expect(ueiFormatError('ABC123DEF456')).toBeNull();
    expect(ueiFormatError('')).toMatch(/12-character/);
    expect(ueiFormatError('ABC123')).toMatch(/has 6/);
    expect(ueiFormatError('ABC123DEF45!')).toMatch(/12 letters and numbers/);
  });
});

describe('when the prompt shows', () => {
  const base = { hasUei: false as boolean | null, asClient: false, memory: EMPTY_MEMORY, now: NOW };

  it('shows only when the server says there is no UEI', () => {
    expect(shouldShowUeiPrompt(base)).toBe(true);
    expect(shouldShowUeiPrompt({ ...base, hasUei: true })).toBe(false);
    expect(shouldShowUeiPrompt({ ...base, hasUei: null })).toBe(false); // unknown is never "missing"
  });

  it('never shows in Coach Mode (the save would land on the client)', () => {
    expect(shouldShowUeiPrompt({ ...base, asClient: true })).toBe(false);
  });

  it('after one dismissal waits a week, then asks once more; never after two', () => {
    const once = recordDismissal(EMPTY_MEMORY, NOW);
    expect(shouldShowUeiPrompt({ ...base, memory: once, now: NOW + DAY })).toBe(false);
    expect(shouldShowUeiPrompt({ ...base, memory: once, now: NOW + UEI_PROMPT_REASK_DAYS * DAY })).toBe(true);
    const twice = recordDismissal(once, NOW + UEI_PROMPT_REASK_DAYS * DAY);
    expect(shouldShowUeiPrompt({ ...base, memory: twice, now: NOW + 365 * DAY })).toBe(false);
  });

  it('reads stored memory defensively and keys it per account', () => {
    expect(parseMemory(null)).toEqual(EMPTY_MEMORY);
    expect(parseMemory('not json')).toEqual(EMPTY_MEMORY);
    expect(parseMemory(JSON.stringify({ dismissals: 1, lastDismissedAt: NOW }))).toEqual({ dismissals: 1, lastDismissedAt: NOW });
    expect(memoryKey(' Pro@Example.com ')).toBe('mindy_uei_prompt:pro@example.com');
  });
});
