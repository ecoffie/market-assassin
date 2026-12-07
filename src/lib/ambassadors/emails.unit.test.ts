/**
 * Reviewer B on #2084: the day-335 email offered Pro "at your ambassador discount", but no
 * month-13 rate exists, so it promised something nobody had set. It must make no discount claim.
 */
import { describe, expect, it, vi } from 'vitest';

vi.mock('@/lib/send-email', () => ({ sendEmail: vi.fn(async () => ({ success: true })) }));

const { renderTermEnding } = await import('./emails');

describe('term-ending email', () => {
  it('makes no discount or rate claim', () => {
    const { html, text, subject } = renderTermEnding('Ann Lee', new Date('2027-11-16T00:00:00Z'));
    for (const body of [html, text, subject]) {
      expect(body).not.toMatch(/discount|locked rate|special rate|% off/i);
    }
    expect(text).toMatch(/keep going on Pro, reply to this email/);
  });
});
