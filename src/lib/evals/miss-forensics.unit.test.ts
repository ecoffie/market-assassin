/**
 * Miss forensics across runs (docs/agents/known-traps.md, T9 summary-claims-unchecked). The motivating case: the
 * Tampa VA janitorial contract was reported as "never found" by Haiku when one run had retrieved it and dropped it.
 */
import { describe, expect, it } from 'vitest';
import { assertNeverFound, entityIds, mergeAcrossQuestions, missForensics, recordIds, type ForensicRun } from './miss-forensics';

const TAMPA = '36C24823P0010';
const reference = `Recompete the Tampa VA janitorial order ${TAMPA} (incumbent UEI ZCCVJNG4D9R3) before FY2026Q3; also bid W9126G27RA009 and 80SSC027K0001.`;

const runs: ForensicRun[] = [
  { run: 'r1', answer: 'Bid W9126G27RA009.', calls: [
    { tool: 'get_expiring_contracts', evidence: `{"contracts":[{"piid":"${TAMPA}","recipient_uei":"ZCCVJNG4D9R3"}]}` },
    { tool: 'find_opportunities', evidence: '{"horizons":{"open_now":{"items":[{"notice_id":"W9126G27RA009"}]}}}' },
  ] },
  { run: 'r2', answer: 'Nothing open.', calls: [{ tool: 'search_past_contracts', evidence: '{"awards":[]}' }] },
  { run: 'r3', answer: 'Nothing.', calls: [{ tool: 'search_past_contracts', evidence: '{"awards":[]}' }] },
];

describe('missForensics', () => {
  it('a record retrieved in ONE run is retrieved_not_used, never "never found" (Tampa VA)', () => {
    const f = missForensics(reference, runs);
    const tampa = f.records.find((r) => r.id === TAMPA)!;
    expect(tampa).toMatchObject({ fate: 'retrieved_not_used', retrievedIn: ['r1'], retrievedBy: ['get_expiring_contracts'], usedIn: [] });
    expect(() => assertNeverFound(f, TAMPA)).toThrow(/retrieved in run\(s\) r1 by get_expiring_contracts/);
  });

  it('used in any run is used; never retrieved only when no run had it and nothing was cut', () => {
    const f = missForensics(reference, runs);
    expect(f.records.find((r) => r.id === 'W9126G27RA009')!.fate).toBe('used');
    expect(f.records.find((r) => r.id === '80SSC027K0001')!.fate).toBe('never_retrieved');
    expect(() => assertNeverFound(f, '80SSC027K0001')).not.toThrow();
    expect(() => assertNeverFound(f, 'W9126G27RA009')).toThrow(/was used/);
  });

  it('matches whole ids only: W912DY24C0001 is not inside W912DY24C00010; a USAspending key and a hyphenated PIID count (Codex on #3547)', () => {
    const ref = 'Bid W912DY24C0001.';
    const near = missForensics(ref, [{ run: 'r1', answer: '', calls: [{ tool: 'search_past_contracts', evidence: '{"piid":"W912DY24C00010"}' }] }]);
    expect(near.records[0].fate).toBe('never_retrieved');
    expect(() => assertNeverFound(near, 'W912DY24C0001')).not.toThrow();
    for (const evidence of ['{"generatedId":"CONT_AWD_W912DY24C0001_9700_-NONE-_-NONE-"}', '{"piid":"W912DY-24-C-0001"}']) {
      const f = missForensics(ref, [{ run: 'r1', answer: '', calls: [{ tool: 'search_past_contracts', evidence }] }]);
      expect(f.records[0].fate).toBe('retrieved_not_used');
    }
  });

  it('a cut result makes a missing record unknown, not never retrieved', () => {
    const cut = [...runs.slice(0, 2), { run: 'r3', answer: '', calls: [{ tool: 'search_past_contracts', evidence: '{"awards":[{"pi', truncated: true }] }];
    const f = missForensics(reference, cut);
    expect(f.records.find((r) => r.id === '80SSC027K0001')!.fate).toBe('unknown_truncated');
    expect(() => assertNeverFound(f, '80SSC027K0001')).toThrow(/unknown/);
  });

  it('a failed call is not a retrieval', () => {
    const f = missForensics(`order ${TAMPA}`, [{ run: 'r1', answer: '', calls: [{ tool: 'get_expiring_contracts', evidence: TAMPA, error: true }] }]);
    expect(f.records[0].fate).toBe('never_retrieved');
  });

  it('company ids (UEI under a uei key) and fiscal-year tokens are excluded from every count', () => {
    const f = missForensics(reference, runs);
    expect(f.excluded).toEqual({ entity: ['ZCCVJNG4D9R3'], date: ['FY2026Q3'] });
    expect(f.records.map((r) => r.id).sort()).toEqual([TAMPA, '80SSC027K0001', 'W9126G27RA009'].sort());
    expect(f.counts).toEqual({ used: 1, retrieved_not_used: 1, never_retrieved: 1, unknown_truncated: 0 });
    expect(() => assertNeverFound(f, 'ZCCVJNG4D9R3')).toThrow(/not a record/);
  });

  it('reports the share of retrieved-but-unused records per tool, largest first', () => {
    const multi: ForensicRun[] = [{ run: 'r1', answer: '', calls: [
      { tool: 'get_expiring_contracts', evidence: 'W912DY24C0001 W912DY24C0002' },
      { tool: 'search_past_contracts', evidence: 'W912DY24C0003' },
    ] }];
    const f = missForensics('W912DY24C0001 W912DY24C0002 W912DY24C0003', multi);
    expect(f.topTools).toEqual([
      { tool: 'get_expiring_contracts', records: 2, share: 2 / 3 },
      { tool: 'search_past_contracts', records: 1, share: 1 / 3 },
    ]);
  });

  it('recordIds keeps records, drops figures, dates, codes and standards; entityIds reads uei/duns/cage keys', () => {
    expect(recordIds('Order 80XYZ024FA110 ($1,200,000, 2026-01-04, NAICS 561210), GAO-26-107850 and W912DY-25-R-0001'))
      .toEqual(['80XYZ024FA110', 'W912DY25R0001']);
    expect([...entityIds('{"recipientUei":"SMNWM6HN79X5","cage_code":"1ABC2","piid":"W912DY25R0001"}')].sort()).toEqual(['1ABC2', 'SMNWM6HN79X5']);
  });
  it('a 32-hex SAM notice id that starts with 8 digits is a record, not a date (Neon on #3547)', () => {
    const hex = '38472910ABCDEF1234567890ABCDEF12';
    const f = missForensics(`Bid ${hex}.`, [{ run: 'r1', answer: '', calls: [{ tool: 'search_sam_opportunities', evidence: '{"items":[]}' }] }]);
    expect(f.excluded.date).toEqual([]);
    expect(f.records.map((r) => r.id)).toEqual([hex]);
    // A real ISO timestamp is still a date.
    expect(missForensics('Due 20261201T1500Z, bid 36C24823P0010.', runs).excluded.date).toEqual(['20261201T1500Z']);
  });

  it('a UEI only the reference names or retrieved is a company, not a never-retrieved record (Neon on #3547)', () => {
    const one: ForensicRun[] = [{ run: 'r1', answer: '', calls: [{ tool: 'search_sam_opportunities', evidence: '{"items":[]}' }] }];
    expect(missForensics('Team with the incumbent (UEI ZCCVJNG4D9R3).', one).excluded.entity).toEqual(['ZCCVJNG4D9R3']);
    const viaRef = missForensics('Team with ABCD12345EFG.', one, { referenceEvidence: '{"recipient_uei":"ABCD12345EFG"}' });
    expect(viaRef.excluded.entity).toEqual(['ABCD12345EFG']);
    expect(viaRef.records).toEqual([]);
  });

  it('with no candidate run, nothing can be called never retrieved (Neon on #3547)', () => {
    expect(() => missForensics(reference, [])).toThrow(/at least one candidate run/);
  });
  it('mergeAcrossQuestions: a contract used under AP1 and absent under AP2 is one used record (Codex on #3547)', () => {
    const ap1 = missForensics('Bid W9126G27RA009.', [{ run: 'r1', answer: 'Bid W9126G27RA009.', calls: [] }]);
    const ap2 = missForensics('Bid W9126G27RA009 and 80SSC027K0001.', [{ run: 'r1', answer: '', calls: [{ tool: 'get_expiring_contracts', evidence: '{"piid":"80SSC027K0001"}' }] }]);
    for (const parts of [[{ id: 'AP1', forensics: ap1 }, { id: 'AP2', forensics: ap2 }], [{ id: 'AP2', forensics: ap2 }, { id: 'AP1', forensics: ap1 }]]) {
      const all = mergeAcrossQuestions(parts);
      expect(all.counts).toEqual({ used: 1, retrieved_not_used: 1, never_retrieved: 0, unknown_truncated: 0 });
      expect(all.records.find((r) => r.id === 'W9126G27RA009')!.usedIn).toEqual(['AP1:r1']);
      expect(all.topTools).toEqual([{ tool: 'get_expiring_contracts', records: 1, share: 1 }]);
    }
  });
  it('runs that crashed or answered nothing make missing records unknown, not never retrieved (break-it pass on #3547)', () => {
    const dead: ForensicRun[] = [1, 2, 3].map((n) => ({ run: `r${n}`, answer: '', calls: [], incomplete: true }));
    const f = missForensics('Bid 80SSC027K0001.', dead);
    expect(f.records[0].fate).toBe('unknown_truncated');
    expect(() => assertNeverFound(f, '80SSC027K0001')).toThrow(/unknown/);
  });
});
