/**
 * Wiring for saved Total spend provenance (2026-12-05, Codex review of a28772007):
 * - office rows are always 'office_sampled' (never saved);
 * - the cache version is bumped so pre-basis rows are not served;
 * - spend_scope is server-derived from the resolved market filter and returned on BOTH the cached and
 *   the fresh response;
 * - both save paths send that response scope, never form values.
 */
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const root = join(__dirname, '..', '..', '..');
const read = (p: string) => readFileSync(join(root, p), 'utf8');

describe('TMR → target provenance wiring', () => {
  const tmr = read('src/app/api/app/target-market-research/route.ts');

  it('office rows are always office_sampled; only a category match is agency_category', () => {
    expect(tmr).toMatch(/const totalSpendingBasis: TotalSpendingBasis = isOfficeLevel\s*\n\s*\? 'office_sampled'\s*\n\s*: \(accurateTotal > 0 \? 'agency_category' : 'agency_sampled'\);/);
    expect(tmr).not.toContain("'office_own'");
  });

  it('SPEND_SCHEMA_VERSION is bumped to sv13', () => {
    expect(tmr).toContain("const SPEND_SCHEMA_VERSION = 'sv13';");
  });

  it('spend_scope is built from the resolved marketFilter and returned on cached + fresh responses', () => {
    expect(tmr).toContain('const spendScope = buildSpendScope({ marketFilter, naics, states: normStates, excludeDOD: !!excludeDOD });');
    expect(tmr.match(/spend_scope: spendScope,/g)?.length).toBe(2);
  });

  it('both save paths pass the response spend scope', () => {
    const panel = read('src/components/app/panels/MarketResearchPanel.tsx');
    const modal = read('src/components/app/panels/triage/StartTrackingModal.tsx');
    expect(panel).toContain('setSpendScope(data.spend_scope');
    expect(panel).toContain('...targetSnapshotFromRow(row, spendScope),');
    expect(panel).toContain('spendScope={spendScope}');
    expect(modal).toContain('...targetSnapshotFromRow(current, spendScope),');
  });
});
