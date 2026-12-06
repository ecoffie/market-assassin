/**
 * The admin fixture send's response must report what the email ACTUALLY rendered (#1213). It used to hardcode
 * `keywordSetupCta: true` from when the fixture profile was empty; the fixture now has real NAICS + keywords, so
 * the email shows no setup nudge while the response still claimed one.
 */
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'fs';
import { join } from 'path';
import { userNeedsMindySetup } from '@/lib/alerts/profile-setup';
import { getAlertEmailCta } from '@/lib/alerts/email-promo';

const SRC = readFileSync(join(process.cwd(), 'src/app/api/cron/daily-alerts/route.ts'), 'utf8');
const FIXTURE_FN = SRC.slice(SRC.indexOf('async function sendFixtureDailyAlertTest'), SRC.indexOf('\n}\n', SRC.indexOf('async function sendFixtureDailyAlertTest')));

describe('fixture send response flags (#1213)', () => {
  it('keywordSetupCta is derived from the same rule the email uses, never a literal', () => {
    expect(FIXTURE_FN).not.toMatch(/keywordSetupCta:\s*true/);
    expect(FIXTURE_FN).toMatch(/keywordSetupCta:\s*userNeedsMindySetup\(fixtureUser\)/);
    expect(FIXTURE_FN).toMatch(/mapBlock:\s*Boolean\(fixtureLens\)/);
  });

  it('the realistic fixture profile (NAICS + keywords) renders NO setup nudge, so the flag must be false', () => {
    const fixtureLike = { naics_codes: ['541512', '541519'], keywords: ['cybersecurity', 'help desk'], agencies: [] };
    expect(userNeedsMindySetup(fixtureLike as never)).toBe(false);
    expect(getAlertEmailCta('https://x/prefs', 'https://x/app', fixtureLike as never).needsKeywordSetup).toBe(false);
  });
});
