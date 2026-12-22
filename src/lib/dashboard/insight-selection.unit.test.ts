import { describe, it, expect } from 'vitest';
import { insightFromAlert } from './insight-selection';

const TODAY = '2025-03-10'; // passed in; the function never reads the clock
const listing = (title: string, deadline: string | null = '2025-03-20', agency: string | null = 'GSA') => ({ title, deadline, agency });

describe('insightFromAlert', () => {
  it('copies title, buyer and due date from the record', () => {
    expect(insightFromAlert([listing('Roof Repair', '2025-03-20T17:00:00-05:00', 'NAVY, DEPARTMENT OF THE')], TODAY))
      .toEqual({ quote: 'Due Mar 20: Roof Repair, Department of the Navy', format: 'fragment' });
  });

  it('due today is still open; yesterday is not', () => {
    expect(insightFromAlert([listing('A job', TODAY)], TODAY)?.quote).toBe('Due Mar 10: A job, GSA');
    expect(insightFromAlert([listing('A job', '2025-03-09')], TODAY)).toBeNull();
  });

  it('skips a listing with no title, no due date or an unreadable one, and leaves out a missing buyer', () => {
    expect(insightFromAlert([listing('  '), listing('No date', null), listing('Bad date', 'soon'), listing('Good', '2025-03-20', null)], TODAY)?.quote)
      .toBe('Due Mar 20: Good');
  });

  it('returns null for data that is not a list of listings', () => {
    for (const bad of [null, undefined, {}, 'x', [], [null], [{ alertSource: 'free', reason: 'skipped' }]]) expect(insightFromAlert(bad, TODAY)).toBeNull();
  });

  it('cuts a long title at a word and marks the cut', () => {
    const quote = insightFromAlert([listing('Grounds Maintenance and Snow Removal Services for Multiple Buildings at the Regional Campus North', '2025-03-20', null)], TODAY)!.quote;
    expect(quote).toBe('Due Mar 20: Grounds Maintenance and Snow Removal Services for Multiple Buildings at the...');
  });

  it('rotates with the seed, skips a line shown recently, and is null when every line was', () => {
    const two = [listing('Alpha work'), listing('Bravo work')];
    const first = insightFromAlert(two, TODAY, 0)!.quote;
    const second = insightFromAlert(two, TODAY, 1)!.quote;
    expect(second).not.toBe(first);
    expect(insightFromAlert(two, TODAY, 0, [first])!.quote).toBe(second);
    expect(insightFromAlert(two, TODAY, 0, [first, second])).toBeNull();
  });
});
