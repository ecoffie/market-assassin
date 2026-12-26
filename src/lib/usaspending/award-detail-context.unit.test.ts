/**
 * Fixture-only unit tests (no network, no fresh-v4 records) for:
 *   1. recordChecksNote wording: clean records never read as "verified" / "no problems" / "no conflicts found";
 *      found-issue wording is unchanged; "Shown as reported and NOT verified" sentence is preserved.
 *   2. parent_award context: orders get compact parent_award from the same stored award row; standalone contracts
 *      get null; a parent the copy lacks or cannot read is status: 'unknown' (never omitted silently, never zero).
 *   3. Surface parity (rule 9): MCP get_award_detail and /api/app/award-detail emit the same record_checks note
 *      and parent_award block.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { checkAwardRecord } from './record-checks';
import {
  compactParentAward,
  fetchParentAwardContext,
  recordChecksNote,
} from './award-detail-context';
import { awardRow, awardTable } from '@/lib/awards/__fixtures__/fake-award-table';
import { getAwardDetail } from '@/mcp/tools/award-detail';
import { GET as getAppAwardDetail } from '@/app/api/app/award-detail/route';

vi.mock('@/lib/supabase/server-clients', async (orig) => ({
  ...(await orig<object>()),
  getReadClient: (await import('@/lib/awards/__fixtures__/fake-award-table')).fakeReadClient,
}));
vi.mock('@/lib/mcp/flags', () => ({ mcpFlags: { aiHint: false } }));

const NOW = new Date('2026-06-15T12:00:00Z');

const PARENT_ID = 'CONT_IDV_SYNTH21D0001_9900';
const PARENT_PIID = 'SYNTH21D0001';
const LONG_PARENT_DESC = `BLANKET VEHICLE FOR REGIONAL FACILITY MAINTENANCE, ELECTRICAL DISTRIBUTION, HVAC SYSTEMS, AND EMERGENCY RESPONSE SUPPORT ACROSS MULTIPLE FIELD SITES. ${'EXTRA SCOPE DETAIL '.repeat(20)}`;
const common = {
  incumbent_name: 'NORTHWIND INFRASTRUCTURE GROUP LLC', awarding_agency: 'SYNTHETIC AGENCY', awarding_office: 'WESTERN FIELD OFFICE',
  naics_code: '561210', naics_description: 'FACILITIES SUPPORT SERVICES', psc_code: 'Z1AA', psc_description: 'MAINTENANCE OF OFFICE BUILDINGS',
};
const PARENT = awardRow({ ...common, contract_id: PARENT_ID, piid: PARENT_PIID, description: LONG_PARENT_DESC, period_of_performance_start: '2021-10-01', period_of_performance_current_end: '2026-09-30' });
const ORDER_ID = 'CONT_AWD_SYNTH26F0001_9900_SYNTH21D0001_9900';
const ORDER = awardRow({ ...common, contract_id: ORDER_ID, piid: 'SYNTH26F0001', description: 'HVAC FILTER REPLACEMENT AT RIVERTON DEPOT' });
const app = async (id: string) => {
  const res = await getAppAwardDetail({ nextUrl: new URL(`https://x.test/api/app/award-detail?id=${encodeURIComponent(id)}`) } as never);
  return { status: res.status, body: await res.json() };
};

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(NOW);
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe('recordChecksNote wording', () => {
  it('clean record: names compared fields, states no conflict between them, disclaims correctness, and contains no pass wording', () => {
    const checks = checkAwardRecord({
      description: 'HVAC FILTER REPLACEMENT AT RIVERTON DEPOT',
      naicsCode: '561210',
      pscCode: 'Z1AA',
      recipientName: 'NORTHWIND INFRASTRUCTURE GROUP LLC',
      recipientCity: 'RIVERTON',
      recipientState: 'WY',
      popCity: 'RIVERTON',
      popState: 'WY',
      awardingOffice: 'WESTERN FIELD OFFICE',
      offersReceived: 3,
    });
    expect(checks.issues).toEqual([]);
    const note = recordChecksNote(checks);

    expect(note).toContain('Mindy compared naics, psc, place_of_performance, recipient, number_of_offers against the rest of the record; no conflict was found between them.');
    expect(note).toContain('This does not show the codes, place, or dates are right for the work described.');
    expect(note).toContain('Shown as reported and NOT verified:');
    expect(note).toContain('USAspending records contain errors; do not present an unverified field as confirmed.');

    // Strip the preserved "NOT verified" / "unverified" boilerplate and verify no pass wording remains.
    const withoutDisclaimer = note.replace(/Shown as reported and NOT verified:.*$/, '');
    expect(withoutDisclaimer).not.toMatch(/\bverified\b/i);
    expect(withoutDisclaimer).not.toMatch(/no problems/i);
    expect(withoutDisclaimer).not.toMatch(/no conflicts found/i);
  });

  it('found-issue wording is unchanged', () => {
    const checks = checkAwardRecord({
      description: 'GIGAMON MAINTENANCE SUPPORT',
      naicsCode: '541519',
      pscCode: 'R799',
      recipientName: 'NORTHWIND INFRASTRUCTURE GROUP LLC',
      recipientCity: 'RIVERTON',
      recipientState: 'WY',
      popCity: 'RIVERTON',
      popState: 'WY',
      awardingOffice: 'WESTERN FIELD OFFICE',
      offersReceived: 2,
    });
    expect(checks.issues).toHaveLength(1);
    const note = recordChecksNote(checks);

    expect(note).toBe(
      'Mindy checked naics, psc, place_of_performance, recipient, number_of_offers against the rest of the record. ' +
      '1 problem found in this USAspending record: psc (conflict; likely a J (equipment maintenance) or DG/DE (IT support) code). ' +
      'Report each as "the record says X; the evidence points to Y". ' +
      'Shown as reported and NOT verified: obligated, ceiling, period_of_performance, set_aside, extent_competed, parent_vehicle, awarding_office, recipient_uei. ' +
      'USAspending records contain errors; do not present an unverified field as confirmed.',
    );
  });
});

describe('parent_award context and surface parity', () => {
  it('an order under a stored vehicle returns the same compact parent_award on MCP and the app route', async () => {
    awardTable.reset([ORDER, PARENT]);
    const mcp = await getAwardDetail({ id: ORDER_ID }, { now: NOW });
    expect(mcp.parent_award).toEqual({
      status: 'found', id: PARENT_ID, piid: PARENT_PIID, recipient: 'NORTHWIND INFRASTRUCTURE GROUP LLC',
      naics_code: '561210', naics_description: 'FACILITIES SUPPORT SERVICES', psc_code: 'Z1AA', psc_description: 'MAINTENANCE OF OFFICE BUILDINGS',
      description: expect.stringMatching(/^BLANKET VEHICLE FOR REGIONAL FACILITY MAINTENANCE.*\.\.\.$/),
      period: { start: '2021-10-01', end: '2026-09-30', potential_end: null },
    });
    expect(mcp.parent_award!.description!.length).toBeLessThanOrEqual(300);
    const a = await app(ORDER_ID);
    expect(a.status).toBe(200);
    expect(a.body.parent_award).toEqual(mcp.parent_award);
    expect(a.body.record_checks.note).toBe(mcp.record_checks?.note);
    expect(a.body.as_of).toBe(mcp._meta.as_of);
  });

  it('a standalone contract returns parent_award: null on both surfaces with no parent read', async () => {
    const id = 'CONT_AWD_SYNTH26C0009_9900_-NONE-_-NONE-';
    awardTable.reset([awardRow({ ...common, contract_id: id, piid: 'SYNTH26C0009' })]);
    expect((await getAwardDetail({ id }, { now: NOW })).parent_award).toBeNull();
    expect((await app(id)).body.parent_award).toBeNull();
    expect(awardTable.reads).toEqual([`contract_id=${id}`, `contract_id=${id}`]);
  });

  it('a vehicle the copy does not hold is unknown, and the order is still returned on both surfaces', async () => {
    awardTable.reset([ORDER]);
    const mcp = await getAwardDetail({ id: ORDER_ID }, { now: NOW });
    expect(mcp.award).not.toBeNull();
    expect(mcp.parent_award).toEqual({
      status: 'unknown', id: PARENT_ID, piid: PARENT_PIID, recipient: null, naics_code: null, naics_description: null,
      psc_code: null, psc_description: null, description: null, period: null, reason: 'not_in_copy',
    });
    expect((await app(ORDER_ID)).body.parent_award).toEqual(mcp.parent_award);
  });

  it('missing parent id, a self link, and an unreadable parent are each unknown with their own reason', async () => {
    const read = vi.fn(async () => ({ state: 'unavailable' as const, reason: 'statement timeout' }));
    const ctx = (ref: Parameters<typeof fetchParentAwardContext>[0]) => fetchParentAwardContext(ref, { surface: 'app', read });
    expect(await ctx({ id: null, piid: 'SYNTH20D0099' })).toMatchObject({ status: 'unknown', piid: 'SYNTH20D0099', reason: 'missing_parent_id' });
    expect(await ctx({ id: PARENT_ID, piid: PARENT_PIID, selfId: PARENT_ID })).toMatchObject({ status: 'unknown', reason: 'self_reference' });
    expect(read).not.toHaveBeenCalled();
    expect(await ctx({ id: PARENT_ID, piid: PARENT_PIID })).toMatchObject({ status: 'unknown', reason: 'unavailable: statement timeout' });
  });
});

describe('compactParentAward reports only what USAspending reported', () => {
  const parentDetail = {
    awardId: PARENT_PIID,
    generatedId: PARENT_ID,
    description: 'BLANKET VEHICLE',
    recipientName: 'NORTHWIND INFRASTRUCTURE GROUP LLC',
    naicsCode: '561210',
    naicsDescription: 'FACILITIES SUPPORT SERVICES',
    pscCode: 'Z1AA',
    pscDescription: 'MAINTENANCE OF OFFICE BUILDINGS',
    popStart: '2021-10-01',
    popEnd: '2026-09-30',
    popPotentialEnd: '2026-09-30',
  } as never;

  it('potential_end is null when AwardDetail only fell back to the end date (USAspending reported none)', () => {
    expect(compactParentAward(parentDetail).period).toEqual({ start: '2021-10-01', end: '2026-09-30', potential_end: null });
  });

  it('piid is the order-supplied parent PIID, not the generated id, when the record has no PIID of its own', () => {
    const noPiid = { ...(parentDetail as object), awardId: PARENT_ID } as never;
    expect(compactParentAward(noPiid, { id: PARENT_ID, piid: PARENT_PIID }).piid).toBe(PARENT_PIID);
    expect(compactParentAward(noPiid).piid).toBeNull();
  });
});
