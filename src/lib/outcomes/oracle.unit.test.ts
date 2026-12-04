import { describe, it, expect, vi } from 'vitest';
import { classifyOracle, oracleAwardsSql, oracleDeps, runOracleAward, summarizeOracle, type OracleAward } from './oracle';
import type { SamNoticeRow } from './resolver';

const UEI = 'ZZTEST000001';
const NOW = new Date('2026-11-29T00:00:00Z');
const award = (o: Partial<OracleAward> = {}): OracleAward => ({
  award_id: 'CONT_AWD_X', piid: 'FA850125C0001', parent_piid: null, agency: 'Department of the Air Force', solicitation_identifier: 'FA850125R0001',
  extent_competed: 'FULL AND OPEN COMPETITION', set_aside: null, first_action: '2025-03-01', last_action: '2025-09-01', obligated: 1_000_000, ...o,
});
const notice = (o: Partial<SamNoticeRow> = {}): SamNoticeRow => ({
  notice_id: 'n1', solicitation_number: 'FA8501-25-R-0001', notice_type: 'Award Notice', title: 'Award', posted_date: '2025-02-01',
  awardee_uei: UEI, awardee_name: 'Example', award_date: '2025-03-01', award_amount: 1_000_000, ...o,
});
const base = (rows: SamNoticeRow[]) => ({ samNoticesFor: vi.fn(async () => rows), now: () => NOW });

describe('oracle SQL', () => {
  it('contracts only, each txn once, per award, UEI-scoped, optional FY partition filter', () => {
    const q = oracleAwardsSql('`t`', true);
    expect(q).toMatch(/STARTS_WITH\(award_id, 'CONT_'\)/);
    expect(q).toMatch(/QUALIFY ROW_NUMBER\(\) OVER \(PARTITION BY txn_id\) = 1/);
    expect(q).toMatch(/GROUP BY award_id/);
    expect(q).toMatch(/WHERE recipient_uei = @uei/);
    expect(q).toMatch(/fiscal_year IN UNNEST\(@fys\)/);
    expect(oracleAwardsSql('`t`', false)).not.toMatch(/fiscal_year/);
  });
});

describe('oracle deps', () => {
  it('identity = the award\'s solicitation id, owner = the firm, no family, no corroboration, no profile read', async () => {
    const d = oracleDeps(base([]), 'FA850125R0001', UEI);
    expect(await d.solicitationForNotice('x')).toBe('FA850125R0001');
    expect(await d.familyAliases('x')).toEqual([]);
    expect(await d.customerUei('anyone')).toBe(UEI);
    expect(d.warehouseAwardsFor).toBeUndefined();
  });
});

describe('runOracleAward (real resolver, fake SAM reads)', () => {
  it('the firm\'s own award notice → won (hit)', async () => {
    const r = await runOracleAward(award(), UEI, base([notice()]));
    expect(r).toMatchObject({ outcome: 'won', reason: 'hit', loud: false });
  });
  it('a CONFIRMED award to another UEI on the firm\'s own won number is a loud false result', async () => {
    const r = await runOracleAward(award(), UEI, base([notice({ awardee_uei: 'ZZOTHER00001' })]));
    expect(r.loud).toBe(true);
    expect(['false_lost', 'false_awarded_other']).toContain(r.reason);
    expect(r.detail).toContain('ZZOTHER00001');
  });
  it('no award notice → no_sam_award_notice; a recent DoD award → possible DoD lag', async () => {
    expect((await runOracleAward(award({ first_action: '2024-01-01' }), UEI, base([]))).reason).toBe('no_sam_award_notice');
    expect((await runOracleAward(award({ first_action: '2026-10-15' }), UEI, base([]))).reason).toBe('no_sam_award_notice_possible_dod_lag');
    expect((await runOracleAward(award({ first_action: '2026-10-15', agency: 'Department of Veterans Affairs' }), UEI, base([]))).reason).toBe('no_sam_award_notice');
  });
  it('only a near (suffix) match → near_match_only, never won', async () => {
    const r = await runOracleAward(award(), UEI, base([notice({ solicitation_number: 'FA850125R00012' })]));
    expect(r.reason).toBe('near_match_only');
    expect(r.outcome).not.toBe('won');
  });
  it('a free-text or lowercase identifier → not_a_solicitation_number (format), no SAM read', async () => {
    const b = base([notice()]);
    const r = await runOracleAward(award({ solicitation_identifier: 'fa850125r0001' }), UEI, b);
    expect(r.reason).toBe('not_a_solicitation_number');
    expect(b.samNoticesFor).not.toHaveBeenCalled();
  });
  it('a SAM read failure → source_unavailable, never a miss counted as "no notice"', async () => {
    const r = await runOracleAward(award(), UEI, { samNoticesFor: async () => { throw new Error('down'); }, now: () => NOW });
    expect(r.reason).toBe('source_unavailable');
  });
});

describe('summarizeOracle', () => {
  it('coverage ceiling, hit rate, misses by reason, loud count, negotiated work by extent competed', () => {
    const awards = [award(), award({ award_id: 'B' }), award({ award_id: 'C', solicitation_identifier: null, extent_competed: 'NOT COMPETED' }), award({ award_id: 'D', solicitation_identifier: null, extent_competed: null })];
    const rows = [
      classifyOracle(awards[0]!, { outcome: 'won', evidence_class: 'CONFIRMED', solicitation_key: 'K', awards: [], customer_uei_matched: UEI, cancellation: null, reason: null, checked_at: '', source_watermark: {} }, NOW),
      classifyOracle(awards[1]!, { outcome: 'no_award_yet', evidence_class: 'NONE', solicitation_key: 'K', awards: [], customer_uei_matched: null, cancellation: null, reason: null, checked_at: '', source_watermark: {} }, NOW),
    ];
    const s = summarizeOracle(awards, rows);
    expect(s).toMatchObject({ awards: 4, with_solicitation_id: 2, coverage_ceiling_pct: 50, won: 1, won_hit_rate_pct: 50, misses: { no_sam_award_notice: 1 }, loud: 0, without_solicitation_id: 2, negotiated_majority: false });
    expect(s.without_id_by_extent_competed).toEqual({ 'NOT COMPETED': 1, 'not reported': 1 });
  });
});
