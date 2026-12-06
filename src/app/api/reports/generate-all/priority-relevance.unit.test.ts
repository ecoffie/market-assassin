import { describe, expect, it } from 'vitest';
import { createPriorityRelevanceAssessor, NAICS_NOT_ASSESSED } from './priority-relevance';

describe('createPriorityRelevanceAssessor — P0 honesty when no NAICS is supplied', () => {
  it('marks every priority as "not assessed (no NAICS)" and relevant count as null (never "low" or 0) when NAICS is empty', () => {
    for (const empty of [undefined, null, '', '   ']) {
      const assessor = createPriorityRelevanceAssessor(empty);
      expect(assessor.hasNaics).toBe(false);
      expect(assessor.score('Cloud cybersecurity modernization ($50M)')).toBe(NAICS_NOT_ASSESSED);
      expect(assessor.score('Cloud cybersecurity modernization ($50M)')).not.toBe('low');
      expect(assessor.isRelevant('Cloud cybersecurity modernization ($50M)')).toBeNull();
      expect(assessor.countRelevantPriorities([{ priority: 'Cloud modernization' }])).toBeNull();
      expect(assessor.opportunityMatchLabel('Cloud modernization')).toContain('not assessed');
      expect(assessor.actionItemLabel('Cloud modernization')).toContain('not assessed');
      expect(assessor.prioritiesRecommendation(null)).toContain('not assessed');
    }
  });

  it('scores high/medium/low and counts relevant priorities when NAICS is supplied', () => {
    const assessor = createPriorityRelevanceAssessor('541512');
    expect(assessor.hasNaics).toBe(true);
    expect(assessor.score('Enterprise IT cloud modernization')).toBe('high');
    expect(assessor.score('General catering services')).toBe('low');
    expect(assessor.isRelevant('Enterprise IT cloud modernization')).toBe(true);
    expect(assessor.isRelevant('General catering services')).toBe(false);
    expect(
      assessor.countRelevantPriorities([
        { priority: 'Enterprise IT cloud modernization' },
        { priority: 'General catering services' },
      ]),
    ).toBe(1);
    expect(assessor.prioritiesRecommendation(1)).toContain('1 spending priorities align with your NAICS 541512');
  });
});
