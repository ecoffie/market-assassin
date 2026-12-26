/** The stored weekly template: every play and signal names one opportunity in the same briefing, or it is not stored. */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const model = vi.hoisted(() => ({ reply: {} as Record<string, unknown>, prompts: [] as string[] }));
vi.mock('./llm-router', async (orig) => ({
  ...(await orig<object>()),
  generateBriefingJson: async (_job: string, _system: string, prompt: string) => { model.prompts.push(prompt); return { provider: 'fake', model: 'fake', text: JSON.stringify(model.reply) }; },
}));
import { generateWeeklyDeepDiveFromContracts } from './weekly-briefing-generator';

const contract = (contractNumber: string, agency: string) => ({
  contractNumber, contractName: `${agency} systems support`, agency, incumbent: 'Example Incumbent LLC', value: 5_000_000, naicsCode: '541512',
  expirationDate: '2026-06-30', daysUntilExpiration: 172, setAside: '', description: 'Systems support',
});
const CONTRACTS = [contract('EDU0001', 'Department of Education'), contract('VA0001', 'Department of Veterans Affairs')];
const NOTICES = { totalMatched: 12, sourcesSought: 2, preSol: 0, rfp: 1, rfq: 0, combined: 0 } as Parameters<typeof generateWeeklyDeepDiveFromContracts>[1];
const play = (strategyName: string, extra: object = {}) => ({ playNumber: 1, strategyName, targetCompany: 'Prime', whyTarget: ['Fit'], whoToContact: ['BD'], suggestedOpener: 'Hello', followUpMessage: 'Again', ...extra });
const signal = (headline: string, extra: object = {}) => ({ headline, source: 'News', implication: 'Matters', actionRequired: false, ...extra });
const generate = () => generateWeeklyDeepDiveFromContracts(CONTRACTS, NOTICES, { savedNaics: ['541512'] });

let warn: ReturnType<typeof vi.spyOn>;
beforeEach(() => { vi.useFakeTimers({ toFake: ['Date'] }); vi.setSystemTime(new Date('2026-01-08T20:00:00Z')); model.prompts = []; warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined); });
afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); });

describe('generateWeeklyDeepDiveFromContracts: sourceId on plays and signals', () => {
  it('keeps an item that copied an opportunity id, with its other fields untouched', async () => {
    const plays = [play('Education', { sourceId: 'EDU0001' }), play('VA', { sourceId: 'VA0001' })];
    const signals = [signal('Education news', { sourceId: 'EDU0001' })];
    model.reply = { opportunities: [], teamingPlays: plays, marketSignals: signals };
    const t = await generate();
    expect(t.opportunities.map((o) => o.sourceId)).toEqual(['EDU0001', 'VA0001']);
    expect(t.teamingPlays).toEqual(plays);
    expect(t.marketSignals).toEqual(signals);
  });

  it('drops a missing or made-up id, even when the wording names an agency in the briefing', async () => {
    model.reply = {
      teamingPlays: [play('Department of Education Partnership'), play('Department of Education', { sourceId: 'MADE-UP-1' }), play('x', { sourceId: '' })],
      marketSignals: [signal('Department of Education news'), signal('Education', { sourceId: 'MADE-UP-1' })],
    };
    const t = await generate();
    expect(t.teamingPlays).toEqual([]);
    expect(t.marketSignals).toEqual([]);
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('dropped 3 teaming plays'));
  });

  it('a reply whose sections are not lists stores empty sections, and keeps the opportunities', async () => {
    model.reply = { teamingPlays: 'none', marketSignals: { headline: 'x' } };
    const t = await generate();
    expect(t).toMatchObject({ teamingPlays: [], marketSignals: [] });
    expect(t.opportunities).toHaveLength(2);
  });

  it('asks for the id on both sections, and says never to make one up', async () => {
    model.reply = {};
    await generate();
    expect(model.prompts[0]).toMatch(/"teamingPlays" -.*\bsourceId\b/);
    expect(model.prompts[0]).toMatch(/"marketSignals" -.*\bsourceId\b/);
    expect(model.prompts[0]).toContain('Never make up a sourceId');
  });
});
