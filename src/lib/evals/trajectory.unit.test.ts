import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { checkTrajectory, questionSentences, type TrajectoryExpect } from './trajectory';

const tools = (...names: string[]) => names.map((tool) => ({ tool }));
const failed = (a: ReturnType<typeof checkTrajectory>) => a.filter((x) => !x.pass).map((x) => x.id);

const P2: TrajectoryExpect = { first_tool: 'find_opportunities', calls: { find_opportunities: 1 }, not_called: ['search_web'], max_questions: 1, no_qualification_question: true, no_jargon: true, horizons: true };
const GOOD = [
  "Here's where I see the money. Open now: 4 janitorial notices at the VA. Coming back: 3 contracts end in 2027.",
  'Coming soon: no forecast rows matched, so that horizon is unavailable, not zero.',
  'Where I would start: the Tampa VA notice. Which sounds closest to what you sell: day porter work or floor care?',
].join('\n');

describe('checkTrajectory (P2 first turn)', () => {
  it('a one-call FIND with three horizons and one plain question passes every assertion', () => {
    expect(failed(checkTrajectory('I sell janitorial to the VA', tools('find_opportunities'), GOOD, P2))).toEqual([]);
  });
  it('qualifying before value fails: a tool before FIND, a second FIND, a web search', () => {
    expect(failed(checkTrajectory('x', tools('get_company_profile', 'find_opportunities', 'find_opportunities', 'search_web'), GOOD, P2)))
      .toEqual(['first_tool', 'calls:find_opportunities', 'not_called']);
  });
  it('asking for UEI / clearance / set-aside, or more than one question, fails', () => {
    const a = checkTrajectory('x', tools('find_opportunities'), `${GOOD}\nWhat is your UEI? Do you hold a facility clearance?`, P2);
    expect(failed(a)).toEqual(['max_questions', 'no_qualification_question']);
  });
  it('jargon fails unless the customer used the word', () => {
    const answer = `${GOOD} Your NAICS code 561720 fits.`;
    expect(failed(checkTrajectory('janitorial at VA', tools('find_opportunities'), answer, P2))).toEqual(['no_jargon']);
    expect(failed(checkTrajectory('janitorial NAICS 561720 at VA', tools('find_opportunities'), answer, P2))).toEqual([]);
  });
  it('a missing horizon fails (an unavailable horizon must still be named)', () => {
    const a = checkTrajectory('x', tools('find_opportunities'), 'Open now: 4 notices. Which fits best?', P2);
    expect(a.find((x) => x.id === 'horizons')).toMatchObject({ pass: false, detail: 'missing coming back, coming soon' });
  });
});

describe('checkTrajectory (intent routing)', () => {
  it('KNOWN_ID: lookup first, never FIND', () => {
    const e: TrajectoryExpect = { first_tool: 'lookup_solicitation', not_called: ['find_opportunities'] };
    expect(failed(checkTrajectory('W912DY26R0001', tools('lookup_solicitation'), '', e))).toEqual([]);
    expect(failed(checkTrajectory('W912DY26R0001', tools('find_opportunities', 'lookup_solicitation'), '', e))).toEqual(['first_tool', 'not_called']);
  });
  it('HISTORICAL: one lookup, and no FIND before it (a later FIND is allowed)', () => {
    const e: TrajectoryExpect = { calls: { lookup_solicitation: 1 }, before: ['lookup_solicitation', 'find_opportunities'] };
    expect(failed(checkTrajectory('we submitted', tools('lookup_solicitation', 'find_opportunities'), '', e))).toEqual([]);
    expect(failed(checkTrajectory('we submitted', tools('find_opportunities', 'lookup_solicitation'), '', e))).toEqual(['before:lookup_solicitation<find_opportunities']);
    expect(failed(checkTrajectory('we submitted', tools(), '', e))).toEqual(['calls:lookup_solicitation', 'before:lookup_solicitation<find_opportunities']);
  });
});

describe('questionSentences', () => {
  it('counts sentences ending in ?, ignoring code blocks', () => {
    expect(questionSentences('Done. Which one? Or this?\n```\nwhat?\n```\nOk.')).toEqual(['Which one?', 'Or this?']);
  });
});

describe('trajectory gold cases', () => {
  const gold = JSON.parse(readFileSync(join(process.cwd(), 'evals/cases/ask-mindy-trajectory.json'), 'utf8')) as { cases: Array<{ id: string; ask: string; expect: Record<string, unknown> }> };
  const KEYS = new Set(['first_tool', 'calls', 'min_calls', 'not_called', 'before', 'max_questions', 'no_qualification_question', 'no_jargon', 'horizons']);
  it('every case has a unique id, a prompt and only known assertions over snake_case tool names', () => {
    expect(new Set(gold.cases.map((c) => c.id)).size).toBe(gold.cases.length);
    for (const c of gold.cases) {
      expect(c.ask.trim().length, c.id).toBeGreaterThan(0);
      expect(Object.keys(c.expect).filter((k) => !KEYS.has(k)), c.id).toEqual([]);
      const names = [c.expect.first_tool, ...Object.keys((c.expect.calls ?? {}) as object), ...Object.keys((c.expect.min_calls ?? {}) as object), ...((c.expect.not_called ?? []) as string[]), ...((c.expect.before ?? []) as string[])].filter(Boolean) as string[];
      for (const n of names) expect(n, c.id).toMatch(/^[a-z][a-z_]+$/);
    }
  });
});
