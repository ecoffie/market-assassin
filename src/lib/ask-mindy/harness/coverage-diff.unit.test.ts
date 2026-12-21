/** The offline coverage diff (scripts/eval/app-arm/coverage-diff.mts): why the candidate lacks a record the reference cites. */
import { describe, expect, it } from 'vitest';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { callLabel, idFates, load, loadEvidenceRun, recordIds } from '../../../../scripts/eval/app-arm/coverage-diff.mts';

describe('coverage diff', () => {
  it('finds record ids, not figures, dates or codes', () => {
    expect(recordIds('Order 80XYZ024FA110 ($1,200,000, 2026-01-04, NAICS 561210) and W912DY-25-R-0001'))
      .toEqual(['80XYZ024FA110', 'W912DY25R0001']);
  });
  it('counts a long USAspending award key as the contract\'s own number (step 13 double count)', () => {
    expect(recordIds('80XYZ022DA002 and CONT_IDV_80XYZ022DA002_8000; CONT_AWD_80XYZ026FA073_8000_80XYZ022DA002_8000'))
      .toEqual(['80XYZ022DA002', '80XYZ026FA073']);
  });

  it('a standalone award key (_-NONE-_-NONE-) is its own number (Neon nit on #3544)', () => {
    expect(recordIds('CONT_AWD_W9124J25P0123_9700_-NONE-_-NONE- and W9124J25P0123')).toEqual(['W9124J25P0123']);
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

describe('coverage diff: Codex review of #3547', () => {
  it('a reference id is retrieved only as a whole token, not as the prefix of a longer id', () => {
    expect(idFates('Bid W912DY24C0001.', '', '{"piid":"W912DY24C00010"}')[0].fate).toBe('never_retrieved');
    // A PIID with its modification suffix is the same record; a longer PIID is not (break-it pass on #3547).
    expect(idFates('Bid W912DY24C0001.', '', '{"piid":"W912DY24C0001-P00001"}')[0].fate).toBe('retrieved_not_written');
    // A query echo is not a retrieval (Codex on #3547: not-found get_award_detail echoes queried.piid).
    expect(idFates('Bid 36C24823P0010.', '', '{"queried":{"piid":"36C24823P0010"},"award":null}')[0].fate).toBe('never_retrieved');
    expect(idFates('Bid W912DY24C0001.', '', '{"generatedId":"CONT_AWD_W912DY24C0001_9700_-NONE-_-NONE-"}')[0].fate).toBe('retrieved_not_written');
    expect(idFates('See 80XYZ027VABHB3_RFI.', '', '{"notice":"80XYZ027VABHB3_RFI"}')[0].fate).toBe('retrieved_not_written');
  });
  it('a candidate trace counts for cross-run retrieval even when it errored, answered nothing or has no pair', () => {
    const dir = mkdtempSync(join(tmpdir(), 'covdiff-ev-'));
    mkdirSync(join(dir, 'a'));
    const calls = [{ tool: 'get_expiring_contracts', result_excerpt: '{"piid":"36C24823P0010"}' }];
    writeFileSync(join(dir, 'a', 'X.r1.json'), JSON.stringify({ answer: '', error: 'timeout', tool_calls: calls }));
    expect(loadEvidenceRun(dir, 'a', 'X', 1)?.calls[0].evidence).toContain('36C24823P0010');
    // It crashed, so what it lacks is unknown (break-it pass on #3547).
    expect(loadEvidenceRun(dir, 'a', 'X', 1)?.incomplete).toBe(true);
    // A requested run with no file is unseen: incomplete, so its records are unknown (break-it pass on #3547).
    expect(loadEvidenceRun(dir, 'a', 'X', 2)).toEqual({ run: 'r2', answer: '', calls: [], incomplete: true });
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
