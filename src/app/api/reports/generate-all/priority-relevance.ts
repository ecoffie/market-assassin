export type NaicsRelevance = 'high' | 'medium' | 'low' | 'not assessed (no NAICS)';

export const NAICS_NOT_ASSESSED: NaicsRelevance = 'not assessed (no NAICS)';

// NAICS-to-keyword mapping for relevance scoring (exact match to generate-all)
const NAICS_KEYWORDS: Record<string, string[]> = {
  '54': ['consulting', 'professional', 'engineering', 'technical', 'IT', 'software', 'cyber', 'data', 'analytics', 'AI', 'cloud', 'digital', 'moderniz'],
  '541': ['consulting', 'professional', 'engineering', 'technical', 'IT', 'software', 'cyber', 'data', 'analytics', 'AI', 'cloud', 'digital', 'moderniz'],
  '23': ['construction', 'building', 'infrastructure', 'facility', 'renovation', 'HVAC', 'base infrastructure', 'energy'],
  '236': ['construction', 'building', 'renovation', 'facility'],
  '237': ['heavy construction', 'infrastructure', 'highway', 'bridge', 'utility'],
  '238': ['specialty trade', 'electrical', 'plumbing', 'HVAC', 'mechanical'],
  '56': ['administrative', 'facility support', 'security', 'janitorial', 'maintenance'],
  '561': ['administrative', 'facility support', 'security', 'guard', 'staffing'],
  '81': ['repair', 'maintenance', 'equipment'],
  '811': ['repair', 'maintenance', 'equipment', 'vehicle'],
  '518': ['hosting', 'cloud', 'data processing', 'data center'],
  '336': ['manufacturing', 'aircraft', 'ship', 'vehicle', 'defense'],
  '611': ['training', 'education', 'simulation'],
  '621': ['health', 'medical', 'clinical'],
  '622': ['hospital', 'health care'],
};

/**
 * Assess a pain point or spending priority against the user's NAICS code.
 *
 * When no NAICS code was supplied (e.g., after "Keep Business Type Only" or
 * "Remove All Filters"), relevance is explicitly marked `not assessed (no NAICS)`
 * and relevant-priority count is `null` (unknown ≠ 0), never `'low'` or `0`.
 */
export function createPriorityRelevanceAssessor(naicsCode?: string | null) {
  const userNaics = (naicsCode || '').trim();
  const userKeywords: string[] = [];

  if (userNaics) {
    for (const prefix of [userNaics, userNaics.substring(0, 3), userNaics.substring(0, 2)]) {
      if (NAICS_KEYWORDS[prefix]) {
        userKeywords.push(...NAICS_KEYWORDS[prefix]);
      }
    }
  }

  const score = (text: string): NaicsRelevance => {
    if (!userNaics) return NAICS_NOT_ASSESSED;
    if (userKeywords.length === 0) return 'medium';
    const lower = text.toLowerCase();
    const matchCount = userKeywords.filter((kw) => lower.includes(kw.toLowerCase())).length;
    if (matchCount >= 2) return 'high';
    if (matchCount >= 1) return 'medium';
    return 'low';
  };

  const isRelevant = (text: string): boolean | null => {
    const level = score(text);
    if (level === NAICS_NOT_ASSESSED) return null;
    return level !== 'low';
  };

  const opportunityMatchLabel = (text: string): string => {
    const level = score(text);
    if (level === NAICS_NOT_ASSESSED) return 'NAICS alignment not assessed (no NAICS filter)';
    if (level === 'high') return `Strong NAICS ${userNaics} alignment — directly relevant to your capabilities`;
    if (level === 'medium') return `Moderate alignment with NAICS ${userNaics} capabilities`;
    return 'Your capabilities may address this agency challenge';
  };

  const actionItemLabel = (text: string): string => {
    const level = score(text);
    if (level === NAICS_NOT_ASSESSED) return 'NAICS relevance not assessed (no NAICS filter) — review for fit';
    if (level === 'high') return `High relevance to NAICS ${userNaics} — pursue actively`;
    if (level === 'medium') return 'Moderate relevance — explore alignment with your capabilities';
    return 'Monitor for opportunities as they develop';
  };

  const countRelevantPriorities = (priorities: Array<{ priority: string }>): number | null => {
    if (!userNaics) return null;
    return priorities.filter((pr) => score(pr.priority) !== 'low').length;
  };

  const prioritiesRecommendation = (relevantCount: number | null): string => {
    if (relevantCount === null) {
      return 'NAICS relevance not assessed (no NAICS filter) — review spending priorities for alignment with your capabilities';
    }
    if (relevantCount > 0) {
      return `${relevantCount} spending priorities align with your NAICS ${userNaics} capabilities`;
    }
    return 'Review spending priorities for alignment with your capabilities';
  };

  return {
    userNaics,
    hasNaics: Boolean(userNaics),
    score,
    isRelevant,
    opportunityMatchLabel,
    actionItemLabel,
    countRelevantPriorities,
    prioritiesRecommendation,
  };
}
