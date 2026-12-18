import { describe, expect, it } from 'vitest';
import { descriptionTokens, familyMatch, matchFollowOn, parentYearlyValue, MIN_YEARLY_SHARE, type FollowOnCandidate, type FollowOnParentRecord } from './followon-match';
import { findFollowOnAnyWinner, followOnRow } from './find-followon-any';

// Penobscot Job Corps (DOL), hand-labelled LOST in scripts/incumbent-eval/labels.json: the follow-on went to Arbor E&T.
// The incumbent won ANOTHER center later, which the UEI-anchored finder took as Penobscot's follow-on.
const parent: FollowOnParentRecord = {
  piid: '1630J119C0004', incumbent_name: 'CAREER SYSTEMS DEVELOPMENT CORPORATION', incumbent_uei: 'V6JEP5H4PGM8', incumbent_parent_uei: 'V6JEP5H4PGM8',
  naics_code: '611519', psc_code: 'U006', awarding_sub_agency: 'Office of the Assistant Secretary for Administration and Management',
  awarding_office: null, description: 'OPERATIONS OF THE PENOBSCOT JOB CORPS CENTER WITH OA AND CTS.', place_of_performance_state: 'ME',
  period_of_performance_start: '2019-05-01', period_of_performance_current_end: '2024-04-30',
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

  it('allows corroborated same-office work below the standalone description threshold', () => {
    const p = { ...parent, description: 'PENOBSCOT OUTREACH ADMISSIONS TRAINING', awarding_office: ' FIELD OFFICE ' };
    const local = cand({ ...pool[0], awarding_office: 'Field Office', description: 'PENOBSCOT OUTREACH' });
    expect(matchFollowOn(p, [local])).toMatchObject({ outcome: 'lost', award: { piid: local.piid } });
    expect(matchFollowOn(p, [{ ...local, awarding_office: 'OTHER OFFICE' }]).outcome).toBe('unknown');
  });

  describe('hand-off: the incumbent\'s own company starting the same work at the end', () => {
    // Boilerplate or renamed descriptions share no distinctive word with the predecessor (hand labels 1630DC18C0016,
    // 36C10G20C0004, W81XWH18C0337 ...). The vendor and the start date are the evidence.
    const bland = { ...parent, description: 'IGF::OT::IGF', place_of_performance_state: 'ME' };
    const next = (o: Partial<FollowOnCandidate> = {}) => cand({
      piid: 'NEXT', recipient_name: parent.incumbent_name, recipient_uei: parent.incumbent_uei, place_state: 'ME',
      awarding_sub_agency: parent.awarding_sub_agency, description: 'RENAMED SITE OPERATIONS', ...o,
    });

    it('calls it kept when the incumbent starts the same PSC work the day after the predecessor ends', () => {
      expect(matchFollowOn(bland, [next({ start: '2024-05-01' })])).toMatchObject({ outcome: 'kept', family: 'same_uei', award: { piid: 'NEXT' } });
    });

    it.each([
      ['2024-07-29', 'kept'],
      ['2024-07-30', 'unknown'],
      ['2024-01-31', 'kept'],
      ['2024-01-30', 'unknown'],
    ] as const)('is inclusive at 90 days either side of the end (%s)', (start, outcome) => {
      expect(matchFollowOn(bland, [next({ start })]).outcome).toBe(outcome);
    });

    it('matches on the parent company UEI too', () => {
      const group = { ...bland, incumbent_uei: 'CHILD', incumbent_parent_uei: 'PARENT' };
      expect(matchFollowOn(group, [next({ recipient_uei: 'PARENT', recipient_name: 'PARENT HOLDINGS' })]).family).toBe('same_parent_uei');
    });

    it.each([
      ['a malformed start', { start: '2024-02-30' }],
      ['a missing start', { start: null }],
      ['another company', { recipient_name: 'OTHER OPERATOR INC', recipient_uei: 'AAAA1111BBBB' }],
      ['a name-only family', { recipient_uei: 'ZZZZ', recipient_name: 'CAREER SYSTEMS HOLDINGS' }],
      ['another state', { place_state: 'NM' }],
      ['an unknown state', { place_state: null }],
      ['a blank state', { place_state: '  ' }],
      ['another sub-agency', { awarding_sub_agency: 'Department of Defense' }],
      ['an unknown sub-agency', { awarding_sub_agency: null }],
      ['a missing end', { end: null }],
      ['an impossible end date', { end: '2024-02-30' }],
      ['an unparseable end date', { end: 'not-a-date' }],
      ['a bridge-length award', { end: '2024-09-30' }],
      ['other work (different PSC and NAICS)', { psc_code: 'R499', naics_code: '541611' }],
    ] as const)('does not infer a hand-off from %s', (_label, o) => {
      expect(matchFollowOn(bland, [next({ start: '2024-05-01', ...o })]).outcome).toBe('unknown');
    });

    it('does not infer a hand-off when the predecessor has no state or no sub-agency', () => {
      const c = next({ start: '2024-05-01' });
      expect(matchFollowOn({ ...bland, place_of_performance_state: null }, [c]).outcome).toBe('unknown');
      expect(matchFollowOn({ ...bland, place_of_performance_state: ' ' }, [c]).outcome).toBe('unknown');
      expect(matchFollowOn({ ...bland, awarding_sub_agency: null }, [c]).outcome).toBe('unknown');
    });

    it('compares state, sub-agency and work codes after trimming and upper-casing', () => {
      const c = next({ start: '2024-05-01', place_state: ' me ', awarding_sub_agency: `  ${parent.awarding_sub_agency!.toLowerCase()} `, psc_code: ' u006 ' });
      expect(matchFollowOn(bland, [c])).toMatchObject({ outcome: 'kept', family: 'same_uei' });
    });

    it('does not treat a missing or malformed predecessor end as a hand-off date', () => {
      expect(matchFollowOn({ ...bland, period_of_performance_current_end: null }, [next()]).outcome).toBe('unknown');
      expect(matchFollowOn({ ...bland, period_of_performance_current_end: '2024-02-30' }, [next()]).outcome).toBe('unknown');
    });
  });

  it('keeps a true successor that starts more than 90 days before the predecessor\'s current end', () => {
    // Hand label 91990019C0043: the end was extended to 2025-02-19 after the successor started 2024-11-01.
    const early = cand({ ...pool[0], start: '2024-01-15', description: parent.description });
    expect(matchFollowOn(parent, [early])).toMatchObject({ outcome: 'lost', award: { piid: early.piid } });
  });

  it('matches a parent whose end date is unknown, as it always did', () => {
    const m = matchFollowOn({ ...parent, period_of_performance_current_end: null }, pool);
    expect(m).toMatchObject({ outcome: 'lost', award: { piid: '1605JE24C0011' } });
  });

  it('does not take a short award in another state for the follow-on because of one shared name', () => {
    // Hand label 70B03C20C00000007: a five-month, $1.6K award by the same company in New Mexico won on the word PASO
    // while the real El Paso, TX successor went unnoticed.
    const p = { ...parent, description: 'EL PASO MODULAR JANITORIAL AND GROUNDS MAINTENANCE', place_of_performance_state: 'TX' };
    const bridge = cand({ piid: 'NM-BRIDGE', recipient_name: parent.incumbent_name, recipient_uei: parent.incumbent_uei, place_state: 'NM',
      start: '2024-02-01', end: '2024-06-30', description: 'EL PASO GROUNDS' });
    const others = [cand({ piid: 'O1', description: 'DRAINAGE PUMP REPAIR', recipient_uei: 'O1' }), cand({ piid: 'O2', description: 'AIR FILTER SUPPLY', recipient_uei: 'O2' })];
    expect(matchFollowOn(p, [bridge, ...others]).outcome).toBe('unknown');
    expect(matchFollowOn(p, [{ ...bridge, end: '2028-01-31' }, ...others]).outcome).toBe('kept');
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

  it('reads later candidate pages within the cap', async () => {
    const pages: number[] = [];
    const fetchImpl: typeof fetch = async (_url, init) => {
      const { page } = JSON.parse(String(init?.body));
      pages.push(page);
      return Response.json({ results: [{ 'Award ID': `OTHER-${page}` }], page_metadata: { hasNext: page === 1 } });
    };
    const lookup = { ...parent, incumbent_uei: null, incumbent_parent_uei: null, psc_code: null };
    expect(await findFollowOnAnyWinner(lookup, { fetchImpl })).toMatchObject({ status: 'ok' });
    expect(pages).toEqual([1, 2]);
  });

  describe('a candidate pool larger than three pages', () => {
    const lookup = { ...parent, incumbent_uei: null, incumbent_parent_uei: null, psc_code: null };
    const big = (total: number, o: { dup?: boolean; countOk?: boolean } = {}) => {
      const calls: Array<{ kind: 'page' | 'count'; page?: number }> = [];
      const fetchImpl: typeof fetch = async (url, init) => {
        if (String(url).includes('spending_by_award_count')) {
          calls.push({ kind: 'count' });
          return o.countOk === false ? new Response('busy', { status: 503 }) : Response.json({ results: { contracts: total } });
        }
        const { page, limit } = JSON.parse(String(init?.body));
        calls.push({ kind: 'page', page });
        const first = (page - 1) * limit;
        const n = Math.max(0, Math.min(limit, total - first));
        const results = Array.from({ length: n }, (_, i) => ({
          'Award ID': `AWD-${first + i}`, generated_internal_id: o.dup && page === 5 ? `CONT_${first - limit + i}` : `CONT_${first + i}`,
        }));
        return Response.json({ results, page_metadata: { hasNext: first + n < total } });
      };
      return { fetchImpl, calls };
    };

    it('reads every page, once the exact size is known, and ranks the whole pool', async () => {
      const { fetchImpl, calls } = big(450);
      const seen: number[] = [];
      const matcher = ((p, candidates) => { seen.push(candidates.length); return matchFollowOn(p, candidates); }) as typeof matchFollowOn;
      expect(await findFollowOnAnyWinner(lookup, { fetchImpl, matcher })).toMatchObject({ status: 'ok' });
      expect(calls.filter((c) => c.kind === 'page').map((c) => c.page)).toEqual([1, 2, 3, 4, 5]);
      expect(calls.filter((c) => c.kind === 'count')).toHaveLength(1);
      expect(seen).toEqual([450]);
    });

    it('stays incomplete, before reading the rest, when the pool needs more requests than the budget', async () => {
      const { fetchImpl, calls } = big(5_000);
      expect(await findFollowOnAnyWinner(lookup, { fetchImpl })).toEqual({ status: 'failed', error: 'USAspending search: incomplete candidate pool' });
      // Too big for the budget: each applicable narrowing step is sized (here only the place of performance applies) before giving up.
      expect(calls.map((c) => c.page ?? 'count')).toEqual([1, 2, 3, 'count', 'count']);
    });

    it('honours a smaller budget and counts the earlier queries against it', async () => {
      const { fetchImpl } = big(450);
      expect(await findFollowOnAnyWinner(lookup, { fetchImpl, maxSearchRequests: 5 })).toMatchObject({ status: 'failed', error: expect.stringContaining('incomplete') });
      expect(await findFollowOnAnyWinner(lookup, { fetchImpl, maxSearchRequests: 7 })).toMatchObject({ status: 'ok' });
    });

    it('never ranks a pool that does not add up to its count', async () => {
      const { fetchImpl } = big(450, { dup: true });
      expect(await findFollowOnAnyWinner(lookup, { fetchImpl })).toMatchObject({ status: 'failed', error: expect.stringContaining('incomplete') });
    });

    it('reports an outage while sizing the pool as failed, not as no follow-on', async () => {
      const { fetchImpl } = big(450, { countOk: false });
      expect(await findFollowOnAnyWinner(lookup, { fetchImpl })).toEqual({ status: 'failed', error: 'USAspending search: HTTP 503' });
    });

    // #3160: a pool too big to read whole is narrowed, step by step, by rules the matcher would apply anyway, and is read
    // whole at the first step that fits. Each step is recorded in the reasons, so the answer says what was searched.
    describe('narrowing an oversized pool (#3160)', () => {
      // A $10M-a-year parent: the matcher ignores awards under 10% of that ($1M), so the search may skip them too.
      const sized = { ...parent, incumbent_uei: null, incumbent_parent_uei: null, period_of_performance_start: '2019-05-01', total_obligation: 50_000_000 };
      const floor = Math.ceil(MIN_YEARLY_SHARE * parentYearlyValue(sized)!);
      const sizedBy = (sizeOf: (filters: Record<string, unknown>) => number) => {
        const counts: Array<Record<string, unknown>> = [];
        const fetchImpl: typeof fetch = async (url, init) => {
          const body = JSON.parse(String(init?.body));
          const total = sizeOf(body.filters);
          if (String(url).includes('spending_by_award_count')) { counts.push(body.filters); return Response.json({ results: { contracts: total } }); }
          const first = (body.page - 1) * body.limit;
          const n = Math.max(0, Math.min(body.limit, total - first));
          const tag = JSON.stringify(body.filters).length;
          return Response.json({ results: Array.from({ length: n }, (_, i) => ({ 'Award ID': `A-${tag}-${first + i}`, generated_internal_id: `C-${tag}-${first + i}` })), page_metadata: { hasNext: first + n < total } });
        };
        return { fetchImpl, counts };
      };

      it('first drops awards the matcher would ignore as too small, and reads the rest whole', async () => {
        const { fetchImpl, counts } = sizedBy((f) => (f.award_amounts ? 150 : 9_000));
        const r = await findFollowOnAnyWinner(sized, { fetchImpl });
        expect(r).toMatchObject({ status: 'ok' });
        expect(floor).toBeGreaterThan(999_000);
        expect(counts.some((f) => JSON.stringify(f.award_amounts) === JSON.stringify([{ lower_bound: floor }]))).toBe(true);
        expect(r.status === 'ok' && r.reasons.join(' ')).toContain(`narrowed to fit: awards of $${floor.toLocaleString('en-US')} or more`);
      });

      it('then requires both work codes, then the place of performance', async () => {
        const size = (f: Record<string, unknown>) => (f.place_of_performance_locations ? 120 : 9_000);
        const { fetchImpl, counts } = sizedBy(size);
        const r = await findFollowOnAnyWinner(sized, { fetchImpl });
        expect(r).toMatchObject({ status: 'ok' });
        const last = counts.filter((f) => f.naics_codes)[counts.filter((f) => f.naics_codes).length - 1];
        expect(last).toMatchObject({ award_amounts: [{ lower_bound: floor }], naics_codes: ['611519'], psc_codes: ['U006'], place_of_performance_locations: [{ country: 'USA', state: 'ME' }] });
        expect(r.status === 'ok' && r.reasons.join(' ')).toMatch(/narrowed.*NAICS and PSC.*ME/);
      });

      it('narrows the incumbent\'s own awards to the buying sub-agency first', async () => {
        const family = { ...sized, incumbent_uei: 'V6JEP5H4PGM8', naics_code: null, psc_code: null };
        const { fetchImpl, counts } = sizedBy((f) => (f.recipient_search_text && f.agencies ? 80 : 50_000));
        expect(await findFollowOnAnyWinner(family, { fetchImpl })).toMatchObject({ status: 'ok' });
        expect(counts.some((f) => f.recipient_search_text && f.agencies)).toBe(true);
      });

      // A narrowed pool shows presence, not absence: the incumbent's follow-on may sit outside the narrowing (a smaller
      // first obligation, a changed code). On the 109 labels, every loss called from a narrowed pool was wrong (3 of 3).
      it('never calls a LOSS from a narrowed pool (unknown instead); a narrowed KEPT stands', async () => {
        const winner = { 'Award ID': '1605JE24C0011', 'Recipient Name': 'ARBOR E & T LLC', 'Recipient UEI': 'MSYFSPW9KMD3', 'Start Date': '2024-04-01', 'End Date': '2027-04-30',
          'Award Amount': 40_000_000, 'Place of Performance State Code': 'ME', NAICS: { code: '611519' }, PSC: { code: 'U006' },
          Description: 'OPERATION OF THE PENOBSCOT JOB CORPS CENTER WITH OUTREACH AND ADMISSIONS AND CAREER TRANSITION SERVICES.', generated_internal_id: 'CONT_W' };
        // The Penobscot pool above (a LOSS to Arbor on a full search), as API rows, with the given row as the Penobscot award.
        const apiRow = (c: FollowOnCandidate, i: number) => ({ 'Award ID': c.piid, 'Recipient Name': c.recipient_name, 'Recipient UEI': c.recipient_uei, 'Start Date': c.start, 'End Date': c.end,
          'Award Amount': 40_000_000, 'Place of Performance State Code': c.place_state, NAICS: { code: c.naics_code }, PSC: { code: c.psc_code }, Description: c.description, generated_internal_id: `CONT_${i}` });
        const fetchFor = (row: Record<string, unknown>): typeof fetch => async (url, init) => {
          const body = JSON.parse(String(init?.body ?? '{}'));
          const narrowedQuery = !!body.filters?.award_amounts;
          const rows = [row, ...pool.slice(1).map(apiRow)];
          if (String(url).includes('spending_by_award_count')) return Response.json({ results: { contracts: narrowedQuery ? rows.length : 9_000 } });
          if (String(url).includes('/recipient/')) return Response.json({ parent_uei: null });
          if (narrowedQuery) return Response.json({ results: rows, page_metadata: { hasNext: false } });
          return Response.json({ results: Array.from({ length: 100 }, (_, i) => ({ 'Award ID': `BIG-${body.page}-${i}`, generated_internal_id: `B-${body.page}-${i}`, 'Award Amount': 10 })), page_metadata: { hasNext: true } });
        };
        const lost = await findFollowOnAnyWinner(sized, { fetchImpl: fetchFor(winner) });
        expect(lost).toMatchObject({ status: 'ok', outcome: 'unknown' });
        expect(lost.status === 'ok' && lost.reasons.join(' ')).toMatch(/narrowed search cannot show the incumbent lost/);
        const keptRow = { ...winner, 'Recipient Name': 'CAREER SYSTEMS DEVELOPMENT CORPORATION', 'Recipient UEI': 'V6JEP5H4PGM8' };
        const kept = await findFollowOnAnyWinner({ ...sized, incumbent_uei: 'V6JEP5H4PGM8' }, { fetchImpl: fetchFor(keptRow) });
        expect(kept).toMatchObject({ status: 'ok', outcome: 'kept' });
      });

      it('stays incomplete when even the narrowest search is too big', async () => {
        const { fetchImpl } = sizedBy(() => 9_000);
        expect(await findFollowOnAnyWinner(sized, { fetchImpl })).toEqual({ status: 'failed', error: 'USAspending search: incomplete candidate pool' });
      });
    });

    it('treats an unreadable size as incomplete', async () => {
      const { fetchImpl } = big(450);
      const bad: typeof fetch = async (url, init) => (String(url).includes('spending_by_award_count') ? Response.json({ results: {} }) : fetchImpl(url, init));
      expect(await findFollowOnAnyWinner(lookup, { fetchImpl: bad })).toMatchObject({ status: 'failed', error: expect.stringContaining('incomplete') });
    });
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
    expect(row).toMatchObject({ piid: '1605JE24C0011', incumbent_name: 'ARBOR E & T LLC', incumbent_uei: 'MSYFSPW9KMD3', predecessor_piid: '1630J119C0004', contract_id: 'CONT_AWD_1605JE24C0011', data_source: 'usaspending_followon_v2' });
    expect(followOnRow(parent, matchFollowOn(parent, []), '2024-06-01T00:00:00Z')).toBe(null);
  });
});
