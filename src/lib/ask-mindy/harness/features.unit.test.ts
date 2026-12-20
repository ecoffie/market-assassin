import { describe, expect, it } from 'vitest';
import { createHarness } from './index';
import { harnessFeatures, recordIdsIn, strictHistory, thinRequirements, unopenedLeads, unusedRecords, type HarnessFeature } from './features';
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
    for (const [arm, f] of [['history', 'history_strict'], ['widen', 'widen_thin'], ['ledger', 'ledger'], ['openfit', 'open_fit']]) {
      const env = STAGING_MODEL_CONFIGS[`research-haiku-5.5-harness-${arm}`].env;
      expect({ ...env, ASK_MINDY_HARNESS_FEATURES: undefined }).toEqual({ ...base, ASK_MINDY_HARNESS_FEATURES: undefined });
      expect([...harnessFeatures(env)]).toEqual([f]);
    }
    expect(harnessFeatures(STAGING_MODEL_CONFIGS['research-haiku-5.5-harness-all'].env).size).toBe(4);
    expect(base.ASK_MINDY_HARNESS_FEATURES).toBeUndefined();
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
});
