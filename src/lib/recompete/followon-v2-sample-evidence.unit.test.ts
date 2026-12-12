import { describe, expect, it } from 'vitest';
import { candidateCheck, impliedCall, normUei, parseSampleSize, summarize, summaryLine, unknownReason } from './followon-v2-sample-evidence';

describe('impliedCall', () => {
  it('KEPT when predecessor recipient UEI equals the row incumbent UEI', () => {
    expect(impliedCall({ 'Recipient UEI': 'ABC123' }, 'ABC123')).toBe('KEPT');
  });
  it('compares UEIs trimmed and case-normalized', () => {
    expect(impliedCall({ 'Recipient UEI': ' abc123 ' }, 'ABC123\n')).toBe('KEPT');
    expect(impliedCall({ 'Recipient UEI': 'ABC123' }, ' abc123')).toBe('KEPT');
  });
  it('LOST only when both UEIs are known and differ', () => {
    expect(impliedCall({ 'Recipient UEI': 'ABC123' }, 'ZZZ999')).toBe('LOST');
  });
  it('UNKNOWN on USAspending error, not found, or undefined', () => {
    expect(impliedCall({ error: 'HTTP 503' }, 'ABC123')).toBe('UNKNOWN');
    expect(impliedCall(null, 'ABC123')).toBe('UNKNOWN');
    expect(impliedCall(undefined, 'ABC123')).toBe('UNKNOWN');
  });
  it('UNKNOWN when a UEI is missing or blank on either side', () => {
    expect(impliedCall({ 'Recipient UEI': null }, 'ABC123')).toBe('UNKNOWN');
    expect(impliedCall({ 'Recipient UEI': '  ' }, 'ABC123')).toBe('UNKNOWN');
    expect(impliedCall({ 'Recipient UEI': 'ABC123' }, null)).toBe('UNKNOWN');
    expect(impliedCall({ 'Recipient UEI': 'ABC123' }, '')).toBe('UNKNOWN');
  });
  it('an error marker is never treated as an award even if it carries a UEI', () => {
    expect(impliedCall({ error: 'x', 'Recipient UEI': 'ABC123' }, 'ABC123')).toBe('UNKNOWN');
  });
});

describe('candidateCheck (follow-on own USAspending recipient)', () => {
  it('MATCH / MISMATCH with normalization', () => {
    expect(candidateCheck({ 'Recipient UEI': ' zzz999' }, 'ZZZ999')).toBe('MATCH');
    expect(candidateCheck({ 'Recipient UEI': 'AAA111' }, 'ZZZ999')).toBe('MISMATCH');
  });
  it('UNKNOWN when absent, errored, or a UEI is missing (never a mismatch)', () => {
    expect(candidateCheck(null, 'ZZZ999')).toBe('UNKNOWN');
    expect(candidateCheck({ error: 'fetch failed: boom' }, 'ZZZ999')).toBe('UNKNOWN');
    expect(candidateCheck({ 'Recipient UEI': '' }, 'ZZZ999')).toBe('UNKNOWN');
    expect(candidateCheck({ 'Recipient UEI': 'AAA111' }, null)).toBe('UNKNOWN');
  });
});

describe('unknownReason', () => {
  it('names each cause', () => {
    expect(unknownReason({ error: 'HTTP 500' }, null, 'U')).toContain('predecessor lookup failed: HTTP 500');
    expect(unknownReason(null, null, 'U')).toContain('predecessor award not found');
    expect(unknownReason({ 'Recipient UEI': null }, null, 'U')).toContain('no recipient UEI');
    expect(unknownReason({ 'Recipient UEI': 'A' }, { error: 'fetch failed: x' }, null)).toContain('row has no incumbent_uei');
    expect(unknownReason({ 'Recipient UEI': 'A' }, { error: 'fetch failed: x' }, 'A')).toContain('follow-on lookup failed');
  });
  it('null when nothing is unknown', () => {
    expect(unknownReason({ 'Recipient UEI': 'A' }, { 'Recipient UEI': 'A' }, 'A')).toBeNull();
  });
});

describe('summary', () => {
  it('counts UNKNOWN separately and prints it', () => {
    const s = summarize([
      { implied_call: 'KEPT', candidate_check: 'MATCH' },
      { implied_call: 'LOST', candidate_check: 'MISMATCH' },
      { implied_call: 'UNKNOWN', candidate_check: 'UNKNOWN' },
      { implied_call: 'UNKNOWN', candidate_check: 'UNKNOWN' },
    ]);
    expect(s).toEqual({ kept: 1, lost: 1, unknown: 2, wrongCandidate: 1 });
    expect(summaryLine(s)).toContain('UNKNOWN 2');
    expect(summaryLine(s)).toContain('KEPT 1, LOST 1');
  });
});

describe('parseSampleSize', () => {
  it('accepts positive integers', () => {
    expect(parseSampleSize('40')).toBe(40);
    expect(parseSampleSize(' 5 ')).toBe(5);
  });
  it.each(['abc', 'NaN', '0', '-3', '1.5', '', '1e3', 'Infinity'])('rejects %j with a clear error', (raw) => {
    expect(() => parseSampleSize(raw)).toThrow(/--n must be a positive integer/);
  });
});

describe('normUei', () => {
  it('handles non-strings', () => {
    expect(normUei(undefined)).toBeNull();
    expect(normUei(42)).toBeNull();
    expect(normUei(' ab ')).toBe('AB');
  });
});
