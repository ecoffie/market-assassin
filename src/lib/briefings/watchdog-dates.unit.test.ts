import { describe, it, expect } from 'vitest';
import { deliveryCreatedSince, deliveryLogDate, getTemplateDateForBriefingType } from './watchdog-dates';

describe('briefing watchdog dates', () => {
  it('weekly delivery rows are read under the week’s Monday, the date send-weekly-fast writes (2026-11-27 run → 2026-11-30)', () => {
    expect(deliveryLogDate('weekly', '2026-11-27')).toBe('2026-11-30'); // Friday send → next Monday (the "0 of 301" bug read Friday)
    expect(deliveryLogDate('weekly', '2026-11-30')).toBe('2026-11-30'); // on a Monday: that Monday
    expect(deliveryLogDate('weekly', '2026-11-29')).toBe('2026-11-30'); // Sunday → next day
  });
  it('daily is unchanged: the run date', () => {
    expect(deliveryLogDate('daily', '2026-11-27')).toBe('2026-11-27');
    expect(getTemplateDateForBriefingType('daily', '2026-11-27')).toBe('2026-11-27');
  });
  it('template date and delivery date agree for weekly (one key, as the sender uses)', () => {
    for (const d of ['2026-11-26', '2026-11-27', '2026-11-28', '2026-12-01']) {
      expect(deliveryLogDate('weekly', d)).toBe(getTemplateDateForBriefingType('weekly', d));
    }
  });
  it('the created_at lower bound never excludes a weekly send made on the Friday before its Monday key', () => {
    // Friday 2026-11-27 12:00Z rows carry briefing_date 2026-11-30. A Friday run and a later re-check both include them.
    const fridayRow = '2026-11-27T12:00:00Z';
    for (const runDate of ['2026-11-27', '2026-11-29', '2026-11-30']) {
      expect(deliveryCreatedSince('weekly', runDate) <= fridayRow).toBe(true);
    }
    // Daily keeps the run date (rows are created that day).
    expect(deliveryCreatedSince('daily', '2026-11-27')).toBe('2026-11-27T00:00:00Z');
  });
});
