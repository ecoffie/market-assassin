/**
 * D1 (a): Coming back items now carry offers / set-aside / option end. The chat bounds one tool result at 60,000 chars
 * (token-budget.ts startToolCapChars); the full CompetitionFacts were dropped from items for that reason
 * (FL janitorial 51K → 63K). The compact summary must keep a 25-row FIND result under the cap, worst case.
 */
import { describe, it, expect } from 'vitest';
import { classifyCompetition, compactCompetition } from './competition-facts';
import live from '@/lib/chat/__fixtures__/find-opportunities-live-shape.json';

const TOOL_CAP_CHARS = 60_000;

describe('compactCompetition stays inside the chat evidence budget', () => {
  // Worst case: longest label, parent-vehicle sources, every field filled.
  const worst = compactCompetition({
    ...classifyCompetition({ extent_competed: 'B', extent_competed_description: 'NOT AVAILABLE FOR COMPETITION', number_of_offers_received: '12', type_set_aside_description: 'NO SET ASIDE USED.', business_categories: ['AbilityOne Program Participant'], period_current_end: '2027-09-29', period_potential_end: '2031-09-29 00:00:00' }),
    offers_source: 'usaspending_parent_idv', set_aside_source: 'usaspending_parent_idv',
  });

  it('a 25-row Coming back result (live item shape) with full compact competition on every row is under 60,000 chars', () => {
    const d = JSON.parse(JSON.stringify(live));
    const item = d.horizons.coming_back.items[0];
    d.horizons.coming_back.items = Array.from({ length: 25 }, () => ({ ...item, competition: worst }));
    const size = JSON.stringify(d).length;
    expect(size).toBeLessThan(TOOL_CAP_CHARS);
  });

  it('adds at most ~220 chars per row over the old {class,label}', () => {
    const old = JSON.stringify({ class: worst.class, label: worst.label }).length;
    expect(JSON.stringify(worst).length - old).toBeLessThanOrEqual(220);
  });
});
