import { describe, expect, it } from 'vitest';
import { descriptionTokens, familyMatch, matchFollowOn, type FollowOnCandidate, type FollowOnParentRecord } from './followon-match';
import { findFollowOnAnyWinner, followOnRow } from './find-followon-any';

// Penobscot Job Corps (DOL), hand-labelled LOST in scripts/incumbent-eval/labels.json: the follow-on went to Arbor E&T.
// The incumbent won ANOTHER center later, which the UEI-anchored finder took as Penobscot's follow-on.
const parent: FollowOnParentRecord = {
  piid: '1630J119C0004', incumbent_name: 'CAREER SYSTEMS DEVELOPMENT CORPORATION', incumbent_uei: 'V6JEP5H4PGM8', incumbent_parent_uei: 'V6JEP5H4PGM8',
  naics_code: '611519', psc_code: 'U006', awarding_sub_agency: 'Office of the Assistant Secretary for Administration and Management',
  awarding_office: null, description: 'OPERATIONS OF THE PENOBSCOT JOB CORPS CENTER WITH OA AND CTS.', place_of_performance_state: 'ME',
  period_of_performance_current_end: '2024-04-30',
};
const cand = (o: Partial<FollowOnCandidate>): FollowOnCandidate => ({
  piid: 'X', recipient_name: null, recipient_uei: null, start: '2024-04-01', end: '2027-04-30', amount: 1, description: null,
  awarding_office: null, place_state: null, naics_code: '611519', psc_code: 'U006', ...o,
});
const pool = [
  cand({ piid: '1605JE24C0011', recipient_name: 'ARBOR E & T LLC', recipient_uei: 'MSYFSPW9KMD3', place_state: 'ME',
    description: 'OPERATION OF THE PENOBSCOT JOB CORPS CENTER WITH OUTREACH AND ADMISSIONS AND CAREER TRANSITION SERVICES.' }),
  cand({ piid: '1605JW24F00002', recipient_name: 'OTHER OPERATOR INC', recipient_uei: 'AAAA1111BBBB', place_state: 'NM',
    description: 'OPERATIONS OF THE ROSWELL JOB CORPS CENTER WITH OA & CTS' }),
  // The incumbent's own later award at a different center: what find-followon.ts returned.
  cand({ piid: '1605JW26F00007', recipient_name: 'CAREER SYSTEMS DEVELOPMENT CORPORATION', recipient_uei: 'V6JEP5H4PGM8', place_state: 'CA',
    start: '2026-01-01', end: '2031-01-01', description: 'OPERATION OF THE SACRAMENTO JOB CORPS CENTER WITH OA & CTS' }),
  cand({ piid: '1605JE24C0012', recipient_name: 'ADAMS AND ASSOCIATES INC', recipient_uei: 'HV9FBNEWXMY9', place_state: 'NY',
    description: 'GLENMONT JCC OA & CTS' }),
];

describe('matchFollowOn', () => {
  it('finds the loss: the same site to another company, not the incumbent\'s award at another site', () => {
    const m = matchFollowOn(parent, pool);
    expect(m.award?.piid).toBe('1605JE24C0011');
    expect(m.outcome).toBe('lost');
    expect(m.family).toBe(null);
  });

  it.each([1, 2])('requires more than %i candidates to infer a distinctive site', (count) => {
    const candidates = [pool[1], cand({ piid: 'UNRELATED', description: 'ENGINE REPAIRS' })].slice(0, count);
    expect(matchFollowOn(parent, candidates)).toMatchObject({ outcome: 'unknown', award: null });
  });

  it('calls it kept when the same work goes to the incumbent', () => {
    const kept = pool.map((c) => (c.piid === '1605JE24C0011' ? { ...c, recipient_name: parent.incumbent_name, recipient_uei: parent.incumbent_uei } : c));
    const m = matchFollowOn(parent, kept);
    expect(m).toMatchObject({ outcome: 'kept', family: 'same_uei' });
    expect(m.award?.piid).toBe('1605JE24C0011');
  });

  it('answers unknown, never lost, when nothing repeats the work', () => {
    const m = matchFollowOn(parent, pool.filter((c) => c.piid !== '1605JE24C0011'));
    expect(m.outcome).toBe('unknown');
    expect(m.award).toBe(null);
    expect(matchFollowOn(parent, []).outcome).toBe('unknown');
  });

  it.each([
    ['2024-01-31', 'lost'],
    ['2024-01-30', 'unknown'],
    ['2024-02-30', 'unknown'],
    [null, 'unknown'],
  ] as const)('requires a valid start on or after the inclusive 90-day cutoff (%s)', (start, outcome) => {
    expect(matchFollowOn(parent, [cand({ ...pool[0], start, description: parent.description })]).outcome).toBe(outcome);
  });

  it('excludes an early incumbent award before ranking an on-time award for the same work', () => {
    const early = cand({ ...pool[0], piid: 'EARLY', start: '2024-01-01', recipient_uei: parent.incumbent_uei, description: parent.description });
    const onTime = cand({ ...pool[0], description: parent.description });
    expect(matchFollowOn(parent, [early, onTime])).toMatchObject({ award: { piid: onTime.piid }, outcome: 'lost' });
  });

  it('allows corroborated same-office work below the standalone description threshold', () => {
    const p = { ...parent, description: 'PENOBSCOT OUTREACH ADMISSIONS TRAINING', awarding_office: ' FIELD OFFICE ' };
    const local = cand({ ...pool[0], awarding_office: 'Field Office', description: 'PENOBSCOT OUTREACH' });
    expect(matchFollowOn(p, [local])).toMatchObject({ outcome: 'lost', award: { piid: local.piid } });
    expect(matchFollowOn(p, [{ ...local, awarding_office: 'OTHER OFFICE' }]).outcome).toBe('unknown');
  });

  it('abstains when the predecessor end date cannot establish the cutoff', () => {
    expect(matchFollowOn({ ...parent, period_of_performance_current_end: null }, pool).outcome).toBe('unknown');
  });

  it('does not treat same office alone as continuity of work', () => {
    const sameOffice = cand({ ...pool[0], awarding_office: 'FIELD OFFICE', description: 'CUSTODIAL' });
    expect(matchFollowOn({ ...parent, awarding_office: 'FIELD OFFICE' }, [sameOffice]).outcome).toBe('unknown');
  });

  it('never returns the parent itself or an award that ends before it', () => {
    const m = matchFollowOn(parent, [cand({ ...pool[0], piid: parent.piid }), cand({ ...pool[0], piid: 'OLD', end: '2024-01-01' })]);
    expect(m.outcome).toBe('unknown');
  });
});

describe('familyMatch', () => {
  it('counts the parent company and JV naming as the incumbent\'s family', () => {
    const p = { ...parent, incumbent_name: 'PAE NATIONAL SECURITY SOLUTIONS LLC', incumbent_uei: 'P1', incumbent_parent_uei: 'AMENTUM1' };
    expect(familyMatch(p, cand({ recipient_name: 'AMENTUM SERVICES, INC.', recipient_uei: 'AMENTUM1' }))).toBe('same_parent_uei');
    expect(familyMatch({ ...parent, incumbent_name: 'VALIANT GOVERNMENT SERVICES LLC' }, cand({ recipient_name: 'TUNISTA VALIANT JOINT VENTURE' }))).toBe('name');
    expect(familyMatch(parent, cand({ recipient_name: 'ARBOR E & T LLC', recipient_uei: 'MSYFSPW9KMD3' }))).toBe(null);
  });
});

describe('descriptionTokens', () => {
  it('drops IGF tags and generic words and folds plurals', () => {
    expect(descriptionTokens('IGF::OT::IGF OPERATIONS OF THE PENOBSCOT JOB CORPS CENTER')).toEqual(['PENOBSCOT', 'JOB', 'CORP']);
  });
});

describe('findFollowOnAnyWinner', () => {
  it('reports a failed lookup as failed, never as no follow-on', async () => {
    const down = (async () => new Response('busy', { status: 503 })) as unknown as typeof fetch;
    expect(await findFollowOnAnyWinner(parent, { fetchImpl: down })).toEqual({ status: 'failed', error: 'USAspending search: HTTP 503' });
    const throws = (async () => { throw new Error('ECONNRESET'); }) as unknown as typeof fetch;
    expect((await findFollowOnAnyWinner(parent, { fetchImpl: throws })).status).toBe('failed');
  });

  it('makes no USAspending request after its shared deadline aborts', async () => {
    const controller = new AbortController();
    const fetchImpl = vi.fn(async (_url, options: RequestInit) => {
      expect(options.signal).toBe(controller.signal);
      controller.abort(new Error('attempt deadline'));
      return Response.json({ results: [], page_metadata: { hasNext: false } });
    });
    expect(await findFollowOnAnyWinner(parent, { fetchImpl, signal: controller.signal }))
      .toMatchObject({ status: 'failed', error: expect.stringContaining('attempt deadline') });
    expect(fetchImpl).toHaveBeenCalledTimes(1);
  });

  it('reads later candidate pages within the cap and rejects a pool still truncated at page three', async () => {
    const pages: number[] = [];
    let exhaust = false;
    const fetchImpl: typeof fetch = async (_url, init) => {
      const { page } = JSON.parse(String(init?.body));
      pages.push(page);
      return Response.json({
        results: [{ 'Award ID': `OTHER-${page}` }],
        page_metadata: { hasNext: exhaust || page === 1 },
      });
    };
    const lookup = { ...parent, incumbent_uei: null, incumbent_parent_uei: null, psc_code: null };
    expect(await findFollowOnAnyWinner(lookup, { fetchImpl })).toMatchObject({ status: 'ok' });
    expect(pages.splice(0)).toEqual([1, 2]);
    exhaust = true;
    expect(await findFollowOnAnyWinner(lookup, { fetchImpl })).toMatchObject({ status: 'failed' });
    expect(pages).toEqual([1, 2, 3]);
  });

  it('reports an incomplete candidate search before ranking a partial pool', async () => {
    const fetchImpl = vi.fn(async () => Response.json({
      results: [],
      page_metadata: { hasNext: true },
    }));
    expect(await findFollowOnAnyWinner(parent, { fetchImpl })).toEqual({
      status: 'failed',
      error: 'USAspending search: incomplete candidate pool',
    });
    expect(fetchImpl).toHaveBeenCalledTimes(1);
  });

  it.each([null, '', 0])('keeps a reported award amount of %j distinct from an absent amount', async (amount) => {
    const winner = pool.find(({ piid }) => piid === '1605JE24C0011')!;
    const fetchImpl = vi.fn(async () => Response.json({
      results: [{
        'Award ID': winner.piid, 'Recipient Name': winner.recipient_name,
        'Recipient UEI': winner.recipient_uei, 'Start Date': winner.start,
        'End Date': winner.end, 'Award Amount': amount, Description: parent.description,
        'Place of Performance State Code': winner.place_state,
      }],
      page_metadata: { hasNext: false },
    }));
    const result = await findFollowOnAnyWinner(parent, { fetchImpl });
    expect(result).toMatchObject({ status: 'ok', award: { amount: amount === 0 ? 0 : null } });
    expect(result.status === 'ok' && followOnRow(parent, result, '2024-06-01T00:00:00Z')).toMatchObject({
      total_obligation: amount === 0 ? 0 : null,
      potential_total_value: amount === 0 ? 0 : null,
    });
  });

  it('searches the parent\'s own sub-agency for any winner, then picks the same work', async () => {
    const bodies: any[] = [];
    const f = (async (url: string, init?: RequestInit) => {
      if (String(url).includes('/recipient/')) return new Response(JSON.stringify({ parent_uei: 'ARBORPARENT' }), { status: 200 });
      bodies.push(JSON.parse(String(init?.body)));
      const results = pool.map((c) => ({ 'Award ID': c.piid, 'Recipient Name': c.recipient_name, 'Recipient UEI': c.recipient_uei, recipient_id: `${c.piid}-C`,
        'Start Date': c.start, 'End Date': c.end, 'Award Amount': 1, Description: c.description, 'Place of Performance State Code': c.place_state,
        NAICS: { code: '611519' }, PSC: { code: 'U006' }, generated_internal_id: `CONT_AWD_${c.piid}` }));
      return new Response(JSON.stringify({ results }), { status: 200 });
    }) as unknown as typeof fetch;
    const r = await findFollowOnAnyWinner(parent, { fetchImpl: f });
    expect(r).toMatchObject({ status: 'ok', outcome: 'lost' });
    expect(r.status === 'ok' && r.award?.piid).toBe('1605JE24C0011');
    expect(bodies[0].filters.agencies[0].name).toBe(parent.awarding_sub_agency);
    expect(bodies[0].filters.recipient_search_text).toBeUndefined(); // any winner, not only the incumbent
    expect(bodies[0].filters.time_period[0]).toMatchObject({ start_date: '2023-07-30', end_date: '2025-10-30' });
  });
});

describe('followOnRow', () => {
  it('writes the follow-on with its WINNER as the incumbent, linked to the parent; writes nothing when unknown', () => {
    const m = matchFollowOn(parent, pool.map((c) => ({ ...c, source_url: `https://www.usaspending.gov/award/CONT_AWD_${c.piid}` })));
    const row = followOnRow({ ...parent, awarding_agency: 'Department of Labor' }, m, '2024-06-01T00:00:00Z');
    expect(row).toMatchObject({ piid: '1605JE24C0011', incumbent_name: 'ARBOR E & T LLC', incumbent_uei: 'MSYFSPW9KMD3', predecessor_piid: '1630J119C0004', contract_id: 'CONT_AWD_1605JE24C0011', data_source: 'usaspending_followon' });
    expect(followOnRow(parent, matchFollowOn(parent, []), '2024-06-01T00:00:00Z')).toBe(null);
  });
});
