import { describe, expect, it } from 'vitest';
import { parseUsaspendingNaics } from './find-followon';

describe('parseUsaspendingNaics', () => {
  it.each([
    [{ code: '541611', description: 'Consulting' }, '541611', 'Consulting'],
    [{ code: 236220, description: null }, '236220', null],
    ['541611', '541611', null],
    ['541611 - Admin Consulting', '541611', 'Admin Consulting'],
    [{ code: '[object Object]' }, null, null],
    [{}, null, null],
    [null, null, null],
    ['not a code', null, null],
  ])('%j -> %s', (input, code, description) => {
    expect(parseUsaspendingNaics(input)).toEqual({ code, description });
  });
});
