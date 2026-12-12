import { describe, expect, it } from 'vitest';
import { cleanPiid, decideFromAnswer, FinderDecisionError, interimAwardReason, sameFirm, usaspendingAwardLookup, verifyNamedAward, webFallbackForUnknown, webFallbackPrompt, type AwardLookup, type NamedAwardFacts, type TextCaller } from './followon-web-fallback';
import type { FollowOnParentRecord } from './followon-match';

const parent: FollowOnParentRecord = {
  piid: 'FA680018C0001', incumbent_name: 'ACME TRAINING SYSTEMS LLC', incumbent_uei: 'AAAABBBBCCCC',
  naics_code: '611512', psc_code: 'U006', awarding_sub_agency: 'Department of the Air Force', awarding_office: 'FA6800',
  description: 'B-1/B-52 contract aircrew training', place_of_performance_state: 'TX',
  period_of_performance_current_end: '2023-05-31', period_of_performance_start: '2018-06-01',
};
const answer = (o: Record<string, unknown>) => ({ found: true, followon_piid: null, winner: null, incumbent_kept: null, source: null, ...o });
const award = (o: Partial<NamedAwardFacts>): NamedAwardFacts => ({
  piid: 'FA680023C0002', recipient_name: 'CREEK TECHNOLOGIES COMPANY', recipient_uei: 'ZZZZYYYYXXXX', recipient_parent_uei: null,
  start: '2023-06-01', end: '2028-05-31', total_obligation: 40_000_000, description: 'B-1/B-52 AIRCREW TRAINING', extent_competed: 'FULL AND OPEN COMPETITION', ...o,
});
const lookupOf = (a: NamedAwardFacts | null): AwardLookup => async () => a;
const stub = (text: string): TextCaller & { calls: number } => {
  const s = { calls: 0, async call() { s.calls++; return { text }; } };
  return s;
};

describe('followon web fallback: never overwrites a finder decision', () => {
  it.each(['kept', 'lost'] as const)('refuses a finder %s without calling the model', async (outcome) => {
    const c = stub('{}');
    await expect(webFallbackForUnknown(parent, outcome, c, lookupOf(award({})))).rejects.toBeInstanceOf(FinderDecisionError);
    expect(c.calls).toBe(0);
  });
  it.each(['unknown', 'incomplete'] as const)('runs on a finder %s', async (outcome) => {
    const c = stub(JSON.stringify(answer({ incumbent_kept: false, winner: 'CREEK TECHNOLOGIES COMPANY', followon_piid: 'FA680023C0002', source: 'https://www.usaspending.gov/award/x' })));
    const r = await webFallbackForUnknown(parent, outcome, c, lookupOf(award({})));
    expect(c.calls).toBe(1);
    expect(r).toMatchObject({ outcome: 'lost', winner: 'CREEK TECHNOLOGIES COMPANY', followon_piid: 'FA680023C0002' });
  });
});

describe('followon web fallback: a decision must be grounded, else unknown', () => {
  it('no parseable answer -> unknown', () => {
    expect(decideFromAnswer(parent, null).outcome).toBe('unknown');
  });
  it('model could not tell -> unknown', () => {
    expect(decideFromAnswer(parent, answer({ incumbent_kept: null, source: 'https://x.gov/a' })).outcome).toBe('unknown');
  });
  it('a decisive call without a source URL -> unknown', () => {
    const r = decideFromAnswer(parent, answer({ incumbent_kept: false, winner: 'OTHER CO', source: 'SAM.gov' }));
    expect(r).toMatchObject({ outcome: 'unknown', reasons: ['decisive call without a source URL'] });
  });
  it('kept without a named follow-on award -> unknown', () => {
    expect(decideFromAnswer(parent, answer({ incumbent_kept: true, source: 'https://x.gov/a' })).outcome).toBe('unknown');
  });
  it('kept naming the parent itself -> unknown', () => {
    expect(decideFromAnswer(parent, answer({ incumbent_kept: true, followon_piid: 'FA6800-18-C-0001', source: 'https://x.gov/a' })).outcome).toBe('unknown');
  });
  it('kept but the named winner is another company -> unknown (self-contradiction)', () => {
    const r = decideFromAnswer(parent, answer({ incumbent_kept: true, followon_piid: 'FA680023C0002', winner: 'CREEK TECHNOLOGIES COMPANY', source: 'https://x.gov/a' }));
    expect(r.outcome).toBe('unknown');
  });
  it('kept with award, matching winner and source -> kept', () => {
    const r = decideFromAnswer(parent, answer({ incumbent_kept: true, followon_piid: 'FA680023C0002', winner: 'Acme Training Systems, L.L.C.', source: 'https://www.usaspending.gov/award/y' }));
    expect(r).toMatchObject({ outcome: 'kept', followon_piid: 'FA680023C0002' });
  });
  it('lost without a named winner -> unknown', () => {
    expect(decideFromAnswer(parent, answer({ incumbent_kept: false, source: 'https://x.gov/a' })).outcome).toBe('unknown');
  });
  it('lost naming the incumbent as winner -> unknown', () => {
    expect(decideFromAnswer(parent, answer({ incumbent_kept: false, winner: 'ACME TRAINING SYSTEMS', source: 'https://x.gov/a' })).outcome).toBe('unknown');
  });
});

describe('followon web fallback prompt', () => {
  it('uses the parent facts (T4 web-arm prompt)', () => {
    const { system, user } = webFallbackPrompt(parent);
    expect(system).toMatch(/web search/);
    expect(user).toContain('Contract: FA680018C0001');
    expect(user).toContain('Incumbent: ACME TRAINING SYSTEMS LLC');
    expect(user).toContain('Period of performance: 2018-06-01 to 2023-05-31');
  });
});

describe('followon web fallback: not wired into any product path', () => {
  it('no file under src/ imports it except its own test', async () => {
    const { readdirSync, readFileSync, statSync } = await import('node:fs');
    const { join } = await import('node:path');
    const hits: string[] = [];
    const walk = (d: string) => {
      for (const n of readdirSync(d)) {
        const p = join(d, n);
        if (statSync(p).isDirectory()) { if (n !== 'node_modules') walk(p); continue; }
        if (!/\.(ts|tsx|mts)$/.test(n) || /followon-web-fallback(\.unit\.test)?\.ts$/.test(n)) continue;
        if (readFileSync(p, 'utf8').includes('followon-web-fallback')) hits.push(p);
      }
    };
    walk(join(process.cwd(), 'src'));
    // Wiring it into a sync, cron, MCP tool or page needs a reviewer decision first (B2 step 6): update this test then.
    expect(hits).toEqual([]);
  });
});

const NOW = new Date('2026-12-11T00:00:00Z');
const kept = decideFromAnswer(parent, answer({ incumbent_kept: true, followon_piid: 'FA680023C0590', winner: 'ACME TRAINING SYSTEMS LLC', source: 'https://www.war.gov/x' }));
const lost = decideFromAnswer(parent, answer({ incumbent_kept: false, followon_piid: 'FA680023C0002', winner: 'Creek Technologies Co.', source: 'https://www.usaspending.gov/award/x' }));

describe('followon web fallback v2: the named award is verified on USAspending', () => {
  it('held-out v1 failure: a 6-month non-competed BRIDGE to the incumbent is not a keep', async () => {
    const bridge = award({ piid: 'FA680023C0590', recipient_name: 'ACME TRAINING SYSTEMS LLC', recipient_uei: 'AAAABBBBCCCC', start: '2022-10-01', end: '2023-03-31',
      total_obligation: 8_163_316, description: 'B-1/B-52 TRAINING CONTRACT III BRIDGE', extent_competed: 'NOT COMPETED' });
    const r = await verifyNamedAward(parent, kept, lookupOf(bridge), NOW);
    expect(r.outcome).toBe('unknown');
    expect(r.reasons.at(-1)).toMatch(/bridge/);
  });
  it('a short non-competed award without the word BRIDGE is still interim', () => {
    expect(interimAwardReason(award({ start: '2022-10-01', end: '2023-03-31', description: 'TRAINING', extent_competed: 'NOT COMPETED' }), NOW)).toMatch(/short non-competed/);
  });
  it('a short COMPETED award is not interim', () => {
    expect(interimAwardReason(award({ start: '2025-10-01', end: '2026-09-30', extent_competed: 'FULL AND OPEN COMPETITION' }), NOW)).toBeNull();
  });
  it('development v1 failure: a $0-obligated award that already ended is a stopgap, not the follow-on', async () => {
    const stopgap = award({ start: '2024-12-01', end: '2025-02-11', total_obligation: 0, extent_competed: 'FULL AND OPEN COMPETITION AFTER EXCLUSION OF SOURCES' });
    const r = await verifyNamedAward(parent, lost, lookupOf(stopgap), NOW);
    expect(r.outcome).toBe('unknown');
    expect(r.reasons.at(-1)).toMatch(/nothing obligated/);
  });
  it('a $0 award still running is not called a stopgap (unknown obligation timing is not zero work)', () => {
    expect(interimAwardReason(award({ start: '2026-10-01', end: '2031-09-30', total_obligation: 0 }), NOW)).toBeNull();
  });
  it('named award not found -> unknown; lookup failure -> unknown (never a decision on an unchecked award)', async () => {
    expect((await verifyNamedAward(parent, lost, lookupOf(null), NOW)).reasons.at(-1)).toMatch(/not found/);
    const boom: AwardLookup = async () => { throw new Error('HTTP 503'); };
    expect((await verifyNamedAward(parent, lost, boom, NOW)).outcome).toBe('unknown');
  });
  it('a decision with no named award to verify -> unknown', async () => {
    const noPiid = decideFromAnswer(parent, answer({ incumbent_kept: false, winner: 'CREEK TECHNOLOGIES COMPANY', source: 'https://x.gov/a' }));
    expect((await verifyNamedAward(parent, noPiid, lookupOf(award({})), NOW)).outcome).toBe('unknown');
  });
  it('kept, but the award belongs to someone else -> unknown', async () => {
    const r = await verifyNamedAward(parent, kept, lookupOf(award({ piid: 'FA680023C0590' })), NOW);
    expect(r.reasons.at(-1)).toMatch(/belongs to CREEK/);
  });
  it('kept, award to the incumbent by parent UEI -> kept', async () => {
    const r = await verifyNamedAward(parent, kept, lookupOf(award({ piid: 'FA680023C0590', recipient_name: 'ACME JV', recipient_uei: 'QQQQ', recipient_parent_uei: 'AAAABBBBCCCC' })), NOW);
    expect(r.outcome).toBe('kept');
  });
  it('lost, but the award belongs to the incumbent -> unknown', async () => {
    const r = await verifyNamedAward(parent, lost, lookupOf(award({ recipient_name: 'ACME TRAINING SYSTEMS', recipient_uei: 'AAAABBBBCCCC' })), NOW);
    expect(r.outcome).toBe('unknown');
  });
  it('lost, award belongs to a third company, not the named winner -> unknown', async () => {
    const r = await verifyNamedAward(parent, lost, lookupOf(award({ recipient_name: 'DELTA AVIATION INC' })), NOW);
    expect(r.reasons.at(-1)).toMatch(/not Creek/);
  });
  it('lost, award to the named winner, competed, full length -> lost with the record name', async () => {
    const r = await verifyNamedAward(parent, lost, lookupOf(award({})), NOW);
    expect(r).toMatchObject({ outcome: 'lost', winner: 'CREEK TECHNOLOGIES COMPANY' });
  });
  it('an award that started before the parent cannot be its follow-on', async () => {
    expect((await verifyNamedAward(parent, lost, lookupOf(award({ start: '2017-01-01' })), NOW)).outcome).toBe('unknown');
  });
});

describe('followon web fallback v2 refinements (tuned on the 109 set only)', () => {
  it('a short non-competed award to ANOTHER firm can be a real follow-on (e.g. an 8(a) sole source): not held back on a lost call', async () => {
    const r = await verifyNamedAward(parent, lost, lookupOf(award({ start: '2023-06-01', end: '2024-05-31', extent_competed: 'NOT COMPETED' })), NOW);
    expect(r.outcome).toBe('lost');
  });
  it('...but a BRIDGE in the description still holds back a lost call', async () => {
    expect((await verifyNamedAward(parent, lost, lookupOf(award({ description: 'TRAINING BRIDGE' })), NOW)).outcome).toBe('unknown');
  });
  it('company names match across plural endings (FACILITY vs FACILITIES)', () => {
    expect(sameFirm('Chugach Logistics and Facilities Services JV LLC', 'CHUGACH LOGISTICS AND FACILITY SERVICES JV, LLC')).toBe(true);
    expect(sameFirm('Chugach Logistics', 'Delta Logistics')).toBe(false);
  });
  it('the USAspending lookup falls back to IDV award types when no contract matches', async () => {
    const bodies: any[] = [];
    const fake = (async (url: string, init?: any) => {
      if (url.endsWith('/search/spending_by_award/')) {
        const b = JSON.parse(init.body); bodies.push(b.filters.award_type_codes);
        const idv = b.filters.award_type_codes[0] === 'IDV_A';
        return new Response(JSON.stringify({ results: idv ? [{ 'Award ID': '80GSFC26D0006', 'Recipient Name': 'ARES TECHNICAL SERVICES CORPORATION', 'Recipient UEI': 'U1', 'Start Date': '2026-02-01', 'End Date': null, Description: 'SMAS III', generated_internal_id: 'CONT_IDV_X' }] : [] }));
      }
      return new Response(JSON.stringify({ total_obligation: 16530062.21, recipient: { parent_recipient_uei: 'U1' }, latest_transaction_contract_data: { extent_competed_description: 'FULL AND OPEN COMPETITION' } }));
    }) as unknown as typeof fetch;
    const a = await usaspendingAwardLookup(fake)('80GSFC26D0006');
    expect(bodies.length).toBe(2);
    expect(a).toMatchObject({ piid: '80GSFC26D0006', recipient_name: 'ARES TECHNICAL SERVICES CORPORATION', total_obligation: 16530062.21 });
  });
  it('the lookup returns null (not found) only after both award-type groups miss', async () => {
    const fake = (async () => new Response(JSON.stringify({ results: [] }))) as unknown as typeof fetch;
    expect(await usaspendingAwardLookup(fake)('NOPE')).toBeNull();
  });
  it('a lookup HTTP error throws (never read as "not found")', async () => {
    const fake = (async () => new Response('busy', { status: 503 })) as unknown as typeof fetch;
    await expect(usaspendingAwardLookup(fake)('X')).rejects.toThrow(/503/);
  });
});

describe('award number clean-up before the USAspending lookup', () => {
  it('drops separators and trailing text', () => {
    expect(cleanPiid('FA8604-26-C-B024')).toBe('FA860426CB024');
    expect(cleanPiid('75D30126D21689 (initial task order 75D30126F00001)')).toBe('75D30126D21689');
    expect(cleanPiid(' N62742-22-C-3590, mod P00001')).toBe('N6274222C3590');
  });
  it('the lookup searches the cleaned number', async () => {
    const seen: string[] = [];
    const fake = (async (url: string, init?: any) => {
      if (url.endsWith('/search/spending_by_award/')) { seen.push(JSON.parse(init.body).filters.award_ids[0]); return new Response(JSON.stringify({ results: [] })); }
      return new Response('{}');
    }) as unknown as typeof fetch;
    await usaspendingAwardLookup(fake)('FA8604-26-C-B024');
    expect(seen).toEqual(['FA860426CB024', 'FA860426CB024']);
  });
});
