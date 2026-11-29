/**
 * Outcome Loop step 1: the PRD §10 acceptance tests (tasks/PRD-pursuit-outcome-loop.md), on the pure classifier and
 * the per-pursuit resolver with injected reads.
 */
import { describe, it, expect, vi } from 'vitest';
import { solicitationKey, isSolicitationNumber } from './solicitation-key';
import { resolvePursuitOutcome, needsRecheck, RECHECK_MS, type PursuitRow, type ResolverDeps, type SamNoticeRow } from './resolver';
import * as resolverModule from './resolver';
import * as storeModule from './store';

const ME = 'ABCDEFGH1234';
const OTHER = 'ZZZZZZZZ9999';
const NOW = new Date('2026-11-29T12:00:00Z');

function pursuit(over: Partial<PursuitRow> = {}): PursuitRow {
  return { id: '3f2504e0-4f89-41d3-9a0c-0305e82c3301', user_email: 'pro@example.com', workspace_id: null, notice_id: 'n-pursued', family_id: null, stage: 'tracking', ...over };
}
function award(over: Partial<SamNoticeRow> = {}): SamNoticeRow {
  return { notice_id: 'n-award-1', solicitation_number: 'W912DY-25-R-0042', notice_type: 'Award Notice', title: 'Award', posted_date: '2026-10-01', awardee_uei: OTHER, awardee_name: 'Other Firm LLC', award_date: '2026-09-30', award_amount: 1_250_000, ui_link: null, synced_at: '2026-11-28T00:00:00Z', ...over };
}
function deps(over: Partial<ResolverDeps> & { notices?: SamNoticeRow[]; sol?: string | null; uei?: string | null } = {}): ResolverDeps & { samNoticesFor: ReturnType<typeof vi.fn> } {
  const samNoticesFor = vi.fn(over.samNoticesFor ?? (async () => over.notices ?? []));
  return {
    solicitationForNotice: over.solicitationForNotice ?? (async () => (over.sol === undefined ? 'W912DY-25-R-0042' : over.sol)),
    familyAliases: over.familyAliases ?? (async () => []),
    samNoticesFor,
    customerUei: over.customerUei ?? (async () => (over.uei === undefined ? ME : over.uei)),
    warehouseAwardsFor: over.warehouseAwardsFor,
    now: () => NOW,
  } as ResolverDeps & { samNoticesFor: ReturnType<typeof vi.fn> };
}

describe('§10 normalization', () => {
  it('strips -P2 / -PR16144890-style suffixes before the match; dashes and spaces never matter', () => {
    expect(solicitationKey('W912DY-25-R-0042-P2')).toBe('W912DY25R0042');
    expect(solicitationKey('W912DY-25-R-0042-PR16144890')).toBe('W912DY25R0042');
    expect(solicitationKey(' W912DY-25-R-0042 ')).toBe('W912DY25R0042');
    expect(solicitationKey('36C25025Q0123')).toBe('36C25025Q0123');
  });
  it('non-numbers (DetentionFacility…, FY27_…, RFICode…) never match', () => {
    for (const v of ['DetentionFacilityServices2026', 'FY27_Maxwell_Repair', 'FY27_MAXWELL_REPAIR01', 'RFICode300-01', 'Office Furniture 2026', '', null]) {
      expect(solicitationKey(v as string | null)).toBeNull();
      expect(isSolicitationNumber(v as string | null)).toBe(false);
    }
  });
  it('a pursuit whose number is not a solicitation number stays not_established', async () => {
    const r = await resolvePursuitOutcome(pursuit(), deps({ sol: 'FY27_Maxwell_Repair' }));
    expect(r).toMatchObject({ outcome: 'not_established', reason: 'not_a_solicitation_number', evidence_class: 'NONE' });
  });
});

describe('§10 outcomes (SAM Award Notice primary)', () => {
  it('an award to the customer UEI gives won, CONFIRMED, with the award id and link', async () => {
    const r = await resolvePursuitOutcome(pursuit(), deps({ notices: [award({ awardee_uei: ME, awardee_name: 'Me Inc' })] }));
    expect(r).toMatchObject({ outcome: 'won', evidence_class: 'CONFIRMED', customer_uei_matched: ME, solicitation_key: 'W912DY25R0042' });
    expect(r.awards[0]).toMatchObject({ source: 'sam_award_notice', award_id: 'n-award-1', url: 'https://sam.gov/opp/n-award-1/view', amount: 1_250_000 });
  });
  it('an award to another UEI: lost only when Submitted; otherwise awarded_other, never lost', async () => {
    const lost = await resolvePursuitOutcome(pursuit({ stage: 'submitted' }), deps({ notices: [award()] }));
    expect(lost.outcome).toBe('lost');
    for (const stage of ['tracking', 'pursuing', 'bidding', 'archived', null]) {
      const r = await resolvePursuitOutcome(pursuit({ stage }), deps({ notices: [award()] }));
      expect(r.outcome).toBe('awarded_other');
    }
  });
  it('a SAM Award Notice with no awardee_uei never yields won: it names the awardee and stays awarded_other', async () => {
    const r = await resolvePursuitOutcome(pursuit({ stage: 'submitted' }), deps({ notices: [award({ awardee_uei: null, awardee_name: 'Me Inc' })] }));
    expect(r).toMatchObject({ outcome: 'awarded_other', reason: 'awardee_uei_not_reported' });
    expect(r.awards[0]!.recipient_name).toBe('Me Inc');
  });
  it('no customer UEI: an award is awarded_other (never won/lost)', async () => {
    const r = await resolvePursuitOutcome(pursuit({ stage: 'submitted' }), deps({ uei: null, notices: [award({ awardee_uei: ME })] }));
    expect(r).toMatchObject({ outcome: 'awarded_other', reason: 'no_customer_uei' });
  });
  it('no award in any source gives no_award_yet with checked_at (never a loss)', async () => {
    const r = await resolvePursuitOutcome(pursuit({ stage: 'submitted' }), deps({ notices: [] }));
    expect(r).toMatchObject({ outcome: 'no_award_yet', evidence_class: 'NONE', checked_at: NOW.toISOString() });
  });
  it('a source failure gives not_established / source_unavailable, never no_award_yet', async () => {
    const r = await resolvePursuitOutcome(pursuit(), deps({ samNoticesFor: async () => { throw new Error('timeout'); } }));
    expect(r).toMatchObject({ outcome: 'not_established', reason: 'source_unavailable' });
    const id = await resolvePursuitOutcome(pursuit(), deps({ solicitationForNotice: async () => { throw new Error('db'); } }));
    expect(id).toMatchObject({ outcome: 'not_established', reason: 'source_unavailable', solicitation_key: null });
  });
  it('a near match only gives CANDIDATE, and no won/lost', async () => {
    const r = await resolvePursuitOutcome(pursuit({ stage: 'submitted' }), deps({ notices: [award({ solicitation_number: 'W912DY-25-R-0042-0001', awardee_uei: ME })] }));
    expect(r).toMatchObject({ outcome: 'no_award_yet', evidence_class: 'CANDIDATE', reason: 'possible_award_needs_confirmation' });
    expect(r.awards[0]!.evidence_class).toBe('CANDIDATE');
  });
  it('a cancellation notice and no award gives cancelled; an archived pursuit alone stays no_award_yet (not cancelled)', async () => {
    const c = await resolvePursuitOutcome(pursuit(), deps({ notices: [award({ notice_id: 'n-cancel', notice_type: 'Cancellation Notice', awardee_uei: null, awardee_name: null })] }));
    expect(c).toMatchObject({ outcome: 'cancelled', cancellation: { notice_id: 'n-cancel', basis: 'notice_type' } });
    const t = await resolvePursuitOutcome(pursuit(), deps({ notices: [award({ notice_id: 'n-t', notice_type: 'Special Notice', title: 'CANCELLED - Janitorial services', awardee_uei: null, awardee_name: null })] }));
    expect(t.cancellation?.basis).toBe('title');
    // A DESCRIPTION mentioning an earlier cancellation never cancels a live recompete (Agent 3).
    const d = await resolvePursuitOutcome(pursuit(), deps({ notices: [award({ notice_id: 'n-d', notice_type: 'Solicitation', title: 'Janitorial services', description: 'The previous solicitation was cancelled; this is the new one.', awardee_uei: null, awardee_name: null })] }));
    expect(d.outcome).toBe('no_award_yet');
    // A cancellation plus a later award: the award wins.
    const both = await resolvePursuitOutcome(pursuit(), deps({ notices: [award({ notice_id: 'n-c', notice_type: 'Cancellation Notice', awardee_uei: null, awardee_name: null }), award({ notice_id: 'n-a', awardee_uei: ME })] }));
    expect(both.outcome).toBe('won');
    const a = await resolvePursuitOutcome(pursuit({ stage: 'archived' }), deps({ notices: [] }));
    expect(a.outcome).toBe('no_award_yet');
  });
  it('a multiple-award solicitation lists every winner; won if any is the customer', async () => {
    const notices = [award({ notice_id: 'a1' }), award({ notice_id: 'a2', awardee_uei: ME, awardee_name: 'Me Inc' }), award({ notice_id: 'a3', awardee_uei: 'YYYYYYYY0000', awardee_name: 'Third' })];
    const r = await resolvePursuitOutcome(pursuit(), deps({ notices }));
    expect(r.outcome).toBe('won');
    expect(r.awards.map((x) => x.award_id)).toEqual(['a1', 'a2', 'a3']);
  });
  it('family aliases (customer RFP number) are matched too; an award notice under a suffixed spelling still matches exactly', async () => {
    const r = await resolvePursuitOutcome(pursuit({ family_id: 'fam-1' }), deps({ sol: null, familyAliases: async () => ['N0017426R1003'], notices: [award({ solicitation_number: 'N00174-26-R-1003-P2', awardee_uei: ME })] }));
    expect(r).toMatchObject({ outcome: 'won', solicitation_key: 'N0017426R1003' });
  });
  it('warehouse corroboration only labels agreement; its failure never changes the outcome', async () => {
    const wh = vi.fn(async () => [{ award_id: 'CONT_AWD_X', piid: 'X', recipient_uei: ME, recipient_name: 'Me', solicitation_identifier: 'W912DY25R0042' }]);
    const ok = await resolvePursuitOutcome(pursuit(), deps({ notices: [award({ awardee_uei: ME, posted_date: '2026-10-01' })], warehouseAwardsFor: wh }));
    expect(ok.awards[0]!.corroborated_by).toBe('usaspending_awards');
    // Bounded by the posted fiscal year (Oct 2026 = FY2027), never an unbounded scan; no posted date = no lookup.
    expect(wh).toHaveBeenCalledWith('W912DY25R0042', 2027);
    const nodate = vi.fn(async () => []);
    await resolvePursuitOutcome(pursuit(), deps({ notices: [award({ awardee_uei: ME, posted_date: null })], warehouseAwardsFor: nodate }));
    expect(nodate).not.toHaveBeenCalled();
    const down = await resolvePursuitOutcome(pursuit(), deps({ notices: [award({ awardee_uei: ME })], warehouseAwardsFor: async () => { throw new Error('bq'); } }));
    expect(down.outcome).toBe('won');
    expect(down.source_watermark).toMatchObject({ corroboration: 'unavailable' });
  });
});

describe('§10 lazy trigger: no fleet backfill', () => {
  it('the resolver reads only the one pursuit it is given (its own identifiers), and nothing exports a list or sweep', async () => {
    const d = deps({ notices: [] });
    const sol = vi.spyOn(d, 'solicitationForNotice');
    await resolvePursuitOutcome(pursuit({ notice_id: 'only-this-notice' }), d);
    expect(sol).toHaveBeenCalledTimes(1);
    expect(sol).toHaveBeenCalledWith('only-this-notice');
    expect(d.samNoticesFor).toHaveBeenCalledTimes(1);
    const exported = [...Object.keys(resolverModule), ...Object.keys(storeModule)];
    expect(exported.filter((k) => /all|sweep|batch|backfill|list/i.test(k))).toEqual([]);
  });
  it('re-check policy: no row → compute; confirmed → never; otherwise at most weekly', () => {
    expect(needsRecheck(null, NOW)).toBe(true);
    expect(needsRecheck({ checked_at: NOW.toISOString(), confirmed_by_user: true }, new Date(NOW.getTime() + 10 * RECHECK_MS))).toBe(false);
    expect(needsRecheck({ checked_at: NOW.toISOString(), confirmed_by_user: false }, new Date(NOW.getTime() + RECHECK_MS - 1))).toBe(false);
    expect(needsRecheck({ checked_at: NOW.toISOString(), confirmed_by_user: false }, new Date(NOW.getTime() + RECHECK_MS))).toBe(true);
  });
});

describe('pursuitOutcomesEnabledFor (internal-first allowlist)', () => {
  it('flag off = nobody; flag on + empty allowlist = nobody; listed (case-insensitive) = on; * = all', async () => {
    const { pursuitOutcomesEnabledFor } = await import('./store');
    expect(pursuitOutcomesEnabledFor('eric@x.com', { PURSUIT_OUTCOMES_ALLOWLIST: 'eric@x.com' })).toBe(false);
    expect(pursuitOutcomesEnabledFor('eric@x.com', { PURSUIT_OUTCOMES: 'true' })).toBe(false);
    expect(pursuitOutcomesEnabledFor('eric@x.com', { PURSUIT_OUTCOMES: 'true', PURSUIT_OUTCOMES_ALLOWLIST: ' , ' })).toBe(false);
    expect(pursuitOutcomesEnabledFor('Eric@X.com', { PURSUIT_OUTCOMES: 'true', PURSUIT_OUTCOMES_ALLOWLIST: ' eric@x.com, erika@x.com' })).toBe(true);
    expect(pursuitOutcomesEnabledFor('someone@y.com', { PURSUIT_OUTCOMES: 'true', PURSUIT_OUTCOMES_ALLOWLIST: 'eric@x.com' })).toBe(false);
    expect(pursuitOutcomesEnabledFor('someone@y.com', { PURSUIT_OUTCOMES: 'true', PURSUIT_OUTCOMES_ALLOWLIST: '*' })).toBe(true);
    expect(pursuitOutcomesEnabledFor('', { PURSUIT_OUTCOMES: 'true', PURSUIT_OUTCOMES_ALLOWLIST: '*' })).toBe(false);
  });
});
