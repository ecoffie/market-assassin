import { describe, expect, it } from 'vitest';
import { pickReadableProfile, pickWritableProfile } from './profile-fields';

describe('Content Reaper profile fields', () => {
  it('never lets the email-only profile API write access, trial or identity columns', () => {
    const body = {
      company_name: 'Acme',
      naics_codes: ['541511'],
      target_agencies: ['DoD'],
      welcome_modal_seen: true,
      access_team: true,
      access_briefings: true,
      trial_ends_at: '2099-01-01',
      tier: 'content-full-fix',
      user_id: 'someone-else',
      id: 7,
      stripe_customer_id: 'cus_x',
    };
    expect(pickWritableProfile(body)).toEqual({
      company_name: 'Acme',
      naics_codes: ['541511'],
      target_agencies: ['DoD'],
      welcome_modal_seen: true,
    });
  });

  it('returns only the fields the Content Reaper page reads, never the whole row', () => {
    const row = { user_id: 'u1', email: 'a@b.co', company_name: 'Acme', tier: 'content-engine', access_team: true, trial_ends_at: 'x', stripe_customer_id: 'cus_x', phone_number: '555' };
    expect(pickReadableProfile(row)).toEqual({ user_id: 'u1', email: 'a@b.co', company_name: 'Acme', tier: 'content-engine', phone_number: '555' });
    expect(pickReadableProfile(null)).toBeNull();
  });
});
