import { describe, expect, it } from 'vitest';
import { createHarness } from './index';
import { HARNESS_FEATURES, PLAN_JUDGMENT_METHOD, harnessFeatures, recordIdsIn, strictHistory, thinRequirements, unopenedLeads, unusedRecords, type HarnessFeature } from './features';
import { requirementsForV2 } from './requirements';
import { STAGING_MODEL_CONFIGS } from '@/lib/chat/staging-model-config';

const PLAN = "I'm a service-disabled veteran-owned construction company near Fort Cavazos. What should I do this week, this month and this quarter to win Army work there?";
const res = (rows: string[]) => JSON.stringify({ result_state: rows.length ? 'results' : 'none_found', rows: rows.map((r) => ({ piid: r, title: `Work order ${r}`, end_date: '2031-03-31' })) });
const call = (tool: string, rows: string[]) => ({ tool, result_excerpt: res(rows) });
// Every plan requirement met, with records, the strict way.
const FULL = [
  call('find_opportunities', ['W9126G27RA009', 'W9126G27RA010']),
  call('get_expiring_contracts', ['W9115123D0003', 'W9115123D0005', 'W9126G23D0038']),
  call('search_past_contracts', ['W9115126CA011', 'W9115125CA023', 'W9126G26FA027']),
  { tool: 'search_federal_contacts', result_excerpt: JSON.stringify({ result_state: 'results', rows: [{ name: 'Small Business Office', email: 'osbp@example.mil' }] }) },
];
const AP1 = 'I run a 12-person HVAC maintenance company in San Antonio. Give me a 90-day action plan to win my first Air Force contract.';
const feats = (...f: HarnessFeature[]) => new Set<HarnessFeature>(f);

describe('harness arm features', () => {
  it('reads ASK_MINDY_HARNESS_FEATURES and ignores unknown names', () => {
    expect([...harnessFeatures({ ASK_MINDY_HARNESS_FEATURES: ' ledger, open_fit ,bogus' })]).toEqual(['ledger', 'open_fit']);
    expect(harnessFeatures({}).size).toBe(0);
  });

  it('each staging arm switches on exactly its feature, on top of the plain harness arm', () => {
    const base = STAGING_MODEL_CONFIGS['research-haiku-5.5-harness'].env;
    for (const [arm, f] of [['history', 'history_strict'], ['widen', 'widen_thin'], ['ledger', 'ledger'], ['openfit', 'open_fit'], ['judgment', 'judgment'], ['digest', 'digest'], ['search-args', 'search_args'], ['leads', 'leads'], ['key-records', 'key_records']]) {
      const env = STAGING_MODEL_CONFIGS[`research-haiku-5.5-harness-${arm}`].env;
      expect({ ...env, ASK_MINDY_HARNESS_FEATURES: undefined }).toEqual({ ...base, ASK_MINDY_HARNESS_FEATURES: undefined });
      expect([...harnessFeatures(env)]).toEqual([f]);
    }
    expect(harnessFeatures(STAGING_MODEL_CONFIGS['research-haiku-5.5-harness-all'].env).size).toBe(HARNESS_FEATURES.length);
    expect([...harnessFeatures(STAGING_MODEL_CONFIGS['research-haiku-5.5-harness-ledger-judgment'].env)]).toEqual(['ledger', 'judgment']);
    expect(base.ASK_MINDY_HARNESS_FEATURES).toBe(''); // pinned, so a preview-level env never leaks in (Neon review of #3534)
    expect(harnessFeatures(base).size).toBe(0);
  });

  it('judgment adds the decision criteria to the research method for action plans only', () => {
    const on = createHarness(PLAN, { features: feats('judgment') }), off = createHarness(PLAN);
    expect(on.systemAddition).toBe(`${off.systemAddition}\n\n${PLAN_JUDGMENT_METHOD}`);
    expect(on.log).toContainEqual({ step: 'feature', feature: 'judgment', detail: ['criteria'] });
    const q = 'Who are the top HVAC contractors at Fort Bragg?';
    expect(createHarness(q, { features: feats('judgment') }).systemAddition).toBe(createHarness(q).systemAddition);
  });

  it('with no features the harness answers exactly as before, step for step', () => {
    const draft = 'Bid on W9126G27RA009 first.';
    const a = createHarness(PLAN), b = createHarness(PLAN, { features: feats() });
    expect(b.onAnswer(draft, FULL)).toEqual(a.onAnswer(draft, FULL));
    expect(b.onAnswer(draft, FULL)).toEqual(a.onAnswer(draft, FULL));
    expect(b.log).toEqual(a.log);
  });

  it('features never touch a question that is not an action plan', () => {
    const q = 'Who holds the Army construction IDIQ at Fort Cavazos?';
    const all = feats('history_strict', 'widen_thin', 'ledger', 'open_fit');
    const a = createHarness(q), b = createHarness(q, { features: all });
    const draft = 'W9115123D0003 is held by a local firm.';
    expect(b.onAnswer(draft, FULL)).toEqual(a.onAnswer(draft, FULL));
    expect(b.log.some((e) => e.step === 'feature')).toBe(false);
  });

  describe('A history_strict', () => {
    it('a capable-companies list no longer counts as past awards', () => {
      const calls = [FULL[0], FULL[1], call('find_capable_contractors', ['W9115126CA011']), FULL[3]];
      expect(createHarness(PLAN).onAnswer('Plan.', calls)).not.toMatch(/still needs evidence/);
      const msg = createHarness(PLAN, { features: feats('history_strict') }).onAnswer('Plan.', calls);
      expect(msg).toMatch(/still needs evidence/);
      expect(msg).toMatch(/search_past_contracts/);
    });
    it('only rewrites the history line, and copies the rest', () => {
      const base = requirementsForV2(PLAN).requirements;
      const strict = strictHistory(base);
      expect(strict.find((x) => x.id === 'history')?.tools).toEqual(['search_past_contracts', 'search_idv_contracts', 'get_award_detail']);
      expect(strict.filter((x) => x.id !== 'history')).toEqual(base.filter((x) => x.id !== 'history'));
      expect(strict[0]).not.toBe(base[0]);
    });
  });

  describe('B widen_thin', () => {
    it('a required list search that came back empty is run again, broader, once', () => {
      const calls = [FULL[0], FULL[1], call('search_past_contracts', []), FULL[3]];
      const h = createHarness(AP1, { features: feats('widen_thin') });
      const first = h.onAnswer('Plan.', calls);
      expect(first).toMatch(/came back with almost nothing/);
      expect(first).toMatch(/past awards/);
      expect(h.onAnswer('Plan.', calls)).not.toMatch(/came back with almost nothing/);
    });
    it('does not fire when the model already searched that way again, or the list has records', () => {
      const reqs = requirementsForV2(AP1).requirements;
      expect(thinRequirements(reqs, FULL).map((x) => x.id)).toEqual([]);
      expect(thinRequirements(reqs, [...FULL.filter((c) => c.tool !== 'search_past_contracts'), call('search_past_contracts', []), call('search_past_contracts', [])]).map((x) => x.id)).toEqual([]);
      expect(thinRequirements(reqs, [FULL[0], FULL[1], call('search_past_contracts', ['W9115126CA011']), FULL[3]]).map((x) => x.id)).toEqual(['history']);
      expect(thinRequirements(reqs, [FULL[0], FULL[1], FULL[3]]).map((x) => x.id)).toEqual([]);
    });
  });

  describe('C ledger', () => {
    it('lists records the tools returned and the draft left out, open and recompete work first', () => {
      const items = unusedRecords('Bid on W9126G27RA009.', FULL);
      const ids = items.map((x) => x.id);
      expect(ids).not.toContain('W9126G27RA009');
      expect(ids.slice(0, 4)).toEqual(['W9126G27RA010', 'W9115123D0003', 'W9115123D0005', 'W9126G23D0038']);
      expect(ids).toContain('W9115126CA011');
      expect(items[0].context).toMatch(/Work order W9126G27RA010/);
    });
    it('a record two searches returned ranks above one only one returned', () => {
      const calls = [call('search_past_contracts', ['W9115126CA011', 'W9115125CA023']), call('get_award_detail', ['W9115125CA023'])];
      expect(unusedRecords('', calls)[0].id).toBe('W9115125CA023');
    });
    it('entity ids and SAM hex notice ids are not records to account for', () => {
      const text = JSON.stringify({ uei: 'DVBLNG9UHP65', notice_id: 'd9996c25cfa144eda9a9ad2eeec90cb8', piid: '36C24823P0010' });
      expect(recordIdsIn(text)).toEqual(['36C24823P0010']);
    });
    it('puts the ledger into the write-up, then the claim check runs as usual', () => {
      const h = createHarness(AP1, { features: feats('ledger') });
      const msg = h.onAnswer('Bid on W9126G27RA009.', FULL) ?? '';
      expect(msg).toMatch(/Evidence ledger/);
      expect(msg).toMatch(/W9126G27RA010/);
      expect(msg).toMatch(/Do not call more tools/);
      expect(h.log.find((e) => e.step === 'feature')).toMatchObject({ feature: 'ledger' });
      h.onAnswer('Bid on W9126G27RA009. Also reviewed: W9126G27RA010 (wrong trade).', FULL);
      expect(h.log.at(-1)?.step).toBe('claim_check');
    });
    it('rides on the final step when one runs, instead of adding a pass', () => {
      // PLAN also has an optional set-aside goal line that is not investigated, so the final step runs.
      const h = createHarness(PLAN, { features: feats('ledger') });
      const msg = h.onAnswer('Bid on W9126G27RA009.', FULL) ?? '';
      expect(msg).toMatch(/^Write the final answer/);
      expect(msg.indexOf('Evidence ledger')).toBeLessThan(msg.indexOf('--- CURRENT DRAFT ---'));
    });
  });

  describe('D open_fit', () => {
    it('opens the records the draft leads with, never ones already opened, once', () => {
      const calls = [...FULL, call('get_award_detail', ['W9115123D0003'])];
      expect(unopenedLeads('First W9115123D0003, then W9115123D0005 and W9126G27RA009, then W9115126CA011.', calls))
        .toEqual(['W9115123D0005', 'W9126G27RA009', 'W9115126CA011']);
      const h = createHarness(AP1, { features: feats('open_fit') });
      expect(h.onAnswer('Lead with W9115123D0005.', calls)).toMatch(/none of them has been opened/);
      expect(h.onAnswer('Lead with W9115123D0005.', calls) ?? '').not.toMatch(/none of them has been opened/);
    });
    it('a record the draft names that no tool listed is left to the claim check', () => {
      expect(unopenedLeads('Lead with W9999999D9999.', FULL)).toEqual([]);
    });
  });

  describe('review of #3534 (Codex + Neon)', () => {
    it('never takes a UEI for a record, whatever its key, nor an uppercase UUID', () => {
      const text = JSON.stringify({
        rows: [{ piid: 'W9126G27RA009', recipientUei: 'DVBLNG9UHP65', incumbent_uei: 'F3U6Q6NH6V98' }, { piid: 'W9126G27RA010', recipient_uei: 'DVBLNG9UHP65' }],
        id: '1B4E28BA-2FA1-11D2-883F-0016D3CCA427',
      });
      expect(recordIdsIn(text)).toEqual(['W9126G27RA009', 'W9126G27RA010']);
    });

    it('lists each record once per result, hyphenated or not', () => {
      expect(recordIdsIn('W91151-23-D-0003 then W9115123D0003')).toHaveLength(1);
    });

    it('a company list or one-record lookup never makes the past-awards line thin', () => {
      const companies = { tool: 'find_capable_contractors', result_excerpt: JSON.stringify({ result_state: 'results', rows: [{ name: 'Acme', uei: 'DVBLNG9UHP65' }] }) };
      expect(thinRequirements(requirementsForV2(AP1).requirements, [FULL[0], FULL[1], companies, FULL[3]]).map((x) => x.id)).not.toContain('history');
    });

    it('find_opportunities counts open notices and recompetes in their own horizon', () => {
      const find = { tool: 'find_opportunities', result_excerpt: JSON.stringify({ horizons: { open_now: { items: [] }, coming_back: { items: [{ piid: 'W9115123D0003' }, { piid: 'W9115123D0005' }] } } }) };
      const ids = thinRequirements(requirementsForV2(AP1).requirements, [find, FULL[2], FULL[3]]).map((x) => x.id);
      expect(ids).toContain('open');
      expect(ids).not.toContain('recompete');
    });

    it('an award detail opens its own record, not the parent or successor candidates it lists', () => {
      const list = call('get_expiring_contracts', ['W9115123D0003', 'W9115123D0005']);
      const detail = { tool: 'get_award_detail', args: { piid: 'W9115123D0003' }, result_excerpt: JSON.stringify({ piid: 'W9115123D0003', successor: { candidates: [{ piid: 'W9115123D0005' }] } }) };
      expect(unopenedLeads('Lead with W9115123D0003, then W9115123D0005.', [list, detail])).toEqual(['W9115123D0005']);
    });

    it('a ledger on the final step forbids tool calls, keeps $ text as written, and drops "no closing section"', () => {
      const extra = call('get_expiring_contracts', ["W9115123D0007 $' $& price"]);
      const h = createHarness(AP1, { features: feats('ledger') });
      const draft = 'Plan: bid W9126G27RA009.';
      // One continuation first (no contact yet), so the ledger rides on the final step (Neon re-review of #3534).
      expect(h.onAnswer(draft, FULL.slice(0, 3))).toMatch(/still needs evidence/);
      const msg = h.onAnswer(draft, [...FULL, extra]);
      expect(h.log.some((e) => e.step === 'final')).toBe(true);
      expect(msg).toMatch(/Evidence ledger/);
      expect(msg).toMatch(/Do not call more tools/);
      expect(msg).toContain("$' $&");
      expect(msg).not.toMatch(/no closing section is needed/);
      expect(msg!.split('--- CURRENT DRAFT ---')).toHaveLength(2);
    });

    it('a successor candidate nested in one past-award row does not make the search look full', () => {
      const past = { tool: 'search_past_contracts', result_excerpt: JSON.stringify({ result_state: 'results', rows: [{ piid: 'W9115126CA011' }], status_checks: [{ piid: 'W9115126CA011', successor: { candidates: [{ piid: 'W9115126CA099' }] } }] }) };
      expect(thinRequirements(requirementsForV2(AP1).requirements, [FULL[0], FULL[1], past, FULL[3]]).map((x) => x.id)).toContain('history');
    });

    it('one task-order row counts once, not again for the parent vehicle in its award key', () => {
      const past = { tool: 'search_past_contracts', result_excerpt: JSON.stringify({ result_state: 'results', rows: [{ piid: 'N0018921F3006', generatedId: 'CONT_AWD_N0018921F3006_9700_N0017819D7162_9700', usaSpendingUrl: 'https://www.usaspending.gov/award/CONT_AWD_N0018921F3006_9700_N0017819D7162_9700' }] }) };
      expect(thinRequirements(requirementsForV2(AP1).requirements, [FULL[0], FULL[1], past, FULL[3]]).map((x) => x.id)).toContain('history');
    });

    it('open notices without a solicitation number still count as rows', () => {
      const rows = Array.from({ length: 5 }, (_, i) => ({ notice_id: `${'a'.repeat(31)}${i}`, solicitation_number: null }));
      const find = { tool: 'find_opportunities', result_excerpt: JSON.stringify({ horizons: { open_now: { items: rows }, coming_back: { items: [{ piid: 'W9115123D0003' }, { piid: 'W9115123D0005' }] } } }) };
      expect(thinRequirements(requirementsForV2(AP1).requirements, [find, FULL[2], FULL[3]]).map((x) => x.id)).not.toContain('open');
    });

    it('one open notice with both a notice id and a solicitation number counts once', () => {
      const find = { tool: 'find_opportunities', result_excerpt: JSON.stringify({ horizons: { open_now: { items: [{ notice_id: 'b'.repeat(32), solicitation_number: 'W9126G27RA009' }] }, coming_back: { items: [{ piid: 'W9115123D0003' }, { piid: 'W9115123D0005' }] } } }) };
      expect(thinRequirements(requirementsForV2(AP1).requirements, [find, FULL[2], FULL[3]]).map((x) => x.id)).toContain('open');
    });

    it('the same notice in two searches counts once', () => {
      const a = { tool: 'find_opportunities', result_excerpt: JSON.stringify({ horizons: { open_now: { items: [{ notice_id: 'c'.repeat(32), solicitation_number: 'W9126G27RA009' }] }, coming_back: { items: [{ piid: 'W9115123D0003' }, { piid: 'W9115123D0005' }] } } }) };
      const b = { tool: 'search_sam_opportunities', result_excerpt: JSON.stringify({ results: [{ noticeId: 'c'.repeat(32), solicitationNumber: 'W9126G27RA009' }] }) };
      expect(thinRequirements(requirementsForV2(AP1).requirements, [a, b, FULL[2], FULL[3]]).map((x) => x.id)).toContain('open');
    });

    it('a 12-character PIID in a table next to "(no UEI)" is still a record', () => {
      expect(recordIdsIn('| Acme (no UEI) | 47QTCA20D001 |')).toEqual(['47QTCA20D001']);
    });

    it('an award key in the arguments opens the order, not its parent vehicle', () => {
      const list = call('search_past_contracts', ['W9115126FA027', 'W9115123D0003']);
      const detail = { tool: 'get_award_detail', args: { id: 'CONT_AWD_W9115126FA027_9700_W9115123D0003_9700' }, result_excerpt: '{}' };
      expect(unopenedLeads('Lead with W9115126FA027, then W9115123D0003.', [list, detail])).toEqual(['W9115123D0003']);
    });

    it('history_strict leaves a trace entry', () => {
      expect(createHarness(AP1, { features: feats('history_strict') }).log).toContainEqual({ step: 'feature', feature: 'history_strict', detail: ['history'] });
    });
  });
});
