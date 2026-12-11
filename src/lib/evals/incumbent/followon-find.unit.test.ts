import { describe, expect, it } from 'vitest';
import { findPrompt, gradeFind, normPiid, parseFindAnswer, sameCompany, summarizeFind, type FindCase } from './followon-find';

const base: FindCase = {
  id: 'H9223919C0002', kept: false, label_followon: 'H9223924C0002', label_winner: "NISGA'A CIOPS LLC",
  facts: {
    buyer: 'Department of Defense / U.S. Special Operations Command / HQ USASOC CONTRACTING', description: 'JSOMTC MEDICAL INSTRUCTOR SUPPORT SVCS',
    psc: 'U099', naics: '541990', start: '2018-11-01', end: '2024-05-08', incumbent: '1PROSPECT TECHNOLOGIES, LLC', place_state: 'NC',
  },
};

describe('findPrompt', () => {
  it('gives the record and never the answer', () => {
    const { user } = findPrompt(base);
    expect(user).toContain('JSOMTC');
    expect(user).not.toContain('H9223924C0002');
    expect(user).not.toContain('NISGA');
  });
});

describe('parseFindAnswer', () => {
  it('reads fenced JSON and treats "null"/"unknown" strings as missing', () => {
    const a = parseFindAnswer('```json\n{"found":true,"followon_piid":"H92239-24-C-0002","winner":"Nisga\'a CIOPS","incumbent_kept":false,"source":"null"}\n```');
    expect(a).toEqual({ found: true, followon_piid: 'H92239-24-C-0002', winner: "Nisga'a CIOPS", incumbent_kept: false, source: null });
    expect(parseFindAnswer('{"found":false,"incumbent_kept":"unknown"}')?.incumbent_kept).toBe(null);
    expect(parseFindAnswer('no idea')).toBe(null);
  });
});

describe('sameCompany', () => {
  it('ignores legal suffixes and punctuation but not distinctive words', () => {
    expect(sameCompany("NISGA'A CIOPS LLC", "Nisga'a CIOPS")).toBe(true);
    expect(sameCompany('ADAMS AND ASSOCIATES INC', 'Adams & Associates')).toBe(true);
    expect(sameCompany('CHENEGA GLOBAL PROTECTION, LLC', 'Chenega Infinity')).toBe(false);
    expect(sameCompany(null, 'X')).toBe(false);
    expect(sameCompany('A.I.S., INC.', 'A.I.S., Inc.')).toBe(true);
  });
});

describe('gradeFind', () => {
  it('credits the keep call, the winner and the exact award number separately', () => {
    const g = gradeFind(base, { found: true, followon_piid: 'H92239-24-C-0002', winner: "Nisga'a CIOPS", incumbent_kept: false, source: null });
    expect(g).toEqual({ keep_call: true, winner: true, piid: true, found: true });
    expect(normPiid('h92239-24-c-0002')).toBe('H9223924C0002');
  });
  it('accepts the incumbent or its labelled affiliate as the winner of a KEPT case', () => {
    const kept: FindCase = { ...base, kept: true, label_winner: 'G4S JORDAN JV', facts: { ...base.facts, incumbent: 'G4S SECURE INTEGRATION LLC' } };
    expect(gradeFind(kept, { found: true, followon_piid: null, winner: 'G4S Jordan JV', incumbent_kept: true, source: null }).winner).toBe(true);
    expect(gradeFind(kept, { found: true, followon_piid: null, winner: 'G4S Secure Integration', incumbent_kept: true, source: null }).winner).toBe(true);
  });
  it('scores a missing answer as wrong on every count', () => {
    expect(gradeFind(base, null)).toEqual({ keep_call: false, winner: false, piid: false, found: false });
  });
});

describe('summarizeFind', () => {
  it('reports the keep call on lost cases separately', () => {
    const row = (kept: boolean, keep_call: boolean) => ({ id: 'x', kept, keep_call, winner: false, piid: false, found: true, ok: true, ms: 1000, cost_usd: 0.01 });
    const s = summarizeFind('m', [row(true, true), row(false, false), row(false, true), row(true, true)]);
    expect(s.keep_call).toBe(0.75);
    expect(s.keep_call_lost).toBe(0.5);
    expect(s.cost_usd).toBeCloseTo(0.04);
  });
});
