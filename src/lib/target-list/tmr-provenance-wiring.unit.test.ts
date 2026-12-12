/**
 * Wiring for saved Total spend provenance (2026-12-05):
 * - office rows are always 'office_sampled' (never saved);
 * - the cache version is bumped (sv21) for the snapshot/scope cache shape;
 * - both save paths send the ROW's own server-signed target_snapshot, captured with the row object, so a
 *   later results refresh cannot pair one row's data with another (no panel-level scope state);
 * - neither save route reads client-supplied spend/incumbent fields.
 */
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const root = join(__dirname, '..', '..', '..');
const read = (p: string) => readFileSync(join(root, p), 'utf8');

describe('TMR → target provenance wiring', () => {
  const tmr = read('src/app/api/app/target-market-research/route.ts');

  it('office rows (by name OR hasSpecificOffice) are office_sampled; only a category match is agency_category', () => {
    expect(tmr).toMatch(/const isOfficeLevel = [^;]*\|\| a\.hasSpecificOffice === true;/);
    expect(tmr).toContain('const isRollupRow = !isOfficeLevel;');
    // The same classification feeds rollup generation.
    expect(tmr).toContain('if (isOfficeLevel) officeLevelRows.add(row);');
    expect(tmr).toMatch(/const totalSpendingBasis: TotalSpendingBasis = !isRollupRow\s*\n\s*\? 'office_sampled'\s*\n\s*: \(tierTotal !== null \? 'agency_category' : 'agency_sampled'\);/);
  });

  it('SPEND_SCHEMA_VERSION is bumped to sv24', () => {
    expect(tmr).toContain("const SPEND_SCHEMA_VERSION = 'sv24';");
  });

  it('the drawer and the modal send the row’s own snapshot; no panel-level scope state remains', () => {
    const panel = read('src/components/app/panels/MarketResearchPanel.tsx');
    const modal = read('src/components/app/panels/triage/StartTrackingModal.tsx');
    // handleAddToList(row) is called with the drawer's selected row object.
    expect(panel).toMatch(/const handleAddToList = useCallback\(async \(row: AgencyTableRow\)[\s\S]*?target_snapshot: row\.target_snapshot \?\? null,/);
    expect(panel).toContain('onAdd={() => handleAddToList(selectedRow)}');
    expect(panel).toContain('target_snapshot: r.target_snapshot ?? null,');
    expect(panel).not.toMatch(/spendScope|setSpendScope/);
    expect(modal).toContain('target_snapshot: current.target_snapshot ?? null,');
    expect(modal).not.toMatch(/spendScope/);
  });

  it('the agency table sends the profile States filter and refetches when it changes', () => {
    const panel = read('src/components/app/panels/MarketResearchPanel.tsx');
    expect(panel).toContain('locationStates={formData.locationStates}');
    expect(panel).toContain('locationStates: locationStates || [],');
    expect(panel).toContain("(locationStates || []).join(',')");
    // A state-only change is a different search for the "Agencies to review" count.
    expect(panel).toMatch(/const agencyTableSearchKey = agencySearchKey\(\[[\s\S]*?stateSetKey\(formData\.locationStates\),\s*\]\);/);
  });

  it('neither save route parses client spend/incumbent fields', () => {
    for (const p of ['src/app/api/app/triage/route.ts', 'src/app/api/app/target-list/route.ts']) {
      const src = read(p);
      expect(src).toContain('spendFieldsFromSnapshot(');
      expect(src).not.toMatch(/(body|payload)\.(total_spending|incumbents)/);
    }
  });

  it('My Target List Undo sends the server receipt and strips the plain spend fields; contacts use the lookup name', () => {
    const card = read('src/components/app/panels/MyTargetListPanel.tsx');
    expect(card).toContain("undo_receipt === 'string' ? deletedJson.undo_receipt : null");
    expect(card).toContain('target_undo: undoReceipt');
    expect(card).toMatch(/total_spending: _ts, total_spending_window: _tw, total_spending_scope: _tsc, incumbents: _inc,/);
    expect(card).toContain('office={t.office_name}');
  });

  it('the drawer shows the tier amount, uses the server hint, and tracks by the bare name (no suffix scheme)', () => {
    const panel = read('src/components/app/panels/MarketResearchPanel.tsx');
    expect(panel).toContain('value={formatRowCurrency(displayTotalSpending(row))}');
    expect(panel).toContain('hint={totalSpendingHint(row)}');
    expect(panel).toContain('const officeName = row.contractingOffice || row.name;');
    expect(panel).toContain('savedTargetId={savedTargets[selectedRow.contractingOffice || selectedRow.name] || null}');
    expect(panel).not.toMatch(/all offices|trackingName|trackedTargetId/);
  });
});
