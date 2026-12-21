/** The offline coverage diff (scripts/eval/app-arm/coverage-diff.mts): why the candidate lacks a record the reference cites. */
import { describe, expect, it } from 'vitest';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { callLabel, idFates, idTokens, load, recordIds } from '../../../../scripts/eval/app-arm/coverage-diff.mts';

describe('coverage diff', () => {
  it('finds record ids, not figures, dates or codes', () => {
    expect(recordIds('Order 80XYZ024FA110 ($1,200,000, 2026-01-04, NAICS 561210) and W912DY-25-R-0001'))
      .toEqual(['80XYZ024FA110', 'W912DY25R0001']);
  });
  it('counts a long USAspending award key as the contract\'s own number (step 13 double count)', () => {
    expect(recordIds('80XYZ022DA002 and CONT_IDV_80XYZ022DA002_8000; CONT_AWD_80XYZ026FA073_8000_80XYZ022DA002_8000'))
      .toEqual(['80XYZ022DA002', '80XYZ026FA073']);
  });
  it('sorts each reference id by why the candidate lacks it', () => {
    const f = idFates('Due Jan 4: 70ABCD27R00000001 and 70ABCD27Q00000002; past 80XYZ024FA110', 'Bid 70ABCD27R00000001', '{"notice":"70ABCD27Q00000002"}');
    expect(f).toEqual([
      { id: '70ABCD27R00000001', fate: 'in_both_answers' },
      { id: '70ABCD27Q00000002', fate: 'retrieved_not_written' },
      { id: '80XYZ024FA110', fate: 'never_retrieved' },
    ]);
  });
  it('labels a call with the arguments that steer it', () => {
    expect(callLabel({ tool: 'find_opportunities', args: { query: 'IT services', agency: 'DHS', limit: 10 }, tool_error: true }))
      .toBe('find_opportunities(query="IT services", agency="DHS") [error]');
  });
});

describe('coverage diff: review fixes (Neon review of #3527)', () => {
  it('keeps long and underscored record ids and drops reports, Federal Register entries and standards', () => {
    expect(recordIds('PANXYZ-27-P-0000061064, ABCD12826REMOTEINSPECTIONSYSTEM, 80XYZ027VABHB3_RFI, GAO-26-107850, FR-2025-08-27, NIST-800-171'))
      .toEqual(['PANXYZ27P0000061064', 'ABCD12826REMOTEINSPECTIONSYSTEM', '80XYZ027VABHB3RFI']);
  });
  it('an errored, empty or missing trace is never compared', () => {
    const dir = mkdtempSync(join(tmpdir(), 'covdiff-'));
    mkdirSync(join(dir, 'a'));
    writeFileSync(join(dir, 'a', 'X.r1.json'), JSON.stringify({ answer: 'ok', error: 'timeout' }));
    writeFileSync(join(dir, 'a', 'X.r2.json'), JSON.stringify({ answer: '  ' }));
    writeFileSync(join(dir, 'a', 'X.r3.json'), JSON.stringify({ answer: 'Bid on 70ABCD27R00000001', tool_calls: [] }));
    expect(load(dir, 'a', 'X', 1)).toBe('a errored');
    expect(load(dir, 'a', 'X', 2)).toBe('a empty answer');
    expect(load(dir, 'a', 'X', 4)).toBe('a missing');
    expect(load(dir, 'a', 'X', 3)).toMatchObject({ answer: 'Bid on 70ABCD27R00000001' });
  });
});

describe('coverage diff: cut evidence (Codex review of #3527)', () => {
  it('an id missing from a cut result is unknown, not never retrieved', () => {
    const ref = 'Due Jan 4: 70ABCD27R00000001 and 70ABCD27Q00000002';
    expect(idFates(ref, '', '{"x":"70ABCD27R00000001"}', true)).toEqual([
      { id: '70ABCD27R00000001', fate: 'retrieved_not_written' },
      { id: '70ABCD27Q00000002', fate: 'unknown_truncated' },
    ]);
    expect(idFates(ref, '', '{"x":"70ABCD27R00000001"}', false)[1].fate).toBe('never_retrieved');
  });
});

describe('coverage diff: whole-token record ids (PR #3569 Codex P2)', () => {
  it('an id never matches inside a longer id in the evidence', () => {
    const ref = 'Bid W1AB1226F0101.';
    expect(idFates(ref, '', '{"piid":"W1AB1226F01010"}', false)[0].fate).toBe('never_retrieved');
    expect(idFates(ref, '', '{"piid":"W1AB1226F01010"}', true)[0].fate).toBe('unknown_truncated');
    expect(idFates(ref, '', '{"piid":"W1AB1226F0101"}', false)[0].fate).toBe('retrieved_not_written');
    expect(idFates(ref, 'We bid W1AB1226F0101.', '{"piid":"W1AB1226F01010"}', false)[0].fate).toBe('in_both_answers');
    expect(idTokens('W1AB1226F01010 and w1ab-1226-f0101').has('W1AB1226F0101')).toBe(true);
    expect(idTokens('{"piid":"W1AB1226F01010"}').has('W1AB1226F0101')).toBe(false);
  });
});
