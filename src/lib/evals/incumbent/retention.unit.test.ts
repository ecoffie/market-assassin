import { describe, expect, it } from 'vitest';
import { parseAnswer, promptFor, summarize, type RetentionCase } from './retention';

const c: RetentionCase = {
  id: 'W911SD19C0004', kept: true,
  facts: {
    agency: 'Department of Defense', sub_agency: 'Department of the Army', office: 'W6QM MICC-WEST POINT',
    description: 'COLLECTION OF REFUSE AND RECYCLING AT US ARMY GARRISON WEST POINT', psc: 'S205', naics: '562111',
    start: '2019-01-31', end: '2024-05-15', potential_value_usd: 19_530_000, set_aside: 'NO SET ASIDE USED.',
    extent_competed: 'COMPETED UNDER SAP', offers: 1, incumbent: 'DONATO MARANGI, INC', incumbent_parent: 'DONATO MARANGI, INC', place_state: 'NY',
  },
};

describe('incumbent retention prompt', () => {
  it('shows the record as it stood before the recompete, and never the follow-on', () => {
    const { user } = promptFor(c, 'facts');
    expect(user).toContain('offers received 1');
    expect(user).toContain('$19.5M');
    expect(user).not.toContain('parent:');
    expect(promptFor(c, 'id_only').user).not.toContain('REFUSE');
  });
});

describe('parseAnswer', () => {
  it('reads p_keep from JSON, fenced or embedded, and rejects anything out of range', () => {
    expect(parseAnswer('{"p_keep":0.7,"reason":"x"}')).toEqual({ p_keep: 0.7, reason: 'x' });
    expect(parseAnswer('```json\n{"p_keep":"0.2"}\n```')?.p_keep).toBe(0.2);
    expect(parseAnswer('Answer: {"p_keep": 0.4}')?.p_keep).toBe(0.4);
    expect(parseAnswer('{"p_keep":1.4}')).toBe(null);
    expect(parseAnswer('maybe')).toBe(null);
  });
});

describe('summarize', () => {
  const row = (kept: boolean, p: number | null) => ({ id: 'x', kept, p_keep: p, ms: 1000, cost_usd: 0.001, ok: p != null });
  it('scores a perfect ranker 1 and counts a missing answer as 0.5, not the base rate', () => {
    const s = summarize('m', 'facts', [row(true, 0.9), row(true, 0.8), row(false, 0.2), row(false, null)], { bootstrap: 0 });
    expect(s.auc).toBe(1);
    expect(s.answered).toBe(3);
    expect(s.keep_rate).toBe(0.5);
    expect(s.brier).toBeCloseTo((0.01 + 0.04 + 0.04 + 0.25) / 4);
    expect(s.brier_skill).toBeCloseTo(1 - s.brier / 0.25);
  });
  it('gives zero skill to always answering the keep rate', () => {
    const s = summarize('base', 'facts', [row(true, 0.5), row(false, 0.5)], { bootstrap: 0 });
    expect(s.brier_skill).toBeCloseTo(0);
    expect(s.auc).toBe(0.5);
  });
});
