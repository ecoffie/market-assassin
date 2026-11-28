/** Post-answer claim check (production recheck 2026-11-28). Synthetic records only. */
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { checkClaims, contractFactsFrom, groupOfRecord, idsIn, claimCorrectionLead, claimRewriteNote, claimGuardEnabledFor } from './claim-guard';
import { COMPETITION_ANSWER_RULES } from './competition-playbook';

const TODAY = '2026-11-28';
const ev = (rows: Array<Record<string, unknown>>) => [JSON.stringify({ contracts: rows })];
const NO_SA = ev([
  { piid: '36C24827C0008', set_aside_type: 'NO SET ASIDE USED.', period_of_performance_current_end: '2027-03-31' },
  { piid: '36C24827C0007', set_aside_type: 'NO SET ASIDE USED.', period_of_performance_current_end: '2027-04-30' },
]);

describe('record facts', () => {
  it('reads set-asides and the latest end per contract id, including competition.set_aside_reported', () => {
    const f = contractFactsFrom([JSON.stringify({ contracts: [{ contract_id: 'W912DY24C0001', competition: { set_aside_reported: 'SDVOSBC' }, period_of_performance_current_end: '2025-01-01', period_of_performance_current_end_record: '2026-06-30' }] })]);
    expect(f.get('W912DY24C0001')).toEqual({ setAsides: ['SDVOSBC'], end: '2026-06-30' });
    expect(groupOfRecord('NO SET ASIDE USED.')).toBe('none');
    expect(groupOfRecord('SDVOSBC')).toBe('SDVOSB');
    expect(groupOfRecord('SB-Total')).toBe('small business');
    expect(idsIn('see 36C24827C0008 and W912DY24C0001; not NAICS 236220')).toEqual(['36C24827C0008', 'W912DY24C0001']);
  });
});

describe('T1: set-aside and share claims must match the record', () => {
  it('G1: "set aside for SDVOSBs" about NO SET ASIDE USED contracts is flagged, per contract', () => {
    const issues = checkClaims('The jobs I\'m pointing you to were set aside for SDVOSBs: 36C24827C0008 and 36C24827C0007.', NO_SA, TODAY);
    expect(issues.map((i) => `${i.kind}:${i.id}`)).toEqual(['set_aside_mismatch:36C24827C0008', 'set_aside_mismatch:36C24827C0007']);
    expect(issues[0].correction).toBe('36C24827C0008 was not set aside for SDVOSB: its record shows "NO SET ASIDE USED.".');
  });
  it('a claim phrased about "the jobs" without an id is checked against the ids the answer cites', () => {
    const t = 'Start with 36C24827C0008 at the VA. The jobs I am pointing you to were set aside for SDVOSBs.';
    expect(checkClaims(t, NO_SA, TODAY).map((i) => i.id)).toEqual(['36C24827C0008']);
  });
  it('a matching set-aside passes; SDVOSB satisfies a VOSB claim', () => {
    const sd = ev([{ piid: '36C24826C0100', set_aside_type: 'SDVOSBC' }]);
    expect(checkClaims('36C24826C0100 was set aside for SDVOSBs.', sd, TODAY)).toEqual([]);
    expect(checkClaims('36C24826C0100 was set aside for veteran-owned firms.', sd, TODAY)).toEqual([]);
  });
  it('a negated sentence is not a claim; an unreported set-aside has nothing to contradict', () => {
    expect(checkClaims('36C24827C0008 was not set aside for SDVOSBs; it is full and open.', NO_SA, TODAY)).toEqual([]);
    expect(checkClaims('36C24825C0200 was set aside for SDVOSBs.', ev([{ piid: '36C24825C0200' }]), TODAY)).toEqual([]);
  });
  it('"counts toward your SDVOSB share" about a non-set-aside award is flagged', () => {
    const issues = checkClaims('My work on 36C24827C0008 counts toward your SDVOSB subcontracting share.', NO_SA, TODAY);
    expect(issues.map((i) => i.kind)).toEqual(['share_claim_mismatch']);
  });
  it('"SBA-certified" with no SBA certification in the records is flagged; with one, it passes', () => {
    expect(checkClaims('Acme is an SBA-certified WOSB.', NO_SA, TODAY).map((i) => i.kind)).toEqual(['sba_certified_unsupported']);
    const cert = [JSON.stringify({ certification_status: [{ program: 'WOSB', status: 'active', basis: 'sam_sba_certification_list' }] })];
    expect(checkClaims('Acme is an SBA-certified WOSB.', cert, TODAY)).toEqual([]);
  });
});

describe('T2: a coverage claim must match the rows', () => {
  it('"every one reported a count" next to "bid count is not established" is flagged; consistent text passes', () => {
    expect(checkClaims('Every one reported a bid count. | 36C24827C0008 | bid count is not established |', NO_SA, TODAY).map((i) => i.kind)).toEqual(['coverage_contradiction']);
    expect(checkClaims('Offers reported on 3 of 4 candidates; 36C24827C0008: offers not reported.', NO_SA, TODAY)).toEqual([]);
  });
  it('the rule is in the playbook too', () => {
    expect(COMPETITION_ANSWER_RULES).toMatch(/Never write "every one reported a count" \(or "all of them"\) when any row's offers are not reported or not checked/);
  });
});

describe('T4: an ended contract is never presented as current', () => {
  it('G6: "currently holds" a contract that ended before today is flagged; a future end passes', () => {
    const rows = ev([{ piid: 'FA860124C0042', period_of_performance_current_end: '2024-08-31' }, { piid: 'FA860125C0050', period_of_performance_current_end: '2027-01-31' }]);
    expect(checkClaims('Del Sur currently holds FA860124C0042.', rows, TODAY).map((i) => `${i.kind}:${i.id}`)).toEqual(['ended_contract_as_current:FA860124C0042']);
    expect(checkClaims('Del Sur currently holds FA860125C0050.', rows, TODAY)).toEqual([]);
  });
  it('the rule is in the playbook too', () => {
    expect(COMPETITION_ANSWER_RULES).toMatch(/never present a firm as the current holder or incumbent of a contract whose current end date .* is before today; say "<firm> held <contract>, which ended <date>"/);
  });
});

describe('rewrite note, correction lead and route wiring', () => {
  it('the rewrite note carries every correction; the lead lists what the records show', () => {
    const issues = checkClaims('36C24827C0008 was set aside for SDVOSBs.', NO_SA, TODAY);
    expect(claimRewriteNote(issues)).toContain('36C24827C0008 was not set aside for SDVOSB');
    expect(claimCorrectionLead(issues)).toMatch(/^Correction to the answer below, from the records:\n- 36C24827C0008 was not set aside for SDVOSB/);
  });
  it('beta gate: off by default; on only with ASK_MINDY_CLAIM_GUARD=true and the email (or *) on the allowlist', () => {
    expect(claimGuardEnabledFor('eric@x.com', {})).toBe(false);
    expect(claimGuardEnabledFor('eric@x.com', { ASK_MINDY_CLAIM_GUARD_ALLOWLIST: 'eric@x.com' })).toBe(false);
    expect(claimGuardEnabledFor('Eric@X.com', { ASK_MINDY_CLAIM_GUARD: 'true', ASK_MINDY_CLAIM_GUARD_ALLOWLIST: ' eric@x.com, erika@x.com' })).toBe(true);
    expect(claimGuardEnabledFor('other@x.com', { ASK_MINDY_CLAIM_GUARD: 'true', ASK_MINDY_CLAIM_GUARD_ALLOWLIST: 'eric@x.com' })).toBe(false);
    expect(claimGuardEnabledFor(null, { ASK_MINDY_CLAIM_GUARD: 'true', ASK_MINDY_CLAIM_GUARD_ALLOWLIST: '*' })).toBe(false);
  });
  it('each issue carries the answer sentence that fired (for the trace)', () => {
    expect(checkClaims('36C24827C0008 was set aside for SDVOSBs.', NO_SA, TODAY)[0].sentence).toBe('36C24827C0008 was set aside for SDVOSBs.');
  });
  it('research mode runs the check after the figure check: one rewrite, then a correction lead if a claim survives', () => {
    const src = readFileSync(join(process.cwd(), 'src/app/api/app/chat/route.ts'), 'utf8');
    expect(src).toMatch(/if \(claimGuardEnabledFor\(auth\.email\)\) \{\n\s*const claimEvidence/);
    expect(src).toMatch(/const first = checkClaims\(grounded\.text, claimEvidence, today\);/);
    expect(src).toMatch(/grounded\.text = still\.length \? `\$\{claimCorrectionLead\(still\)\}\\n\$\{text\}` : text;/);
  });
});
