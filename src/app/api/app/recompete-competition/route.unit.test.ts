import { describe, expect, it, vi, beforeEach } from 'vitest';
import { NextRequest } from 'next/server';
import type { CompetitionFacts } from '@/lib/opportunities/competition-facts';

const factsFor = vi.fn();
vi.mock('@/lib/opportunities/competition-facts', async (orig) => {
  const actual = await orig<typeof import('@/lib/opportunities/competition-facts')>();
  return { ...actual, competitionFactsFor: (...a: unknown[]) => factsFor(...a) };
});

import { GET } from './route';

const req = (q: string) => new NextRequest(`http://localhost/api/app/recompete-competition?${q}`);

const facts: CompetitionFacts = {
  class: 'competed', label: 'Competed · 4 offers', detail: 'Competed; 4 offers received.',
  extent_competed: 'FULL AND OPEN COMPETITION', set_aside: null, offers_received: 4, sole_source_reason: null,
  abilityone_holder: null, set_aside_reported: 'NO SET ASIDE USED.', source: 'usaspending_award',
  offers_source: 'usaspending_award', set_aside_source: 'usaspending_award',
  award_record: { period_current_end: '2026-09-30', period_potential_end: '2029-09-30' } as CompetitionFacts['award_record'],
};

describe('GET /api/app/recompete-competition', () => {
  beforeEach(() => factsFor.mockReset());

  it('rejects a missing or malformed id without a lookup', async () => {
    for (const q of ['', 'id=', 'id=%3Cscript%3E']) {
      const res = await GET(req(q));
      expect(res.status).toBe(400);
    }
    expect(factsFor).not.toHaveBeenCalled();
  });

  it('returns the compact competition fields from the shared lookup, with the row hints', async () => {
    factsFor.mockResolvedValue(new Map([['CONT_AWD_X', facts]]));
    const res = await GET(req('id=CONT_AWD_X&agency=Department%20of%20the%20Navy&recipient=Acme'));
    const body = await res.json();
    expect(factsFor).toHaveBeenCalledWith(['CONT_AWD_X'], undefined, expect.objectContaining({ hints: new Map([['CONT_AWD_X', { agency: 'Department of the Navy', recipient: 'Acme' }]]) }));
    expect(body).toMatchObject({
      success: true, checked: true, source: 'usaspending_award',
      competition: { class: 'competed', offers: 4, offers_source: 'usaspending_award', current_end: '2026-09-30', potential_end: '2029-09-30' },
    });
    expect(body.competition.set_aside).toMatch(/Full|no set-aside/i);
  });

  it('a record that could not be read is reported as not checked, never zero', async () => {
    factsFor.mockResolvedValue(new Map([['CONT_AWD_Y', { ...facts, class: 'unknown', source: 'none', offers_received: null, set_aside_reported: null, award_record: null }]]));
    const body = await (await GET(req('id=CONT_AWD_Y'))).json();
    expect(body.checked).toBe(false);
    expect(body.competition.offers).toBeNull();
  });
});
