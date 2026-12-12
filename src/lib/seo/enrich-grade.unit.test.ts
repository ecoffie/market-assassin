import { describe, it, expect } from 'vitest';
import { gradeEnrichment } from './enrich-grade';

const INPUT = 'Title: Janitorial services, Building 1200\nBuyer: VA\nNAICS: 561720\nSet-aside: Total Small Business\nDescription:\nCleaning 45,000 sq ft, base year plus 4 option years.';

describe('gradeEnrichment', () => {
  it('a grounded paragraph: usable, no invented numbers (comma-formatted input numbers match)', () => {
    const g = gradeEnrichment('The VA is buying janitorial services for Building 1200 (NAICS 561720), about 45000 sq ft over a base year plus 4 option years. It is set aside for small businesses, so a small cleaning firm can bid.', INPUT);
    expect(g).toMatchObject({ usable: true, inventedNumbers: [] });
    expect(g.words).toBeGreaterThan(20);
  });

  it('flags numbers the input does not contain (an invented value or year)', () => {
    const g = gradeEnrichment('The VA plans to spend $2.5 million on janitorial work at Building 1200 starting in 2027, a strong fit for small firms.', INPUT);
    expect(g.inventedNumbers.sort()).toEqual(['2.5', '2027']);
  });

  it('empty or too short is not usable', () => {
    expect(gradeEnrichment(null, INPUT)).toEqual({ usable: false, words: 0, inventedNumbers: [] });
    expect(gradeEnrichment('Cleaning.', INPUT).usable).toBe(false);
  });
});
