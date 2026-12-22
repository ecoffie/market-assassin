import { describe, expect, it } from 'vitest';
import { maxWaitMinutes, passSuffix } from '../../scripts/gao-protest-time/args';
import { decide, officeCode, solicitationNumbers, statedFilingDate, type Action } from '../../scripts/gao-protest-time/decide';
import type { CaseNotices, LiveCaseInput } from '../../scripts/gao-protest-time/sam-award-notices.mts';

// Fixed dates only (scripts/audit-test-clock.mjs): every case passes its own filing and decision dates.
const F = '2024-05-20', D = '2024-08-28'; // window ends 2025-02-24
const a = (date: string, mod: string, end: string | null, actionType: string | null = null, description = ''): Action => ({ date, mod, end, actionType, description });
const base = { filing: F, decision: D, historyComplete: true, bridge: null, bridgeSearchOk: true };

describe('study 5 v2 decision rules', () => {
  it('YES: a non-option modification in the window moves the end date later', () => {
    const r = decide({ ...base, actions: [a('2021-06-30', '0', '2024-06-30'), a('2024-06-25', 'P00012', '2024-09-30', 'OTHER ADMINISTRATIVE ACTION', '52.217-8')] });
    expect(r).toMatchObject({ outcome: 'YES', types: ['extension_mod'], e0: '2024-06-30', optionOnly: false, monthsAdded: 3 });
  });
  it('YES through an option exercise only is flagged optionOnly', () => {
    const r = decide({ ...base, actions: [a('2021-06-30', '0', '2024-06-30'), a('2024-06-01', 'P00010', '2025-06-30', 'EXERCISE AN OPTION')] });
    expect(r).toMatchObject({ outcome: 'YES', types: ['option'], optionOnly: true });
  });
  it('YES through a bridge award, months from E0 to the bridge end', () => {
    const r = decide({ ...base, actions: [a('2021-06-30', '0', '2024-06-30')], bridge: { piid: 'X', start: '2024-07-01', end: '2024-12-31' } });
    expect(r).toMatchObject({ outcome: 'YES', types: ['bridge'], monthsAdded: 6 });
  });
  it('NO: full history, nothing in the window moved the end later, bridge search found none', () => {
    const r = decide({ ...base, actions: [a('2021-06-30', '0', '2024-06-30'), a('2024-06-10', 'P00011', '2024-06-30', 'FUNDING ONLY ACTION')] });
    expect(r).toMatchObject({ outcome: 'NO', e0: '2024-06-30' });
  });
  it('an extension signed after the window does not count', () => {
    const r = decide({ ...base, actions: [a('2021-06-30', '0', '2024-06-30'), a('2025-03-01', 'P00020', '2025-09-30')] });
    expect(r.outcome).toBe('NO');
  });
  it('an extension signed before filing sets E0 instead of counting', () => {
    const r = decide({ ...base, actions: [a('2021-06-30', '0', '2024-03-31'), a('2024-03-15', 'P00009', '2024-06-30')] });
    expect(r).toMatchObject({ outcome: 'NO', e0: '2024-06-30' });
  });
  it('NOT AT RISK: the contract already ran past decision + 180 days', () => {
    expect(decide({ ...base, actions: [a('2021-06-30', '0', '2026-06-30')] }).outcome).toBe('NOT_AT_RISK');
  });
  it('UNDECIDABLE: no end date before filing and none on the base award, never a later action\'s end date', () => {
    const r = decide({ ...base, actions: [a('2021-06-30', '0', null), a('2024-06-10', 'P00011', '2024-12-31')] });
    expect(r).toMatchObject({ outcome: 'UNDECIDABLE', reason: 'no end date before filing', e0: null });
    const late = decide({ ...base, actions: [a('2021-06-30', '0', null), a('2024-06-10', 'P00011', '2026-12-31')] });
    expect(late.outcome).toBe('UNDECIDABLE');
  });
  it('uses the base award end date when no action is dated before filing', () => {
    expect(decide({ ...base, actions: [a('2024-06-01', '0', '2024-09-30')] })).toMatchObject({ outcome: 'NO', e0: '2024-09-30' });
  });
  it('UNDECIDABLE: incomplete history, never NO', () => {
    expect(decide({ ...base, historyComplete: false, actions: [] })).toMatchObject({ outcome: 'UNDECIDABLE' });
  });
  it('UNDECIDABLE: an action in the window without an end date', () => {
    expect(decide({ ...base, actions: [a('2021-06-30', '0', '2024-06-30'), a('2024-06-10', 'P00011', null)] }).outcome).toBe('UNDECIDABLE');
  });
  it('UNDECIDABLE instead of NO when the bridge search failed', () => {
    expect(decide({ ...base, bridgeSearchOk: false, actions: [a('2021-06-30', '0', '2024-06-30')] }).outcome).toBe('UNDECIDABLE');
  });
  it('a shortening action then a re-extension counts the re-extension', () => {
    const r = decide({ ...base, actions: [a('2021-06-30', '0', '2024-09-30'), a('2024-06-01', 'P1', '2024-07-31'), a('2024-07-15', 'P2', '2024-10-31')] });
    expect(r).toMatchObject({ outcome: 'YES', types: ['extension_mod'] });
  });
});

describe('study 5 command-line options', () => {
  it('waits 90 minutes when the flag is absent, whatever comes first (it was NaN with --pass b)', () => {
    expect(maxWaitMinutes([])).toBe(90);
    expect(maxWaitMinutes(['--pass', 'b'])).toBe(90);
    expect(maxWaitMinutes(['--pass', 'b', '--max-wait-min', '5'])).toBe(5);
    expect(() => maxWaitMinutes(['--max-wait-min'])).toThrow(/positive number/);
  });
  it('gives each pass its own files, and refuses an unknown pass', () => {
    expect([[], ['--pass', 'b'], ['--pass', 'sam'], ['--pass', 'c']].map(passSuffix)).toEqual(['v2', 'v2b', 'v2c', 'v3']);
    expect(() => passSuffix(['--pass', 'x'])).toThrow(/unknown --pass/);
    expect(() => passSuffix(['--pass'])).toThrow(/unknown --pass/);
  });
});

describe('study 5 v2 text helpers', () => {
  it('office code is the first 6 letters/digits of the solicitation', () => {
    expect(officeCode('W91CRB-17-R-0001')).toBe('W91CRB');
    expect(officeCode('19AQMM24Q0080')).toBe('19AQMM');
    expect(officeCode('1305M2-23-Q-NAAA0226')).toBe('1305M2');
    expect(officeCode('ABC')).toBeNull();
  });
  it('finds solicitation numbers in decision text', () => {
    const txt = 'under request for quotations (RFQ) No. 19AQMM24Q0080, issued by the Department of State, and (RFP) No. W91CRB-17-R-0001.';
    expect(solicitationNumbers(txt)).toEqual(['19AQMM24Q0080', 'W91CRB-17-R-0001']);
  });
  it('reads a stated filing date, and returns null when only "filed this protest" appears', () => {
    expect(statedFilingDate('Acme filed this protest with our Office on June 3, 2024.')).toBe('2024-06-03');
    expect(statedFilingDate('Subsequently, Devis filed this protest with our office.')).toBeNull();
  });
});

describe('study 5 amendment 1: identification rule 3 (solicitation link)', async () => {
  const { applyRule3 } = await import('../../scripts/gao-protest-time/identify-bq.mts');
  const row = (o: Record<string, string>) => ({ case_id: 'B-1', f: '2023-03-01', followon_offices: 'N00164', followon_awards: '1', award_id: '', piid: '', recipient_name: '', awarding_office_code: 'N00164', pop_start: '', pop_end: '', ...o });
  it('no follow-on award under the solicitation -> none, never a guess', () => {
    expect(applyRule3([row({ followon_awards: '' })])).toMatchObject({ rule: 'none', reason: 'solicitation not found in the warehouse' });
  });
  it('linked, one live award to the protester -> identified', () => {
    const r = applyRule3([row({ award_id: 'CONT_AWD_N0016418C0001_9700_-NONE-_-NONE-', piid: 'N0016418C0001', recipient_name: 'ELS INC', pop_start: '2018-03-01', pop_end: '2023-05-31' })]);
    expect(r).toMatchObject({ rule: 'bq', award: { piid: 'N0016418C0001', type: 'contract' } });
  });
  it('linked, but the award ended long before F -> none', () => {
    expect(applyRule3([row({ award_id: 'X', piid: 'X', pop_start: '2015-01-01', pop_end: '2020-01-01' })]).rule).toBe('none');
  });
  it('two different live awards ending within 30 days -> ambiguous', () => {
    const r = applyRule3([row({ award_id: 'A', piid: 'A', pop_start: '2018-01-01', pop_end: '2023-05-31' }), row({ award_id: 'B', piid: 'B', pop_start: '2019-01-01', pop_end: '2023-06-15' })]);
    expect(r.rule).toBe('ambiguous');
  });
  it('picks the award ending soonest on or after F', () => {
    const r = applyRule3([row({ award_id: 'A', piid: 'A', pop_start: '2018-01-01', pop_end: '2024-09-30' }), row({ award_id: 'B', piid: 'B', pop_start: '2019-01-01', pop_end: '2023-05-31' })]);
    expect(r.award.piid).toBe('B');
  });
});

describe('study 5 amendment 2: identification rule 4 (award notice office)', async () => {
  const { applyRule4 } = await import('../../scripts/gao-protest-time/identify-sam.mts');
  const { noticeOffice } = await import('../../scripts/gao-protest-time/sam-award-notices.mts');
  const c = (piid: string, start: string, end: string, recipient = 'ACME SERVICES LLC') => ({ piid, generated_id: `CONT_AWD_${piid}`, recipient, start, end, type: 'contract' as const });
  it('office code from the award number, else the last fullParentPathCode element', () => {
    expect(noticeOffice('W91CRB-19-C-0012', '021.2100.W6QK')).toBe('W91CRB');
    expect(noticeOffice(null, '021.2100.W6QKCR')).toBe('W6QKCR');
    expect(noticeOffice('', '')).toBeNull();
  });
  it('identifies the protester award from the award office, live at F', () => {
    const r = applyRule4('Acme Services, LLC', '2018-03-01', ['W91CRB'], ['W91CRB18C0099'], [c('W91CRB14C0001', '2014-04-01', '2018-04-30')]);
    expect(r).toMatchObject({ rule: 'sam', award: { piid: 'W91CRB14C0001' } });
  });
  it('never takes the protested award itself', () => {
    expect(applyRule4('Acme Services', '2018-03-01', ['W91CRB'], ['W91CRB-18-C-0099'], [c('W91CRB18C0099', '2018-01-01', '2023-01-01')]).rule).toBe('none');
  });
  it('another office or another firm is not the incumbent', () => {
    expect(applyRule4('Acme Services', '2018-03-01', ['W91CRB'], [], [c('N0017814C0001', '2014-01-01', '2018-06-30'), c('W91CRB14C0002', '2014-01-01', '2018-06-30', 'OTHER CORP')]).rule).toBe('none');
  });
  it('no office code on the notice -> none', () => {
    expect(applyRule4('Acme', '2018-03-01', [], [], []).reason).toBe('award notice has no office code');
  });
  it('two live awards ending within 30 days -> ambiguous', () => {
    expect(applyRule4('Acme Services', '2018-03-01', ['W91CRB'], [], [c('W91CRB14C0001', '2014-01-01', '2018-06-30'), c('W91CRB15C0002', '2015-01-01', '2018-07-15')]).rule).toBe('ambiguous');
  });
});

describe('study 5 amendment 2: SAM live lookup safety & key rotation', async () => {
  const { liveRunFailure, runLiveLookups } = await import('../../scripts/gao-protest-time/sam-award-notices.mts');
  const { emptyNoticeReason, validateSamNotices } = await import('../../scripts/gao-protest-time/identify-sam.mts');
  const { SamKeyWalker, __resetSamKeyHealthForTests } = await import('../../src/lib/sam/key-health');

  const mkCases = (n: number): { needLive: LiveCaseInput[]; out: Record<string, CaseNotices> } => {
    const needLive: LiveCaseInput[] = [];
    const out: Record<string, CaseNotices> = {};
    for (let i = 1; i <= n; i++) {
      const id = `B-40000${i}`;
      needLive.push({ b_number: id, F: '2018-03-01', solicitations: [`W91CRB-18-R-000${i}`] });
      out[id] = { cache_checked: true, live_checked: false, notices: [], note: '' };
    }
    return { needLive, out };
  };

  it('aborts immediately when every SAM key slot returns 401 and refuses to write', async () => {
    __resetSamKeyHealthForTests();
    const { needLive, out } = mkCases(5);
    const sleeps: number[] = [];
    let calls = 0;
    const fakeFetch = (async () => {
      calls++;
      return new Response('{"code":"900901","message":"Invalid Credentials"}', { status: 401 });
    }) as unknown as typeof fetch;
    const walker = new SamKeyWalker([
      { slot: 'SAM_API_KEY_1', key: 'secret-dead-1' },
      { slot: 'SAM_API_KEY_2', key: 'secret-dead-2' },
    ]);
    const res = await runLiveLookups(needLive, out, { maxLive: 60, walker, fetchImpl: fakeFetch, sleepMs: async (ms) => { sleeps.push(ms); } });
    expect(calls).toBe(2); // 1 per slot, never burns through all 5 cases
    expect(res.liveChecked).toBe(0);
    expect(res.abortedReason).toContain('SAM_API_KEY_1=401');
    expect(res.abortedReason).toContain('SAM_API_KEY_2=401');
    expect(res.abortedReason).not.toContain('secret-dead');
    expect(sleeps).toEqual([]);
    expect(liveRunFailure(needLive.length, res)).toMatch(/refusing to write/i);
  });

  it('fails over from a 401 slot to a live slot and finishes all cases on the live slot', async () => {
    __resetSamKeyHealthForTests();
    const { needLive, out } = mkCases(2);
    const seenKeys: string[] = [];
    const fakeFetch = (async (input: string | URL | Request) => {
      const u = new URL(String(input));
      const k = u.searchParams.get('api_key') ?? '';
      seenKeys.push(k);
      if (k === 'secret-bad-1') return new Response('Invalid Credentials', { status: 401 });
      const sol = u.searchParams.get('solnum');
      return new Response(JSON.stringify({
        opportunitiesData: sol === 'W91CRB-18-R-0001'
          ? [{ noticeId: 'n1', solicitationNumber: 'W91CRB-18-R-0001', type: 'Award Notice', award: { number: 'W91CRB18C0099', awardee: { name: 'WINNER CORP' }, date: '2018-02-01' } }]
          : [],
      }), { status: 200, headers: { 'content-type': 'application/json' } });
    }) as unknown as typeof fetch;
    const walker = new SamKeyWalker([
      { slot: 'SAM_API_KEY_1', key: 'secret-bad-1' },
      { slot: 'SAM_API_KEY_2', key: 'secret-good-2' },
    ]);
    const res = await runLiveLookups(needLive, out, { maxLive: 60, walker, fetchImpl: fakeFetch, sleepMs: async () => {} });
    expect(seenKeys).toEqual(['secret-bad-1', 'secret-good-2', 'secret-good-2']);
    expect(res.liveCalls).toBe(3);
    expect(res.liveChecked).toBe(2);
    expect(res.abortedReason).toBeNull();
    expect(liveRunFailure(needLive.length, res)).toBeNull();
    expect(out['B-400001'].notices).toHaveLength(1);
    expect(out['B-400001'].live_checked).toBe(true);
    expect(out['B-400001'].note).toBe('');
    expect(out['B-400002'].notices).toHaveLength(0);
    expect(out['B-400002'].live_checked).toBe(true);
  });

  it('says a rejected call had an unreadable reply, never that the reply was empty', async () => {
    __resetSamKeyHealthForTests();
    const { needLive, out } = mkCases(1);
    const fakeFetch = (async () => ({ ok: false, status: 403, text: async () => { throw new Error('stream cut'); } })) as unknown as typeof fetch;
    const walker = new SamKeyWalker([{ slot: 'SAM_API_KEY', key: 'k' }]);
    const res = await runLiveLookups(needLive, out, { maxLive: 60, walker, fetchImpl: fakeFetch, sleepMs: async () => {} });
    expect(out['B-400001'].note).toContain('live SAM HTTP 403, reply unreadable');
    expect(out['B-400001'].live_checked).not.toBe(true);
    expect(liveRunFailure(needLive.length, res)).toMatch(/every SAM key is unusable/);
  });

  it('sleeps after 5xx errors, redacts leaked api_key on network errors, and refuses to write when liveChecked is 0', async () => {
    __resetSamKeyHealthForTests();
    const { needLive, out } = mkCases(2);
    const sleeps: number[] = [];
    let idx = 0;
    const fakeFetch = (async () => {
      idx++;
      if (idx === 1) return new Response('upstream error', { status: 502 });
      throw new Error('fetch failed for https://api.sam.gov/opportunities/v2/search?api_key=SUPERSECRET999&limit=25');
    }) as unknown as typeof fetch;
    const walker = new SamKeyWalker([{ slot: 'SAM_API_KEY', key: 'SUPERSECRET999' }]);
    const res = await runLiveLookups(needLive, out, { maxLive: 60, walker, fetchImpl: fakeFetch, sleepMs: async (ms) => { sleeps.push(ms); } });
    expect(sleeps).toEqual([7000]); // slept between case 1 (502) and case 2
    expect(res.liveChecked).toBe(0);
    expect(out['B-400002'].note).not.toContain('SUPERSECRET999');
    expect(out['B-400002'].note).toContain('api_key=[REDACTED]');
    expect(liveRunFailure(needLive.length, res)).toMatch(/0 of 2/);
    expect(liveRunFailure(0, { liveCalls: 0, liveChecked: 0, abortedReason: null })).toBeNull();
  });

  it('identify-sam refuses an all-unchecked file and distinguishes incomplete lookups from real negatives', () => {
    const scope = [{ b_number: 'B-1' }, { b_number: 'B-2' }];
    const all401 = {
      'B-1': { cache_checked: true, live_checked: false, notices: [], note: 'live SAM HTTP 401' },
      'B-2': { cache_checked: true, live_checked: false, notices: [], note: 'live SAM HTTP 401' },
    };
    expect(validateSamNotices(scope, all401)).toMatch(/0 live-checked or matched/);

    const mixed = {
      'B-1': { cache_checked: true, live_checked: true, notices: [], note: 'no award notice in SAM' },
      'B-2': { cache_checked: true, live_checked: false, notices: [], note: 'live SAM HTTP 502' },
    };
    expect(validateSamNotices(scope, mixed)).toBeNull();
    expect(emptyNoticeReason(mixed['B-1'])).toBe('no award notice found (no award notice in SAM)');
    expect(emptyNoticeReason(mixed['B-2'])).toBe('award notice lookup incomplete (live SAM HTTP 502)');
    expect(emptyNoticeReason(undefined)).toBe('award notice lookup missing from sam-award-notices.json');
    expect(emptyNoticeReason({ live_checked: false, note: 'only award notice(s) to the protester itself: dropped' }))
      .toBe('no award notice found (only award notice(s) to the protester itself: dropped)');
  });
});
