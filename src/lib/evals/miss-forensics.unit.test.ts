/**
 * Miss forensics across runs (docs/agents/known-traps.md, T9 summary-claims-unchecked). The motivating case: the
 * Tampa VA janitorial contract was reported as "never found" by Haiku when one run had retrieved it and dropped it.
 */
import { describe, expect, it } from 'vitest';
import { acrossQuestions, assertNeverFound, entityIds, missForensics, recordIds, type ForensicRun } from './miss-forensics';
import { appliedFilters, scopedMapUrl, scopedParams } from '../vehicles/task-order-search';
import { resolveParentScope } from '../vehicles/parent-scope';
import { parentScopeMeta } from '../recompete/recompete-map-paths';
import { unknownParentAward } from '../usaspending/award-detail-context';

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
  it('acrossQuestions: a contract used under AP1 and absent under AP2 is one used record (Codex on #3547)', () => {
    const ap1 = { id: 'AP1', referenceAnswer: 'Bid W9126G27RA009.', runs: [{ run: 'r1', answer: 'Bid W9126G27RA009.', calls: [] }] };
    const ap2 = { id: 'AP2', referenceAnswer: 'Bid W9126G27RA009 and 80SSC027K0001.', runs: [{ run: 'r1', answer: '', calls: [{ tool: 'get_expiring_contracts', evidence: '{"piid":"80SSC027K0001"}' }] }] };
    for (const parts of [[ap1, ap2], [ap2, ap1]]) {
      const all = acrossQuestions(parts);
      expect(all.counts).toEqual({ used: 1, retrieved_not_used: 1, never_retrieved: 0, unknown_truncated: 0 });
      expect(all.records.find((r) => r.id === 'W9126G27RA009')!.usedIn).toEqual(['AP1:r1']);
      expect(all.topTools).toEqual([{ tool: 'get_expiring_contracts', records: 1, share: 1 }]);
    }
  });
  it('acrossQuestions: a record only another question\'s run retrieved or used is not never retrieved (Codex on #3547)', () => {
    // AP1's reference cites the Tampa contract and AP1's run missed it; AP2's reference does not cite it, but AP2's run used it.
    const ap1 = { id: 'AP1', referenceAnswer: 'Bid 36C24823P0010.', runs: [{ run: 'r1', answer: 'Nothing found.', calls: [] }] };
    const used = { id: 'AP2', referenceAnswer: 'Bid 80SSC027K0001.', runs: [{ run: 'r1', answer: 'Bid 36C24823P0010.', calls: [] }] };
    const seen = { id: 'AP2', referenceAnswer: 'Bid 80SSC027K0001.', runs: [{ run: 'r1', answer: '', calls: [{ tool: 'search_past_contracts', evidence: '{"piid":"36C24823P0010"}' }] }] };
    expect(acrossQuestions([ap1, used]).records.find((r) => r.id === '36C24823P0010')!.fate).toBe('used');
    const r = acrossQuestions([ap1, seen]).records.find((x) => x.id === '36C24823P0010')!;
    expect(r.fate).toBe('retrieved_not_used');
    expect(r.retrievedIn).toEqual(['AP2:r1']);
  });
  it('acrossQuestions: a cut run in AP2 does not make a clean AP1 miss unknown (break-it pass on #3547)', () => {
    const ap1 = { id: 'AP1', referenceAnswer: 'Bid 36C24823P0010.', runs: [{ run: 'r1', answer: 'Nothing.', calls: [{ tool: 'search_past_contracts', evidence: '{"piid":"W9126G27RA009"}' }] }] };
    const ap2 = { id: 'AP2', referenceAnswer: 'Bid 80SSC027K0001.', runs: [{ run: 'r1', answer: '', calls: [], incomplete: true }] };
    const all = acrossQuestions([ap1, ap2]);
    expect(all.records.find((r) => r.id === '36C24823P0010')!.fate).toBe('never_retrieved');
    expect(all.records.find((r) => r.id === '80SSC027K0001')!.fate).toBe('unknown_truncated');
    expect(all.counts).toEqual({ used: 0, retrieved_not_used: 0, never_retrieved: 1, unknown_truncated: 1 });
  });
  it('a lookup that echoes the PIID but found nothing is not a retrieval (Codex on #3547)', () => {
    const notFound = JSON.stringify({ queried: { piid: '36C24823P0010' }, award: null, result_state: 'none_found', status: 'unknown',
      _ai_hint: { summary: 'No USASpending award matched 36C24823P0010. Do not invent award figures.', how_to_use: '', key_caveats: ['36C24823P0010 not found'] },
      _meta: { grounded: false, degraded: false, resolved_id: '36C24823P0010' } });
    const f = missForensics('Bid 36C24823P0010.', [{ run: 'r1', answer: '', calls: [{ tool: 'get_award_detail', evidence: notFound }] }]);
    expect(f.records[0].fate).toBe('never_retrieved');
    expect(() => assertNeverFound(f, '36C24823P0010')).not.toThrow();
    // The same PIID in the returned award still counts.
    const found = JSON.stringify({ queried: { piid: '36C24823P0010' }, award: { piid: '36C24823P0010', parent: { id: 'X' } } });
    const g = missForensics('Bid 36C24823P0010.', [{ run: 'r1', answer: '', calls: [{ tool: 'get_award_detail', evidence: found }] }]);
    expect(g.records[0].fate).toBe('retrieved_not_used');
    expect(g.records[0].retrievedBy).toEqual(['get_award_detail']);
  });
  it('a task order\'s generated key does not count its parent vehicle as retrieved (Codex on #3547)', () => {
    const ev = JSON.stringify({ piid: 'N0018921F3006', generatedId: 'CONT_AWD_N0018921F3006_9700_N0017819D7162_9700' });
    const f = missForensics('Teams on N0017819D7162 won N0018921F3006.', [{ run: 'r1', answer: '', calls: [{ tool: 'search_past_contracts', evidence: ev }] }]);
    expect(f.records.find((r) => r.id === 'N0017819D7162')!.fate).toBe('never_retrieved');
    expect(f.records.find((r) => r.id === 'N0018921F3006')!.fate).toBe('retrieved_not_used');
    // The order's own PIID is still read from the key alone.
    const g = missForensics('Bid N0018921F3006.', [{ run: 'r1', answer: '', calls: [{ tool: 'search_past_contracts', evidence: '{"generatedId":"CONT_AWD_N0018921F3006_9700_N0017819D7162_9700"}' }] }]);
    expect(g.records[0].fate).toBe('retrieved_not_used');
  });
  it('an order\'s parent pointer, or a parent that could not be fetched, is not a retrieval (Codex on #3547)', () => {
    const order = { piid: 'FA850126F0047', parentIdvPiid: 'FA850124D0005', parentIdvId: 'CONT_IDV_FA850124D0005_9700' };
    const unfetched = JSON.stringify({ award: order, parent_award: { status: 'unknown', id: 'CONT_IDV_FA850124D0005_9700', piid: 'FA850124D0005', recipient: null, note: 'not_found' } });
    const f = missForensics('Use FA850124D0005 and FA850126F0047.', [{ run: 'r1', answer: '', calls: [{ tool: 'get_award_detail', evidence: unfetched }] }]);
    expect(f.records.find((r) => r.id === 'FA850124D0005')!.fate).toBe('never_retrieved');
    expect(f.records.find((r) => r.id === 'FA850126F0047')!.fate).toBe('retrieved_not_used');
    // A parent that WAS fetched is a returned record.
    const fetched = JSON.stringify({ award: order, parent_award: { status: 'found', id: 'CONT_IDV_FA850124D0005_9700', piid: 'FA850124D0005', recipient: 'ACME' } });
    const g = missForensics('Use FA850124D0005.', [{ run: 'r1', answer: '', calls: [{ tool: 'get_award_detail', evidence: fetched }] }]);
    expect(g.records[0].fate).toBe('retrieved_not_used');
  });
  it('acrossQuestions: a question with no candidate run leaves its records unknown (Neon on #3547)', () => {
    const ap1 = { id: 'AP1', referenceAnswer: 'Bid 36C24823P0010.', runs: [] as ForensicRun[] };
    const ap2 = { id: 'AP2', referenceAnswer: 'Bid 80SSC027K0001.', runs: [{ run: 'r1', answer: '', calls: [] }] };
    const all = acrossQuestions([ap1, ap2]);
    expect(all.records.find((r) => r.id === '36C24823P0010')!.fate).toBe('unknown_truncated');
    expect(all.records.find((r) => r.id === '80SSC027K0001')!.fate).toBe('never_retrieved');
  });
  it('an expiring order\'s parent_vehicle_piid is a pointer, not a retrieved vehicle (break-it pass on #3547)', () => {
    const row = JSON.stringify({ expiring_orders_in_window: [{ piid: 'FA850124F0005', parent_vehicle_piid: 'FA850124D0005', parent_vehicle_id: 'CONT_IDV_FA850124D0005_9700' }] });
    const f = missForensics('Use FA850124D0005.', [{ run: 'r1', answer: '', calls: [{ tool: 'get_expiring_contracts', evidence: row }] }]);
    expect(f.records[0].fate).toBe('never_retrieved');
  });
  it('a lowercase SAM notice id is a record, matched whatever its case (Codex on #3547)', () => {
    expect(recordIds('Bid d9996c25cfa144eda9a9ad2eeec90cb8')).toEqual(['D9996C25CFA144EDA9A9AD2EEEC90CB8']);
    const f = missForensics('Bid D9996C25CFA144EDA9A9AD2EEEC90CB8.', [{ run: 'r1', answer: 'Bid d9996c25cfa144eda9a9ad2eeec90cb8.', calls: [] }]);
    expect(f.records[0].fate).toBe('used');
    // 31 or 33 hex characters, or a hex word inside a longer token, are not notice ids.
    expect(recordIds('hash d9996c25cfa144eda9a9ad2eeec90cb and x_d9996c25cfa144eda9a9ad2eeec90cb8')).toEqual([]);
  });
  it('a USAspending award key of any length is its own PIID (merge with #3544 step 13 / #3555 -NONE- keys)', () => {
    // The 4-part key is 46 characters, past the 40-character record-id limit: before the fix it vanished, and the
    // 2-part IDV key counted as a second record.
    expect(recordIds('80XYZ022DA002 and CONT_IDV_80XYZ022DA002_8000; CONT_AWD_80XYZ026FA073_8000_80XYZ022DA002_8000'))
      .toEqual(['80XYZ022DA002', '80XYZ026FA073']);
    expect(recordIds('CONT_AWD_W9124J25P0123_9700_-NONE-_-NONE- and W9124J25P0123')).toEqual(['W9124J25P0123']);
    expect(recordIds('xCONT_AWD_W9124J25P0123_9700')).toEqual([]);
  });
  it('an empty vehicle search does not retrieve its parent through the filter receipt (adversarial pre-review on #3547)', () => {
    // search_idv_contracts' shape (src/mcp/tools/idv-contracts.ts): zero orders, the parent only in scope / applied_filters.
    const empty = JSON.stringify({ search_type: 'task_orders', contracts: [], status: 'empty', scope: { parent_ids: ['W9115123D0003_9700'] }, applied_filters: [{ filter: 'parent_id', value: 'W9115123D0003_9700', basis: 'parent' }] });
    const f = missForensics('Bid on orders under W9115123D0003.', [{ run: 'r1', answer: '', calls: [{ tool: 'search_idv_contracts', evidence: empty }] }]);
    expect(f.records[0]).toMatchObject({ id: 'W9115123D0003', fate: 'never_retrieved' });
    // The same vehicle returned as a row is a retrieval.
    const hit = JSON.stringify({ contracts: [{ piid: 'W9115123D0003' }], applied_filters: [{ filter: 'parent_id', value: 'W9115123D0003_9700' }] });
    expect(missForensics('Bid on W9115123D0003.', [{ run: 'r1', answer: '', calls: [{ tool: 'search_idv_contracts', evidence: hit }] }]).records[0].fate).toBe('retrieved_not_used');
  });
  it('real empty and pointer outputs are echoes, not retrievals (Neon on #3547)', () => {
    const fate = (excerpt: string, truncated = false, cite = 'W9115123D0003') =>
      missForensics(`Bid ${cite}.`, [{ run: 'r1', answer: '', calls: [{ tool: 'search_idv_contracts', evidence: excerpt, truncated }] }]).records[0].fate;
    // Empty scoped search: the parent is only in the map link and the filter receipt the real helpers build.
    const params = scopedParams({ parent: 'CONT_IDV_W9115123D0003_9700' });
    const scope = parentScopeMeta(resolveParentScope({ parent: 'CONT_IDV_W9115123D0003_9700' }), '');
    expect(JSON.stringify(scope)).toContain('"label":"CONT_IDV_W9115123D0003_9700"');
    const empty = { search_type: 'task_orders', contracts: [], status: 'no_parent_orders', scope, applied_filters: appliedFilters(params), map: { url: scopedMapUrl(params), mapped_total: 0 } };
    expect(fate(JSON.stringify(empty))).toBe('never_retrieved');
    // A vehicle scope lists its solicitations: scope is the request, not returned records (Neon on #3547).
    expect(fate(JSON.stringify({ contracts: [], status: 'zero_matching_orders', scope: { ...scope, solicitations: ['W9115123R0007'] } }), false, 'W9115123R0007')).toBe('never_retrieved');
    // A bare PIID the population cannot resolve: the reason names it.
    expect(fate(JSON.stringify({ contracts: [], status: 'empty', reason: 'No orders in the population record PIID W9115123D0003 as their parent, so its agency cannot be established. Pass the full id CONT_IDV_W9115123D0003_<AGENCY>.' }))).toBe('never_retrieved');
    // An order row points at its parent; the order is the record, the parent is not.
    const order = JSON.stringify({ contracts: [{ piid: 'W9115124F0042', parent: { parent_id: 'CONT_IDV_W9115123D0003_9700', source: 'contract_id', vehicle: null } }] });
    expect(fate(order)).toBe('never_retrieved');
    expect(fate(order, false, 'W9115124F0042')).toBe('retrieved_not_used');
    // get_award_detail that matched but filtered everything out names the PIID in disambiguation.
    expect(fate(JSON.stringify({ award: null, candidates_total: 0, disambiguation: 'Contract number W9115123D0003 matched 2 awards on USAspending, but none fit the filters given (agency: VA).' }))).toBe('never_retrieved');
    // A cut excerpt that ends inside an echo: unknown, not retrieved.
    const cut = '{"queried":{"piid":"W9115123D0003"},"award":null,"status":"unknown","_ai_hint":{"summary":"No USASpending award matched W9115123D0003. Do not';
    expect(fate(cut, true)).toBe('unknown_truncated');
    // An id cut mid-token at the end of a cut excerpt is not that id; earlier whole ids still count (Codex on #3547).
    expect(fate('{"contracts":[{"piid":"W9115124F0042"},{"piid":"W9115123D0003', true)).toBe('unknown_truncated');
    expect(fate('{"contracts":[{"piid":"W9115123D0003"},{"piid":"W91151', true)).toBe('retrieved_not_used');
    expect(fate('{"contracts":[{"piid":"W9115123D0003', false)).toBe('retrieved_not_used');
    // A closed echo value (null) before the records does not open a tail, even in a cut excerpt (adversarial pre-review).
    expect(fate('{"company":{"uei":"ZCCVJNG4D9R3","note":null},"horizons":{"coming_back":{"items":[{"piid":"W9115123D0003"}', true)).toBe('retrieved_not_used');
    // A whole excerpt is not cut at the first echo key: a record after it still counts.
    expect(fate('{"queried":{"piid":"X1"},"contracts":[{"piid":"W9115123D0003"}]}')).toBe('retrieved_not_used');
  });
  describe('real scopedIdvContracts payloads never count the parent vehicle as retrieved (Reviewer B on #3547)', () => {
    // Shapes from src/mcp/tools/idv-contracts.ts scopedIdvContracts() + parentScopeMeta() (recompete-map-paths.ts).
    const PARENT = 'W9115123D0003';
    const PARENT_ID = `CONT_IDV_${PARENT}_9700`;
    const coverage = { verified_at: '2025-01-15', source: 'USASpending IDV awards', candidate_population: 'IDVs with a solicitation identifier', candidates_checked: 120, unresolved_candidates: 3 };
    const mapNote = 'The Map link opens the Awarded layer with the same scope.';
    const mapOf = (url: string | null) => ({ url, mapped_total: 0, unmapped_total: 0, note: mapNote });
    const call = (evidence: unknown) => [{ run: 'r1', answer: '', calls: [{ tool: 'search_idv_contracts', evidence: JSON.stringify(evidence) }] }];
    const fate = (id: string, evidence: unknown) => missForensics(`Bid on orders under ${id}.`, call(evidence)).records[0];

    it('an empty parent-scoped call (no_parent_orders) keeps scope.label, scope.solicitations and map.url out of the retrieved set', () => {
      const empty = {
        queried: { vehicle: 'OASIS+' }, search_type: 'task_orders', contracts: [], has_next_page: false, status: 'no_parent_orders',
        reason: `The requested parent/vehicle has no orders in this population. ${PARENT} is a coverage statement.`,
        scope: { status: 'resolved', kind: 'vehicle', label: `OASIS+ (${PARENT})`, requested: 'OASIS+', parents_in_scope: 1,
          solicitations: { [PARENT]: 'Unrestricted pool' }, membership: { method: 'parent IDV solicitation_identifier', ...coverage }, work_terms: [] },
        population: 'active orders', applied_filters: [], coverage: { parent_orders_in_population: 0, unattributed_orders: 0, note: 'n' },
        map: mapOf(`https://getmindy.ai/opportunity-map?mode=recompete&horizon=recompete&parent=${PARENT_ID}`),
        _meta: { grounded: false, degraded: false, count: 0, total: 0 },
      };
      for (const status of ['no_parent_orders', 'zero_matching_orders']) {
        const f = missForensics(`Bid on orders under ${PARENT}.`, call({ ...empty, status }));
        expect(f.records[0]).toMatchObject({ id: PARENT, fate: 'never_retrieved' });
        expect(() => assertNeverFound(f, PARENT)).not.toThrow();
      }
      // Each leak path alone.
      expect(fate(PARENT, { contracts: [], scope: empty.scope }).fate).toBe('never_retrieved');
      expect(fate(PARENT, { contracts: [], map: mapOf(`https://getmindy.ai/opportunity-map?parent=${PARENT_ID}`) }).fate).toBe('never_retrieved');
      expect(fate(PARENT, { contracts: [], status: 'no_parent_orders', reason: `no orders under ${PARENT}` }).fate).toBe('never_retrieved');
    });

    it('an unresolved bare-PIID call keeps reason out of the retrieved set', () => {
      const unresolved = {
        queried: { parent_id: PARENT }, search_type: 'task_orders', contracts: [], has_next_page: false, status: 'unresolved',
        reason: `${PARENT} appears under 2 agencies (9700, 2100): pass the exact CONT_IDV_${PARENT}_<AGENCY>.`,
        scope: { status: 'unresolved', kind: 'parent', requested: PARENT, reason_code: 'ambiguous_piid', reason: `${PARENT} is ambiguous`, candidates: [`CONT_IDV_${PARENT}_9700`, `CONT_IDV_${PARENT}_2100`], work_terms: [] },
        population: 'active orders', applied_filters: [], map: mapOf(null), _meta: { grounded: false, degraded: false, count: 0, total: null },
      };
      const f = missForensics(`Orders under ${PARENT}.`, call(unresolved));
      expect(f.records[0]).toMatchObject({ id: PARENT, fate: 'never_retrieved' });
      expect(() => assertNeverFound(f, PARENT)).not.toThrow();
    });

    it('a non-empty scoped call returns its ORDERS; the parent.parent_id on each order is a pointer, not the vehicle', () => {
      const order = { piid: 'W9115124F0045', generatedId: `CONT_AWD_W9115124F0045_9700_${PARENT}_9700`, parent: { parent_id: PARENT_ID, source: 'contract_id', vehicle: null } };
      const ok = { search_type: 'task_orders', contracts: [order], status: 'ok', reason: null, scope: { status: 'resolved', kind: 'parent', parent_ids: [PARENT_ID] }, map: mapOf(`https://getmindy.ai/m?parent=${PARENT_ID}`) };
      const f = missForensics(`Orders W9115124F0045 under ${PARENT}.`, call(ok));
      expect(f.records.find((r) => r.id === 'W9115124F0045')!.fate).toBe('retrieved_not_used');
      expect(f.records.find((r) => r.id === PARENT)!.fate).toBe('never_retrieved');
      // The bare-PIID form of the pointer too.
      expect(fate(PARENT, { contracts: [{ piid: 'W9115124F0045', parent: { parent_id: PARENT } }] }).fate).toBe('never_retrieved');
    });

    it('still counts real retrieved contract rows, including a vehicle row listed under contracts', () => {
      const rows = { search_type: 'idv', contracts: [{ piid: PARENT, generatedId: PARENT_ID }], status: 'ok', scope: { parent_ids: ['OTHER'] }, map: mapOf(null) };
      expect(fate(PARENT, rows).fate).toBe('retrieved_not_used');
      expect(fate('W9115124F0045', { contracts: [{ piid: 'W9115124F0045' }], reason: null, scope: null }).fate).toBe('retrieved_not_used');
    });
  });
  it('runs that crashed or answered nothing make missing records unknown, not never retrieved (break-it pass on #3547)', () => {
    const dead: ForensicRun[] = [1, 2, 3].map((n) => ({ run: `r${n}`, answer: '', calls: [], incomplete: true }));
    const f = missForensics('Bid 80SSC027K0001.', dead);
    expect(f.records[0].fate).toBe('unknown_truncated');
    expect(() => assertNeverFound(f, '80SSC027K0001')).toThrow(/unknown/);
  });
  it('get_award_detail parent pointers are not retrievals: candidates[].parentPiid and a cut unfetched parent_award (Neon on #3547 at d9e01fa)', () => {
    const run = (evidence: string, truncated = false): ForensicRun[] => [{ run: 'r1', answer: '', calls: [{ tool: 'get_award_detail', evidence, truncated }] }];
    // AwardCandidate (src/lib/usaspending/award-detail.ts) on an ambiguous PIID.
    const ambiguous = JSON.stringify({ queried: { piid: '75N91026F00001' }, award: null, candidates: [{ generatedId: 'CONT_AWD_75N91026F00001_7529_75N91019D00024_7529', piid: '75N91026F00001', parentPiid: '75N91019D00024' }], disambiguation: 'Contract number 75N91026F00001 names 2 different awards.' });
    expect(missForensics('Use 75N91019D00024.', run(ambiguous)).records[0]).toMatchObject({ id: '75N91019D00024', fate: 'never_retrieved' });
    // unknownParentAward() (award-detail-context.ts) cut after its piid.
    const parent = unknownParentAward({ id: 'CONT_IDV_FA850124D0005_9700', piid: 'FA850124D0005' }, 'not fetched');
    const whole = JSON.stringify({ award: { piid: 'FA850126F0047', parentIdvPiid: 'FA850124D0005', parentIdvId: 'CONT_IDV_FA850124D0005_9700' }, parent_award: parent });
    const cut = whole.slice(0, whole.indexOf('FA850124D0005"', whole.indexOf('parent_award')) + 'FA850124D0005",'.length);
    expect(cut.endsWith('"piid":"FA850124D0005",')).toBe(true);
    expect(missForensics('Use FA850124D0005.', run(cut, true)).records[0].fate).toBe('unknown_truncated');
    expect(missForensics('Use FA850124D0005.', run(whole)).records[0].fate).toBe('never_retrieved');
    // A FOUND parent cut mid-record is still a retrieval.
    const found = JSON.stringify({ award: { piid: 'FA850126F0047' }, parent_award: { status: 'found', id: 'CONT_IDV_FA850124D0005_9700', piid: 'FA850124D0005', x: 1 } });
    expect(missForensics('Use FA850124D0005.', run(found.slice(0, -8), true)).records[0].fate).toBe('retrieved_not_used');
  });
  it('referenceIds restricts the judged records (missForensics and acrossQuestions) without touching the default', () => {
    const runs: ForensicRun[] = [{ run: 'r1', answer: 'Plan.', calls: [{ tool: 't', evidence: '{"piid":"W1AB1226F0999"}' }] }];
    const answer = 'Use W1AB1226F0101 and W1AB1226F0777.';
    expect(missForensics(answer, runs).records.map((r) => r.id)).toEqual(['W1AB1226F0101', 'W1AB1226F0777']);
    expect(missForensics(answer, runs, { referenceIds: ['W1AB1226F0101'] }).records.map((r) => r.id)).toEqual(['W1AB1226F0101']);
    expect(acrossQuestions([{ id: 'AP1', referenceAnswer: answer, runs }]).records).toHaveLength(2);
    const only = acrossQuestions([{ id: 'AP1', referenceAnswer: answer, referenceIds: ['W1AB1226F0101'], runs }, { id: 'AP2', referenceAnswer: 'Use W1AB1226F0999.', runs: [] }]);
    expect(only.records.map((r) => [r.id, r.fate])).toEqual([['W1AB1226F0101', 'never_retrieved'], ['W1AB1226F0999', 'retrieved_not_used']]);
    // A question with no run and vetted ids leaves exactly those unknown.
    const unrun = acrossQuestions([{ id: 'AP1', referenceAnswer: answer, referenceIds: ['W1AB1226F0101'], runs: [] }, { id: 'AP2', referenceAnswer: 'x', runs }]);
    expect(unrun.records.map((r) => [r.id, r.fate])).toEqual([['W1AB1226F0101', 'unknown_truncated']]);
  });
  it('P2 #3: vetted referenceIds with an empty referenceAnswer keep unknown_truncated when a run is incomplete (T6)', () => {
    const incomplete: ForensicRun[] = [{ run: 'r1', answer: '', calls: [], incomplete: true }];
    const part = { id: 'AP1', referenceAnswer: '', referenceIds: ['W1AB1226F0101'], runs: incomplete };
    expect(acrossQuestions([part]).records.map((r) => [r.id, r.fate])).toEqual([['W1AB1226F0101', 'unknown_truncated']]);
    // A cut result in a different part never makes this one unknown; whole evidence keeps a real miss.
    const whole: ForensicRun[] = [{ run: 'r1', answer: 'Plan.', calls: [{ tool: 't', evidence: '{"piid":"W1AB1226F0999"}' }] }];
    expect(acrossQuestions([{ ...part, runs: whole }]).records.map((r) => r.fate)).toEqual(['never_retrieved']);
    // No vetted list and no answer: nothing to judge locally (unchanged default).
    expect(acrossQuestions([{ id: 'AP1', referenceAnswer: '', runs: incomplete }]).records).toEqual([]);
    // An explicitly empty vetted list judges nothing for that part.
    expect(acrossQuestions([{ id: 'AP1', referenceAnswer: 'Use W1AB1226F0101.', referenceIds: [], runs: incomplete }]).records).toEqual([]);
  });
  it('P3: duplicate referenceIds are one record, not two', () => {
    const runs: ForensicRun[] = [{ run: 'r1', answer: 'Plan.', calls: [{ tool: 't', evidence: '{"piid":"W1AB1226F0999"}' }] }];
    const f = missForensics('x', runs, { referenceIds: ['W1AB1226F0101', 'W1AB1226F0101', 'W1AB1226F0777'] });
    expect(f.records.map((r) => r.id)).toEqual(['W1AB1226F0101', 'W1AB1226F0777']);
    expect(f.counts.never_retrieved).toBe(2);
  });
});
