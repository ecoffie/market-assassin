/**
 * Fixture-only unit tests (no network, no fresh-v4 records) for:
 *   1. recordChecksNote wording: clean records never read as "verified" / "no problems" / "no conflicts found";
 *      found-issue wording is unchanged; "Shown as reported and NOT verified" sentence is preserved.
 *   2. parent_award context: orders get compact parent_award (cache-first); standalone contracts get null;
 *      failed parent fetches report status: 'unknown' (never omitted silently, never zero, never cached).
 *   3. Surface parity (rule 9): MCP get_award_detail and /api/app/award-detail emit the same record_checks note
 *      and parent_award block.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { checkAwardRecord } from './record-checks';
import {
  clearParentAwardCache,
  compactParentAward,
  fetchParentAwardContext,
  recordChecksNote,
} from './award-detail-context';
import { getAwardDetail } from '@/mcp/tools/award-detail';
import { GET as getAppAwardDetail } from '@/app/api/app/award-detail/route';

vi.mock('@/lib/mcp/flags', () => ({ mcpFlags: { aiHint: false } }));

const NOW = new Date('2026-06-15T12:00:00Z');

const jsonResp = (status: number, body: unknown): Response =>
  ({ ok: status >= 200 && status < 300, status, json: async () => body }) as unknown as Response;

const PARENT_ID = 'CONT_IDV_SYNTH21D0001_9900';
const PARENT_PIID = 'SYNTH21D0001';
const LONG_PARENT_DESC = `BLANKET VEHICLE FOR REGIONAL FACILITY MAINTENANCE, ELECTRICAL DISTRIBUTION, HVAC SYSTEMS, AND EMERGENCY RESPONSE SUPPORT ACROSS MULTIPLE FIELD SITES. ${'EXTRA SCOPE DETAIL '.repeat(20)}`;

const PARENT_PAYLOAD = {
  piid: PARENT_PIID,
  description: LONG_PARENT_DESC,
  recipient: {
    recipient_name: 'NORTHWIND INFRASTRUCTURE GROUP LLC',
    location: { city_name: 'RIVERTON', state_code: 'WY' },
  },
  total_obligation: 0,
  base_and_all_options: 25000000,
  period_of_performance: {
    start_date: '2021-10-01',
    end_date: '2026-09-30',
    potential_end_date: '2027-09-30',
  },
  naics_hierarchy: { base_code: { code: '561210', description: 'FACILITIES SUPPORT SERVICES' } },
  psc_hierarchy: { base_code: { code: 'Z1AA', description: 'MAINTENANCE OF OFFICE BUILDINGS' } },
  awarding_agency: { toptier_agency: { name: 'SYNTHETIC AGENCY' }, office_agency_name: 'WESTERN FIELD OFFICE' },
  place_of_performance: { city_name: 'RIVERTON', state_code: 'WY', country_name: 'UNITED STATES' },
};

function makeOrderPayload(piid: string, parent: { generated_unique_award_id?: string | null; piid?: string | null } | null) {
  return {
    piid,
    description: 'HVAC FILTER REPLACEMENT AT RIVERTON DEPOT',
    recipient: {
      recipient_name: 'NORTHWIND INFRASTRUCTURE GROUP LLC',
      location: { city_name: 'RIVERTON', state_code: 'WY' },
    },
    total_obligation: 185000,
    base_and_all_options: 185000,
    ...(parent ? { parent_award: parent } : {}),
    period_of_performance: {
      start_date: '2026-01-15',
      end_date: '2028-01-14',
      potential_end_date: '2028-01-14',
    },
    naics_hierarchy: { base_code: { code: '561210', description: 'FACILITIES SUPPORT SERVICES' } },
    psc_hierarchy: { base_code: { code: 'Z1AA', description: 'MAINTENANCE OF OFFICE BUILDINGS' } },
    awarding_agency: { toptier_agency: { name: 'SYNTHETIC AGENCY' }, office_agency_name: 'WESTERN FIELD OFFICE' },
    place_of_performance: { city_name: 'RIVERTON', state_code: 'WY', country_name: 'UNITED STATES' },
    latest_transaction_contract_data: {
      extent_competed: 'A',
      extent_competed_description: 'FULL AND OPEN COMPETITION',
      number_of_offers_received: '3',
    },
  };
}

beforeEach(() => {
  clearParentAwardCache();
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
  it('an order under a vehicle returns compact parent_award on both MCP and /api/app/award-detail, and serves repeats from cache', async () => {
    const orderIdA = 'CONT_AWD_SYNTH26F0001_9900_SYNTH21D0001_9900';
    const orderIdB = 'CONT_AWD_SYNTH26F0002_9900_SYNTH21D0001_9900';
    let parentFetches = 0;

    const fakeFetch = vi.fn(async (input: string | URL | Request) => {
      const url = String(input);
      if (url.includes(encodeURIComponent(orderIdA))) {
        return jsonResp(200, makeOrderPayload('SYNTH26F0001', { generated_unique_award_id: PARENT_ID, piid: PARENT_PIID }));
      }
      if (url.includes(encodeURIComponent(orderIdB))) {
        return jsonResp(200, makeOrderPayload('SYNTH26F0002', { generated_unique_award_id: PARENT_ID, piid: PARENT_PIID }));
      }
      if (url.includes(encodeURIComponent(PARENT_ID))) {
        parentFetches += 1;
        return jsonResp(200, PARENT_PAYLOAD);
      }
      return jsonResp(404, {});
    });
    vi.stubGlobal('fetch', fakeFetch);

    // 1. MCP surface (cold parent cache → 1 parent fetch)
    const mcp = await getAwardDetail({ id: orderIdA }, { now: NOW });
    expect(mcp._meta.grounded).toBe(true);
    expect(parentFetches).toBe(1);
    expect(mcp.parent_award).toEqual({
      status: 'found',
      id: PARENT_ID,
      piid: PARENT_PIID,
      recipient: 'NORTHWIND INFRASTRUCTURE GROUP LLC',
      naics_code: '561210',
      naics_description: 'FACILITIES SUPPORT SERVICES',
      psc_code: 'Z1AA',
      psc_description: 'MAINTENANCE OF OFFICE BUILDINGS',
      description: expect.stringMatching(/^BLANKET VEHICLE FOR REGIONAL FACILITY MAINTENANCE.*\.\.\.$/),
      period: { start: '2021-10-01', end: '2026-09-30', potential_end: '2027-09-30' },
    });
    expect(mcp.parent_award!.description!.length).toBeLessThanOrEqual(300);

    // 2. App route surface for a second order under the SAME vehicle (cache-first → still 1 parent fetch)
    const appResp = await getAppAwardDetail({
      nextUrl: new URL(`https://x.test/api/app/award-detail?id=${encodeURIComponent(orderIdB)}`),
    } as never);
    expect(appResp.status).toBe(200);
    const appBody = await appResp.json();
    expect(parentFetches).toBe(1); // served from parent cache
    expect(appBody.parent_award).toEqual(mcp.parent_award);
    expect(appBody.record_checks.note).toBe(mcp.record_checks?.note);
  });

  it('a standalone contract returns parent_award: null on both surfaces with zero parent fetches', async () => {
    const standaloneId = 'CONT_AWD_SYNTH26C0009_9900_-NONE-_-NONE-';
    const urls: string[] = [];
    vi.stubGlobal('fetch', vi.fn(async (input: string | URL | Request) => {
      const url = String(input);
      urls.push(url);
      if (url.includes(encodeURIComponent(standaloneId))) {
        return jsonResp(200, makeOrderPayload('SYNTH26C0009', null));
      }
      return jsonResp(404, {});
    }));

    const mcp = await getAwardDetail({ id: standaloneId }, { now: NOW });
    const appResp = await getAppAwardDetail({
      nextUrl: new URL(`https://x.test/api/app/award-detail?id=${encodeURIComponent(standaloneId)}`),
    } as never);
    const appBody = await appResp.json();

    expect(mcp.parent_award).toBeNull();
    expect(appBody.parent_award).toBeNull();
    expect(appBody.record_checks.note).toBe(mcp.record_checks?.note);
    // Only the standalone award URL was ever fetched (once by MCP, once by app route).
    expect(urls.every((u) => u.includes(encodeURIComponent(standaloneId)))).toBe(true);
  });

  it('a failed parent fetch returns status: unknown (never omitted silently, never zero) and is not cached', async () => {
    const orderId = 'CONT_AWD_SYNTH26F0077_9900_SYNTH21D0077_9900';
    const flakyParentId = 'CONT_IDV_SYNTH21D0077_9900';
    const flakyParentPiid = 'SYNTH21D0077';
    let parentAttempts = 0;

    vi.stubGlobal('fetch', vi.fn(async (input: string | URL | Request) => {
      const url = String(input);
      if (url.includes(encodeURIComponent(orderId))) {
        return jsonResp(200, makeOrderPayload('SYNTH26F0077', {
          generated_unique_award_id: flakyParentId,
          piid: flakyParentPiid,
        }));
      }
      if (url.includes(encodeURIComponent(flakyParentId))) {
        parentAttempts += 1;
        if (parentAttempts === 1) return jsonResp(503, {});
        return jsonResp(200, { ...PARENT_PAYLOAD, piid: flakyParentPiid });
      }
      return jsonResp(404, {});
    }));

    // Attempt 1: parent upstream 503 → status: 'unknown' (explicit, never omitted, never 0)
    const firstAppResp = await getAppAwardDetail({
      nextUrl: new URL(`https://x.test/api/app/award-detail?id=${encodeURIComponent(orderId)}`),
    } as never);
    const firstBody = await firstAppResp.json();
    expect(firstBody.parent_award).toEqual({
      status: 'unknown',
      id: flakyParentId,
      piid: flakyParentPiid,
      recipient: null,
      naics_code: null,
      naics_description: null,
      psc_code: null,
      psc_description: null,
      description: null,
      period: null,
      reason: 'unavailable: detail HTTP 503',
    });

    // Attempt 2: even though the child detail is now served from the route's in-process cache,
    // the failed parent was NOT cached, so retrying recovers the real parent context.
    const secondAppResp = await getAppAwardDetail({
      nextUrl: new URL(`https://x.test/api/app/award-detail?id=${encodeURIComponent(orderId)}`),
    } as never);
    const secondBody = await secondAppResp.json();
    expect(secondBody.cached).toBe(true);
    expect(secondBody.parent_award).toMatchObject({
      status: 'found',
      id: flakyParentId,
      piid: flakyParentPiid,
      recipient: 'NORTHWIND INFRASTRUCTURE GROUP LLC',
    });
    expect(parentAttempts).toBe(2);
  });

  it('missing parent id (only piid present) or HTTP 404 parent both return status: unknown', async () => {
    const missingId = await fetchParentAwardContext({ id: null, piid: 'SYNTH20D0099' });
    expect(missingId).toMatchObject({
      status: 'unknown',
      id: null,
      piid: 'SYNTH20D0099',
      recipient: null,
      reason: 'missing_parent_id',
    });

    const notFound = await fetchParentAwardContext(
      { id: 'CONT_IDV_SYNTH20D0404_9900', piid: 'SYNTH20D0404' },
      { fetcher: vi.fn(async () => jsonResp(404, {})) as unknown as typeof fetch },
    );
    expect(notFound).toMatchObject({
      status: 'unknown',
      id: 'CONT_IDV_SYNTH20D0404_9900',
      piid: 'SYNTH20D0404',
      recipient: null,
      reason: 'not_found',
    });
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
