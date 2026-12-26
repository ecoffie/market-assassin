import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { isWeeklySettled, weeklySkipRow, NOT_SKIPPED } from './weekly-skip-log';

describe('weekly skip log', () => {
  it('writes the reason in plain words, with no new column', () => {
    expect(weeklySkipRow('a@example.com', 'December 28, 2020', 'no_naics')).toEqual({
      user_email: 'a@example.com', briefing_date: 'December 28, 2020', briefing_type: 'weekly',
      briefing_content: { skip_reason: 'no_naics', message: 'no NAICS' }, items_count: 0,
      tools_included: ['weekly_deep_dive', 'skip_reason:no_naics'], delivery_status: 'skipped',
    });
  });

  it('only a sent briefing or a pre-reason skip settles the week; every reasoned skip is retried', () => {
    expect(isWeeklySettled({ delivery_status: 'sent' })).toBe(true);
    expect(isWeeklySettled(weeklySkipRow('a', 'w', 'no_opportunities'))).toBe(false);
    expect(isWeeklySettled(weeklySkipRow('a', 'w', 'no_naics'))).toBe(false);
    expect(isWeeklySettled(weeklySkipRow('a', 'w', 'no_template'))).toBe(false);
    expect(isWeeklySettled({ delivery_status: 'skipped', tools_included: ['weekly_deep_dive'] })).toBe(true);
    expect(isWeeklySettled({ delivery_status: 'failed' })).toBe(false);
  });
});

describe('a skip row is never shown or counted as a briefing', () => {
  it.each([
    'src/app/api/briefings/latest/route.ts',
    'src/lib/briefings/chat/engine.ts',
    'src/app/api/briefings/profile-stats/route.ts',
    'src/lib/briefings/expiry-watch.ts',
  ])('%s filters briefing_log with NOT_SKIPPED', (file) => {
    const src = fs.readFileSync(path.join(process.cwd(), file), 'utf8');
    const read = src.slice(src.indexOf("from('briefing_log')"));
    expect(read.slice(0, 400)).toContain('.or(NOT_SKIPPED)');
  });

  it('NOT_SKIPPED keeps NULL-status rows (older briefings have none)', () => {
    expect(NOT_SKIPPED).toBe('delivery_status.is.null,delivery_status.neq.skipped');
  });
});
