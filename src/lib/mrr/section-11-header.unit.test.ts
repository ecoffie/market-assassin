/** MRR-07 / MRR-08: §11 says how much SAM size data exists before the table, and never implies firms were contacted. */
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { sizeCoverageField } from './section-11-suppliers';

const ev = { source: 'Mindy MCP assess_market_depth', retrievedAt: '2026-11-30T00:00:00.000Z', query: {} };
const call = (result: Record<string, unknown>, ok = true) => ({ calls: [{ tool: 'assess_market_depth', args: { naics: '541330' }, evidence: ev, ok, result }] }) as never;

describe('sizeCoverageField (MRR-07)', () => {
  it('low coverage with exceptions: says the table reflects missing size data, not an empty market', () => {
    const f = sizeCoverageField(call({ size_status_coverage: 0.001, small_status_y: 1, small_status_n: 0, small_status_exception: 996, small_status_unknown: 3 }));
    expect(f.state).toBe('value');
    const t = (f as { value: string }).value;
    expect(t).toMatch(/^SAM size data: a small-business size is stated for 0\.1% of the 1,000 registered firms in NAICS 541330 in this area \(small 1 · not small 0 · SBA size exception 996 · not stated 3\)\./);
    expect(t).toMatch(/SBA size exception are not evaluated against the exception standard here/);
    expect(t).toMatch(/reflects missing size data, not an empty market/);
  });

  it('full coverage: no "missing size data" line; one firm reads singular', () => {
    const t = (sizeCoverageField(call({ size_status_coverage: 1, small_status_y: 1, small_status_n: 0, small_status_exception: 0, small_status_unknown: 0 })) as { value: string }).value;
    expect(t).toMatch(/100% of the 1 registered firm in NAICS 541330/);
    expect(t).not.toMatch(/missing size data|not evaluated against/);
  });

  it('a failed or silent depth call is Unknown, never 0%', () => {
    expect(sizeCoverageField(call({}, false)).state).toBe('unknown');
    expect(sizeCoverageField(call({ size_status_coverage: null })).state).toBe('unknown');
    expect(sizeCoverageField({ calls: [] } as never).state).toBe('unknown');
  });
});

describe('§11 rendering (MRR-07 / MRR-08)', () => {
  const assemble = readFileSync(join(__dirname, 'assemble.ts'), 'utf8');
  it('the coverage line and the "not contacted" line sit above the table', () => {
    expect(assemble).toMatch(/Sources identified from public data .* None of these firms has been contacted\./);
    expect(assemble).toContain("collector.render('§11 SAM size-data coverage', sizeCoverageField(s11))");
  });
  it('a missing POC is the preparer\'s to complete, not "Unknown"', () => {
    expect(assemble).toContain("poc.state === 'unknown' ? '[To be completed by preparer]' : poc.text");
  });
});
