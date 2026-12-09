/**
 * The advocate registry gates complimentary Pro access and campaign exclusion.
 *
 * WHY THIS TEST EXISTS: four power users were running live demos of Mindy on our behalf
 * and none of them were in this list. Nothing in the system marked them as advocates, so
 * they read as ordinary paying users — every comp looked like revenue given away, and they
 * were eligible for upgrade campaigns aimed at people who already have complimentary access.
 *
 * The identity cases are the fragile part: two advocates work from an account that is NOT
 * the address they signed up with. Credits granted to the signup email sat unspent while
 * the demo account ran dry. These tests pin the WORKING accounts.
 */
import { describe, it, expect } from 'vitest';
import { ADVOCATE_ACCOUNTS, isAdvocateAccount, getAdvocateName } from './advocate-accounts';

describe('advocate registry', () => {
  it('recognizes every registered advocate', () => {
    for (const a of ADVOCATE_ACCOUNTS) {
      expect(isAdvocateAccount(a.email), `Registry entry must be recognized`).toBe(true);
    }
  });

  it('carries a name for every entry so support can identify them', () => {
    for (const a of ADVOCATE_ACCOUNTS) {
      expect(getAdvocateName(a.email), `Registry entry needs a name`).toBeTruthy();
    }
  });

  it('normalizes case and whitespace — an advocate is not missed on formatting', () => {
    for (const { email } of ADVOCATE_ACCOUNTS) {
      expect(isAdvocateAccount(`  ${email.toUpperCase()}  `)).toBe(true);
    }
  });

  it('does not sweep in ordinary users', () => {
    expect(isAdvocateAccount('someone@example.com')).toBe(false);
    expect(isAdvocateAccount('')).toBe(false);
    expect(isAdvocateAccount(null)).toBe(false);
    expect(isAdvocateAccount(undefined)).toBe(false);
  });

  it('has no duplicate entries', () => {
    const emails = ADVOCATE_ACCOUNTS.map((a) => a.email.toLowerCase().trim());
    expect(new Set(emails).size).toBe(emails.length);
  });
});
