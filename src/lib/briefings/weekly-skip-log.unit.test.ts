import { describe, it, expect } from 'vitest';
import { isWeeklySettled, weeklySkipRow } from './weekly-skip-log';

describe('weekly skip log', () => {
  it('writes the reason in plain words, with no new column', () => {
    expect(weeklySkipRow('a@example.com', 'December 28, 2020', 'no_naics')).toEqual({
      user_email: 'a@example.com', briefing_date: 'December 28, 2020', briefing_type: 'weekly',
      briefing_content: { skip_reason: 'no_naics', message: 'no NAICS' }, items_count: 0,
      tools_included: ['weekly_deep_dive', 'skip_reason:no_naics'], delivery_status: 'skipped',
    });
  });

  it('only a sent briefing, a final skip, or a pre-reason skip settles the week', () => {
    expect(isWeeklySettled({ delivery_status: 'sent' })).toBe(true);
    expect(isWeeklySettled(weeklySkipRow('a', 'w', 'no_opportunities'))).toBe(true);
    expect(isWeeklySettled(weeklySkipRow('a', 'w', 'no_naics'))).toBe(false);
    expect(isWeeklySettled(weeklySkipRow('a', 'w', 'no_template'))).toBe(false);
    expect(isWeeklySettled({ delivery_status: 'skipped', tools_included: ['weekly_deep_dive'] })).toBe(true);
    expect(isWeeklySettled({ delivery_status: 'failed' })).toBe(false);
  });
});
