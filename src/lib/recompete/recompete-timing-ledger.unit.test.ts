/**
 * The follow-on timing notes are customer-visible numbers. They must match the T6 ledger row they quote
 * (docs/benchmarks/GOVCON-BENCH-LEDGER.md, "T6 proper, all 82 … from BigQuery awards"), so a re-measure that changes
 * the ledger fails here until the copy is updated (Reviewer A, #3217).
 */
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { FOLLOW_ON_TIMING_NOTES } from './recompete-timing';

const ledger = readFileSync(join(process.cwd(), 'docs/benchmarks/GOVCON-BENCH-LEDGER.md'), 'utf8');
const section = ledger.slice(ledger.indexOf('**T6 proper, all 82'));
const table = section.slice(0, section.indexOf('Read (82'));

// | Lead time | Median gap | Within 30 | Within 90 | Starts >90 later | Starts >90 earlier | Kept median | Lost median |
function row(lead: string): { median: number; within90: number; later90: number } {
  const line = table.split('\n').find((l) => l.startsWith(`| ${lead} |`));
  expect(line, `T6 ledger row for ${lead}`).toBeTruthy();
  const cells = line!.split('|').map((c) => c.trim()).filter(Boolean);
  return { median: Number(cells[1].replace(/[^\d.-]/g, '')), within90: Number(cells[3].replace('%', '')), later90: Number(cells[4].replace('%', '')) };
}

describe('follow-on timing notes match the T6 ledger', () => {
  it('the sample size is the ledger\'s', () => {
    expect(section).toMatch(/82\/82 awards found/);
    expect(FOLLOW_ON_TIMING_NOTES.basis).toContain('82 hand-confirmed recompetes');
    expect(FOLLOW_ON_TIMING_NOTES.basis).toContain('not a random sample');
  });
  it('90 days: the within-90-days share', () => {
    expect(FOLLOW_ON_TIMING_NOTES.near).toContain(`${row('90 days').within90}%`);
  });
  it('180 days: the >90-days-later share and the median', () => {
    const r = row('180 days');
    expect(FOLLOW_ON_TIMING_NOTES.window).toContain(`${r.later90}%`);
    expect(FOLLOW_ON_TIMING_NOTES.window).toContain(`median ${r.median} days later`);
  });
  it('365 days: the >90-days-later share and the median', () => {
    const r = row('365 days');
    expect(FOLLOW_ON_TIMING_NOTES.likely_extended).toContain(`${r.later90}%`);
    expect(FOLLOW_ON_TIMING_NOTES.likely_extended).toContain(`median ${r.median} days later`);
  });
});
