import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const h = vi.hoisted(() => ({ answer: (async () => '{}') as (prompt: string) => Promise<string> }));
vi.mock('./llm-router', async (orig) => ({
  ...(await orig<object>()),
  generateBriefingJson: async (_t: string, _s: string, prompt: string) => ({ text: await h.answer(prompt), provider: 'fake', model: 'fake' }),
}));
import { generateLinkedPlays, LINKED_PLAY_TIMEOUT_MS, wantedByConfirmedList } from './linked-plays';

const opp = (sourceId: string, over = {}) => ({ sourceId, title: 'Systems support', agency: 'Department of Education', incumbent: 'Example Holder LLC', value: 1, status: 'Expiring 2027-05-01', ...over });
const good = { strategyName: ' Team up ', suggestedOpener: 'Hello', whyTarget: ['Holds the work', 7, ''], whoToContact: 'BD Director' };
const all = () => true;
beforeEach(() => { vi.spyOn(console, 'warn').mockImplementation(() => undefined); });
afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); });

describe('generateLinkedPlays', () => {
  it('stamps the record id and holder, and drops malformed list values', async () => {
    h.answer = async () => JSON.stringify({ ...good, sourceId: 'OTHER', targetCompany: 'Other Inc' });
    expect(await generateLinkedPlays([opp('A-1')], all)).toEqual([{
      sourceId: 'A-1', playNumber: 1, strategyName: 'Team up', targetCompany: 'Example Holder LLC', whyTarget: ['Holds the work'], whoToContact: [], suggestedOpener: 'Hello', followUpMessage: '',
    }]);
  });

  it('leaves out an answer with no strategy or opener, or that is not JSON', async () => {
    for (const a of [JSON.stringify({ ...good, strategyName: '' }), JSON.stringify({ ...good, suggestedOpener: 5 }), 'sorry']) {
      h.answer = async () => a;
      expect(await generateLinkedPlays([opp('A-1')], all)).toEqual([]);
    }
  });

  it('removes a date that is not in the record', async () => {
    h.answer = async () => JSON.stringify({ ...good, suggestedOpener: 'Ends 2027-05-01, meet on 2027-02-02' });
    expect((await generateLinkedPlays([opp('A-1')], all))[0].suggestedOpener).toBe('Ends 2027-05-01, meet on (date not in source data)');
  });

  it('a call that never answers is abandoned at the time limit, and the others are kept', async () => {
    vi.useFakeTimers();
    h.answer = (p) => (p.includes('Slow work') ? new Promise<string>(() => undefined) : Promise.resolve(JSON.stringify(good)));
    const done = generateLinkedPlays([opp('SLOW', { title: 'Slow work' }), opp('A-1')], all);
    await vi.advanceTimersByTimeAsync(LINKED_PLAY_TIMEOUT_MS);
    expect((await done).map((p) => p.sourceId)).toEqual(['A-1']);
  });

  it('makes no call for an unwanted opportunity or one with no holder', async () => {
    const spy = vi.fn(async () => JSON.stringify(good)); h.answer = spy;
    expect(await generateLinkedPlays([opp('A-1', { incumbent: ' ' })], all)).toEqual([]);
    expect(await generateLinkedPlays([opp('A-1')], () => false)).toEqual([]);
    expect(spy).not.toHaveBeenCalled();
  });
});

describe('wantedByConfirmedList', () => {
  it('needs a list that names a known agency and accepts the buyer', () => {
    const ed = opp('A-1');
    expect(wantedByConfirmedList([['Department of Education']])(ed)).toBe(true);
    expect(wantedByConfirmedList([['Department of Veterans Affairs'], ['not an agency']])(ed)).toBe(false);
    expect(wantedByConfirmedList([])(ed)).toBe(false);
  });
});
