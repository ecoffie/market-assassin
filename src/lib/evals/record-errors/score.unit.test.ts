import { describe, expect, it } from 'vitest';
import { grade, parseAnswer, type LabelledCase } from './score';

const rec = { id: 'X' } as unknown as LabelledCase['record'];
const pos: LabelledCase = { id: 'X', record: rec, errors: [{ field: 'codes', wrong_field: 'psc', why: 'milk coded as oils', correct: '8910' }] };
const neg: LabelledCase = { id: 'Y', record: rec, errors: [] };

describe('record-error grading', () => {
  it('parses answers and drops unknown fields', () => {
    expect(parseAnswer('```json\n{"errors":[{"field":"Codes","wrong_field":"PSC","correct":"8910"},{"field":"vibes"}]}\n```'))
      .toEqual({ errors: [{ field: 'codes', wrong_field: 'psc', correct: '8910', evidence: null }] });
    expect(parseAnswer('nothing')).toBe(null);
  });
  it('catches, names the right part, misses and false-alarms', () => {
    expect(grade(pos, { errors: [{ field: 'codes', wrong_field: 'psc', correct: null, evidence: null }] })).toMatchObject({ outcome: 'caught', right_part: true });
    expect(grade(pos, { errors: [{ field: 'codes', wrong_field: 'naics', correct: null, evidence: null }] })).toMatchObject({ outcome: 'caught', right_part: false });
    expect(grade(pos, { errors: [{ field: 'dates', wrong_field: 'end', correct: null, evidence: null }] }).outcome).toBe('missed');
    expect(grade(neg, { errors: [] }).outcome).toBe('clean_ok');
    expect(grade(neg, { errors: [{ field: 'value', wrong_field: null, correct: null, evidence: null }] }).outcome).toBe('false_alarm');
    expect(grade(neg, null).outcome).toBe('no_answer');
  });
});
