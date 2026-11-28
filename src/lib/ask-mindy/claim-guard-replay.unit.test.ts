import { describe, it, expect } from 'vitest';
import { toTurn, replayClaims } from './claim-guard-replay';

const rows = JSON.stringify({ contracts: [{ piid: '36C24827C0008', set_aside_type: 'NO SET ASIDE USED.' }] });

describe('claim-guard replay (read-only firing-rate report)', () => {
  it('normalises exported turns in the shapes transcripts use', () => {
    expect(toTurn({ text: 'hi', tool_results: [{ a: 1 }] }, 'f#0', '2026-11-28')).toEqual({ id: 'f#0', answer: 'hi', evidence: ['{"a":1}'], today: '2026-11-28' });
    expect(toTurn({ id: 'Q19', answer: 'x', evidence: ['e'], today: '2026-12-01' }, 'f', '2026-11-28')).toMatchObject({ id: 'Q19', today: '2026-12-01' });
    expect(toTurn({ evidence: [] }, 'f', '2026-11-28')).toBeNull();
  });
  it('reports turns flagged, counts by kind and the sentence that fired', () => {
    const r = replayClaims([
      { id: 'G1', answer: 'Pitch 36C24827C0008: it was set aside for SDVOSBs.', evidence: [rows], today: '2026-11-28' },
      { id: 'OK', answer: '36C24827C0008 was not set aside; pitch on past work.', evidence: [rows], today: '2026-11-28' },
    ]);
    expect(r).toMatchObject({ turns: 2, turnsFlagged: 1, byKind: { set_aside_mismatch: 1 } });
    expect(r.hits[0]).toMatchObject({ id: 'G1', kind: 'set_aside_mismatch', contract: '36C24827C0008', sentence: 'Pitch 36C24827C0008: it was set aside for SDVOSBs.' });
  });
});
