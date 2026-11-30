import { describe, it, expect } from 'vitest';
import { checkMrrCells } from './acceptance-checks';
import type { RenderedCell } from './grounding';

const cell = (label: string, text: string, state: RenderedCell['state'] = 'value'): RenderedCell => ({ label, text, state, evidence: [] });
const failed = (cells: RenderedCell[]) => checkMrrCells(cells).filter((c) => !c.ok).map((c) => c.id);

// A report that is right on every #2672 point.
const GOOD: RenderedCell[] = [
  cell('§5 Primary NAICS', '333318'),
  cell('§5 NAICS description', 'Other Commercial and Service Industry Machinery Manufacturing. NAICS 333318 was merged into 333310 in NAICS 2022'),
  cell('§5 SBA size standard', '1,000 employees'),
  cell('§9 Award 1 contract number', '0063 (order under W900KK19D0001)'),
  cell('§9 Award 1 amount', '$58,000,000 — obligated'),
  cell('§9 Award 1 other amounts', '$61,257,759 current award amount · $67,538,269 ceiling'),
  cell('§12 Rule of Two determination', 'Not determined'),
  cell('§12 Capable small-business parent companies counted', 'Unknown / Insufficient evidence', 'unknown'),
  cell('§11 Supplier 1 socioeconomic', 'WOSB (listed in SAM; SBA certification not confirmed here)'),
  cell('§15 Small business footprint', 'Not determined: no firms came back from SAM for these codes.'),
];

describe('MRR acceptance checks', () => {
  it('a correct report passes every check', () => {
    expect(failed(GOOD)).toEqual([]);
  });

  it('§9: an unlabelled or "lifetime" amount, a bare order PIID and the old footnote each fail', () => {
    expect(failed([...GOOD, cell('§9 Award 2 amount', '$67,538,269')])).toContain('s9-amount-labels');
    expect(failed([...GOOD, cell('§9 Award 2 amount', '$67,538,269 — award lifetime total to date')])).toEqual(expect.arrayContaining(['s9-amount-labels', 's9-no-lifetime']));
    expect(failed([...GOOD, cell('§9 Award 2 contract number', '0063')])).toContain('s9-order-parent');
    expect(failed([...GOOD, cell('§9 Award history finding', 'Offers: not reported by USASpending.')])).toContain('s9-no-not-reported-footnote');
  });

  it('§12: "Not met" from an empty or unknown pool fails; "Not met" with capable firms counted passes', () => {
    const swap = (det: string, counted: RenderedCell) => GOOD.map((c) => c.label === '§12 Rule of Two determination' ? cell(c.label, det) : c.label === '§12 Capable small-business parent companies counted' ? counted : c);
    expect(failed(swap('Not met', cell('§12 Capable small-business parent companies counted', 'Recorded: 0 — capable firms', 'true_zero')))).toContain('s12-no-not-met-from-empty-pool');
    expect(failed(swap('Not met', cell('§12 Capable small-business parent companies counted', 'Unknown', 'unknown')))).toContain('s12-no-not-met-from-empty-pool');
    expect(failed(swap('Not met', cell('§12 Capable small-business parent companies counted', '1')))).not.toContain('s12-no-not-met-from-empty-pool');
    expect(failed([...GOOD, cell('§12 Agency small-business context', 'Based on a sample (2 of 2) of firms.')])).toContain('s12-no-full-sample');
    expect(failed([...GOOD, cell('§15 Market diversity', 'Rule of Two not met.')])).toContain('s15-repeats-s12');
  });

  it('§5: a retired NAICS shown as Unknown, without the merge note or size standard, fails', () => {
    const bad = GOOD.map((c) => c.label === '§5 NAICS description' ? cell(c.label, 'Unknown', 'unknown') : c.label === '§5 SBA size standard' ? cell(c.label, 'Unknown', 'unknown') : c);
    const r = checkMrrCells(bad).find((c) => c.id === 's5-retired-naics')!;
    expect(r.ok).toBe(false);
    expect(r.detail).toEqual(expect.arrayContaining(['no "merged into" note']));
    expect(failed(GOOD.map((c) => c.label === '§5 Primary NAICS' ? cell(c.label, '541330') : c))).not.toContain('s5-retired-naics');
  });

  it('§11: AI-host text, camelCase field names and "self-certified" fail', () => {
    expect(failed([...GOOD, cell('§11 Supplier list', 'certificationStatus says 8(a) is active; use certificationStatus[].note.')])).toContain('s11-no-host-text');
    expect(failed([...GOOD, cell('§11 Supplier 2 socioeconomic', 'never say self-certified')])).toEqual(expect.arrayContaining(['s11-no-host-text', 's11-no-self-certified']));
    expect(failed([...GOOD, cell('§11 Supplier 3 location', 'Size from eCFR table')])).not.toContain('s11-no-host-text');
  });

  it('no data-freshness dates anywhere', () => {
    expect(failed([...GOOD, cell('§15 Total measured market', '$1.2B (data through 2026-10-31)')])).toContain('no-freshness-dates');
    expect(failed([...GOOD, cell('§9 Award history', 'Award history as of Nov 2026')])).toContain('no-freshness-dates');
  });

  it('§12 (#2809): a failure reason with a tool name, raw error or em dash fails; plain "Couldn\'t assess" passes', () => {
    const det = (reason: string) => cell('§12 Rule of Two determination', `Unknown / Insufficient evidence \u2014 ${reason}`, 'unknown');
    expect(failed([...GOOD.filter((c) => c.label !== '§12 Rule of Two determination'),
      det("Couldn't assess: the market-depth check did not complete, so the Rule of Two is not determined.")])).toEqual([]);
    for (const bad of ['assess_market_depth failed: ECONNRESET', 'HTTP 503 from upstream', 'status is undetermined', 'suppliers \u2014 not counted']) {
      expect(failed([...GOOD, det(bad)])).toContain('s12-plain-failure');
    }
  });

  it('§9 (#2813): an office zero is only for a real office', () => {
    const zero = (t: string) => cell('§9 Award history', `Recorded: 0 \u2014 ${t}`, 'true_zero');
    expect(failed([...GOOD, zero('No matching buyer-history awards for contracting office ZZ9999 under the stated NAICS/PSC/geography.')])).toContain('s9-office-zero-real-office');
    expect(failed([...GOOD, zero('Contracting office W900KK has federal awards, but none under the stated NAICS/PSC/geography.')])).toEqual([]);
    expect(failed([...GOOD, zero('No matching award history found for the stated filters.')])).toEqual([]);
  });

  it('§9 (#2813): "in-scope buyer history" must say how many descriptions name the work', () => {
    const f = (t: string) => cell('§9 Award history finding', t);
    expect(failed([...GOOD, f('22 in-scope buyer-history award row(s) for the stated filters.')])).toContain('s9-code-only-not-prior-purchases');
    expect(failed([...GOOD, f('22 in-scope buyer-history award row(s) for the stated filters. None of the 22 award descriptions mention the requirement: they show what this office buys under the same code, not prior purchases of this work.')])).toEqual([]);
  });
});
