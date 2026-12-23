/**
 * Historical solicitation lookup — intent, collapse, ranking, isolation, blinds.
 * No emails in assertion messages.
 */
import { describe, expect, it } from 'vitest';
import noticeTextCases from '@/lib/sam/__fixtures__/notice-text/regression-cases.json';
import {
  classifySolicitationIntent,
  firstTurnToolFor,
} from '@/lib/sam/solicitation-intent';
import {
  collapseLookupRows,
  lookupSolicitation,
  parseLookupQuery,
  pickHandoff,
  BUYER_ORG_BONUS,
  PURSUIT_TIE_BONUS,
  rankScore,
  titleCoversQuery,
  whyMatchedFor,
  type LookupItem,
} from '@/lib/sam/lookup-solicitation';
import { creditsFor, isMcpTool, listMcpTools, TOOL_CREDITS } from '@/lib/mcp/tool-registry';
import { P2_FIRST_TURN_INSTRUCTIONS } from '@/lib/mcp/potato-journey';
import { MCP_CONNECTOR_INSTRUCTIONS } from '@/lib/mcp/schedule-discovery';
import { deriveSolicitationStatus, type SolicitationVersionRow } from '@/lib/sam/resolve-solicitation';

const NOW = new Date('2026-09-18T18:00:00.000Z');

const MASA_SOL = 'N0017425RFPREQIHDMDept0002';
const MASA_TITLE = 'Manufacturing & Services Acquisition (MASA) Manufacturing Support';
const AMD3_ID = 'f1aa309fa39040a4929d90a7d88fd091';
const ORIG_ID = 'ce85c48dc296497eb902a0a73ac45680';
const SN0033_ID = 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa';
const MASAN_ID = 'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb';
const OPEN_ID = 'cccccccccccccccccccccccccccccccc';
const END_SOL = 'N0017426RFPREQM220011';
const CALLER_A = 'caller-a@example.test';
const CALLER_B = 'caller-b@example.test';

function masaRow(partial: Partial<SolicitationVersionRow> & { notice_id: string } & Record<string, unknown>) {
  return {
    solicitation_number: MASA_SOL,
    title: MASA_TITLE,
    department: 'DEPT OF DEFENSE',
    sub_tier: 'DEPT OF THE NAVY',
    office: null,
    naics_code: '332710',
    psc_code: '1377',
    set_aside_description: 'Partial Small Business Set-Aside (FAR 19.5)',
    notice_type: 'Solicitation',
    posted_date: '2026-07-29T00:00:00+00:00',
    response_deadline: '2026-08-27T19:00:00+00:00',
    archive_date: '2026-09-11T00:00:00+00:00',
    active: false,
    description:
      'Amendment 0003, extending the solicitation response/closing date.\n\nRequest for Proposal (RFP) N0017426R1003 is hereby issued as of 17 June 2026.',
    ui_link: null,
    agency_hierarchy: 'DEPT OF DEFENSE.DEPT OF THE NAVY.NAVSEA.NSWC INDIAN HEAD DIVISION',
    office_address: { city: 'Indian Head', state: 'MD' },
    points_of_contact: [{ type: 'primary', fullName: 'Diane Hicks', email: 'diane.hicks@navy.mil', phone: '301-000-0000' }],
    ...partial,
  };
}

const AMD3 = masaRow({ notice_id: AMD3_ID });
const ORIGINAL = masaRow({
  notice_id: ORIG_ID,
  posted_date: '2026-06-17T00:00:00+00:00',
  response_deadline: '2026-07-21T19:00:00+00:00',
  archive_date: '2026-08-05T00:00:00+00:00',
  description: 'Request for Proposal (RFP) N0017426R1003 is hereby issued as of 17 June 2026.',
});
const SN0033 = masaRow({
  notice_id: SN0033_ID,
  solicitation_number: 'N0017426SN0033',
  title: 'Manufacturing Sources Sought — Indian Head',
  posted_date: '2026-05-01T00:00:00+00:00',
  response_deadline: '2026-05-20T00:00:00+00:00',
  archive_date: '2026-06-01T00:00:00+00:00',
  description: 'Sources Sought at Indian Head manufacturing.',
  points_of_contact: [],
});
const MASAN = masaRow({
  notice_id: MASAN_ID,
  solicitation_number: 'W912QR26R0001',
  title: 'Masan Ammo Site construction',
  agency_hierarchy: 'DEPT OF DEFENSE.DEPT OF THE ARMY',
  office_address: { city: 'Masan', state: 'XX' },
  posted_date: '2026-04-01T00:00:00+00:00',
  response_deadline: '2026-04-15T00:00:00+00:00',
  description: 'Masan Ammo Site',
  points_of_contact: [],
});
const OPEN_CTRL = masaRow({
  notice_id: OPEN_ID,
  solicitation_number: '70RTAC26R00000007',
  title: 'Open control solicitation',
  active: true,
  posted_date: '2026-09-01T00:00:00+00:00',
  response_deadline: '2026-12-01T00:00:00+00:00',
  archive_date: null,
  agency_hierarchy: 'HOMELAND SECURITY.TSA',
  office_address: { city: 'Springfield', state: 'VA' },
  description: 'Open TSA solicitation 70RTAC26R00000007',
  points_of_contact: [],
});
const END_V1 = masaRow({
  notice_id: 'dddddddddddddddddddddddddddddddd',
  solicitation_number: END_SOL,
  title: 'Endformers',
  posted_date: '2026-01-10T00:00:00+00:00',
  description: 'Original Endformers N00174-26-RFPREQ-M22-0011',
});
const END_V2 = masaRow({
  notice_id: 'eeeeeeeeeeeeeeeeeeeeeeeeeeeeeeee',
  solicitation_number: END_SOL,
  title: 'Endformers',
  posted_date: '2026-02-10T00:00:00+00:00',
  description: 'Amendment 0001 Endformers',
});
const END_V3 = masaRow({
  notice_id: 'ffffffffffffffffffffffffffffffff',
  solicitation_number: END_SOL,
  title: 'Endformers',
  posted_date: '2026-03-10T00:00:00+00:00',
  description: 'Amendment 0002 Endformers',
});
const CONSTRUCTION = masaRow({
  notice_id: '11111111111111111111111111111111',
  solicitation_number: 'N4008526R0187',
  title: 'Archived construction',
  active: false,
  posted_date: '2026-03-01T00:00:00+00:00',
  response_deadline: '2026-04-01T00:00:00+00:00',
  archive_date: '2026-04-15T00:00:00+00:00',
  description: 'N4008526R0187 construction',
});
const VA_IT = masaRow({
  notice_id: '22222222222222222222222222222222',
  solicitation_number: '36C10B26Q0654',
  title: 'Archived VA IT',
  active: false,
  posted_date: '2026-02-01T00:00:00+00:00',
  response_deadline: '2026-03-01T00:00:00+00:00',
  archive_date: '2026-03-15T00:00:00+00:00',
  description: '36C10B26Q0654 VA IT',
});

const CORPUS = [ORIGINAL, AMD3, SN0033, MASAN, OPEN_CTRL, END_V1, END_V2, END_V3, CONSTRUCTION, VA_IT];

function ilikeMatch(value: unknown, pat: string): boolean {
  const hay = String(value ?? '').toLowerCase();
  const needle = pat.replace(/^%/, '').replace(/%$/, '').replace(/\\/g, '').toLowerCase();
  return hay.includes(needle);
}

function makeDb(opts?: {
  sam?: typeof CORPUS;
  pipeline?: Array<{ user_email: string; notice_id: string; title?: string; agency?: string }>;
  docs?: Array<{ user_email: string; notice_id: string; filename?: string }>;
  /** The family read by solicitation_number times out (Codex round 9 on #3607). */
  failFamilyRead?: boolean;
}) {
  const sam = opts?.sam ?? CORPUS;
  const pipeline = opts?.pipeline ?? [];
  const docs = opts?.docs ?? [];
  const tables: Record<string, unknown[]> = {
    sam_opportunities: sam,
    user_pipeline: pipeline,
    pursuit_documents: docs,
    user_saved_opportunities: [],
  };

  return {
    from(table: string) {
      let rows = [...(tables[table] || [])] as Record<string, unknown>[];
      const q: Record<string, unknown> = {};
      const self = q as {
        select: () => unknown;
        eq: (c: string, v: unknown) => unknown;
        in: (c: string, v: unknown[]) => unknown;
        ilike: (c: string, p: string) => unknown;
        or: (expr: string) => unknown;
        textSearch: (c: string, t: string) => unknown;
        order: () => unknown;
        limit: () => unknown;
        then: (resolve: (v: unknown) => unknown, reject?: (e: unknown) => unknown) => Promise<unknown>;
      };
      self.select = () => self;
      self.order = () => self;
      self.limit = () => self;
      self.eq = (col, val) => {
        rows = rows.filter((r) => String(r[col] ?? '') === String(val));
        return self;
      };
      self.in = (col, vals) => {
        const set = new Set(vals.map(String));
        rows = rows.filter((r) => set.has(String(r[col] ?? '')));
        return self;
      };
      let failed = false;
      self.ilike = (col, pat) => {
        if (opts?.failFamilyRead && col === 'solicitation_number') failed = true;
        rows = rows.filter((r) => ilikeMatch(r[col], pat));
        return self;
      };
      self.or = (expr) => {
        rows = rows.filter((r) => {
          const hay = `${r.agency_hierarchy || ''} ${JSON.stringify(r.office_address || {})} ${r.sub_tier || ''} ${r.description || ''} ${r.title || ''}`.toLowerCase();
          const needles = [...expr.matchAll(/%([^%]+)%/g)].map((m) => m[1].toLowerCase());
          return needles.some((n) => hay.includes(n));
        });
        return self;
      };
      self.textSearch = (_col, token) => {
        const t = String(token).toLowerCase();
        rows = rows.filter((r) =>
          String(r.title || '').toLowerCase().includes(t) ||
          String(r.description || '').toLowerCase().includes(t) ||
          String(r.solicitation_number || '').toLowerCase().includes(t),
        );
        return self;
      };
      self.then = (resolve, reject) =>
        Promise.resolve(failed ? { data: null, error: { message: 'timeout' } } : { data: rows, error: table === 'user_saved_opportunities' ? null : null }).then(resolve, reject);
      return self;
    },
  };
}

describe('solicitation intent routing (short-circuits FIND)', () => {
  it('CURRENT_FIND: VA IT market hunt → find_opportunities', () => {
    const q = 'I sell IT services and want to work with the VA.';
    expect(classifySolicitationIntent(q)).toBe('CURRENT_FIND');
    expect(firstTurnToolFor(q)).toBe('find_opportunities');
  });

  it('HISTORICAL: Navy manufacturing bid at Indian Head → lookup_solicitation, not FIND', () => {
    const q = 'I submitted a Navy manufacturing bid at Indian Head recently. Can you find it?';
    expect(classifySolicitationIntent(q)).toBe('HISTORICAL');
    expect(firstTurnToolFor(q)).toBe('lookup_solicitation');
  });

  it('KNOWN_ID: solicitation number / UUID → lookup_solicitation', () => {
    expect(firstTurnToolFor('Show me N0017426R1003.')).toBe('lookup_solicitation');
    expect(classifySolicitationIntent('Show me N0017426R1003.')).toBe('KNOWN_ID');
    expect(firstTurnToolFor(AMD3_ID)).toBe('lookup_solicitation');
  });

  it('host instructions short-circuit FIND before P2 FIND-first', () => {
    const idxHist = P2_FIRST_TURN_INSTRUCTIONS.indexOf('lookup_solicitation');
    const idxFind = P2_FIRST_TURN_INSTRUCTIONS.indexOf('Call find_opportunities ONCE using the user\'s words');
    expect(idxHist).toBeGreaterThanOrEqual(0);
    expect(idxFind).toBeGreaterThan(idxHist);
    expect(P2_FIRST_TURN_INSTRUCTIONS).toMatch(/Do not call FIND first and then lookup/i);
    expect(MCP_CONNECTOR_INSTRUCTIONS).toContain(P2_FIRST_TURN_INSTRUCTIONS);
    expect(MCP_CONNECTOR_INSTRUCTIONS).toMatch(/HISTORICAL \/ KNOWN_ID SHORT-CIRCUIT/i);
  });
});

describe('lookup ranking + collapse (unit)', () => {
  it('does not treat the word "it" in "find it" as a capability', () => {
    expect(parseLookupQuery('I submitted a Navy manufacturing bid at Indian Head recently. Can you find it?').capability)
      .toEqual(['manufacturing']);
  });
  it('does not collapse MASA with Masan or SN0033', () => {
    const collapsed = collapseLookupRows([AMD3, ORIGINAL, SN0033, MASAN] as never);
    const sols = collapsed.map((r) => r.solicitation_number).sort();
    expect(sols).toEqual(['N0017425RFPREQIHDMDept0002', 'N0017426SN0033', 'W912QR26R0001'].sort());
    const masa = collapsed.filter((r) => r.solicitation_number === MASA_SOL);
    expect(masa).toHaveLength(1);
    expect(masa[0].notice_id).toBe(AMD3_ID);
  });

  it('ownership is a tie-break, never relevance: a pursuit cannot jump a relevance tier', () => {
    // Was +1000: any pursuit outranked every public match (2026-10-02 Norfolk repro).
    expect(rankScore(['user_pursuit', 'strong_title'], null, NOW)).toBeLessThan(
      rankScore(['buyer_capability_date'], null, NOW),
    );
    expect(rankScore(['user_pursuit', 'weaker_token'], null, NOW)).toBe(
      rankScore(['weaker_token'], null, NOW),
    );
    // Same relevance → the pursuit wins, even against a newer public record.
    expect(rankScore(['user_pursuit', 'buyer_capability_date'], '2025-01-01T00:00:00Z', NOW)).toBeGreaterThan(
      rankScore(['buyer_capability_date'], '2026-09-17T00:00:00Z', NOW),
    );
    expect(PURSUIT_TIE_BONUS).toBeGreaterThan(20);
    expect(PURSUIT_TIE_BONUS).toBeLessThan(BUYER_ORG_BONUS);
    expect(PURSUIT_TIE_BONUS + BUYER_ORG_BONUS + 20).toBeLessThan(200);
    // Named buyer outranks a same-tier pursuit at another buyer.
    expect(rankScore(['buyer_capability_date'], null, NOW, true)).toBeGreaterThan(
      rankScore(['user_pursuit', 'buyer_capability_date'], null, NOW, false),
    );
  });

  it('a title sharing one generic word is not a strong title match', () => {
    const tokens = parseLookupQuery('Navy janitorial services Norfolk').tokens;
    expect(titleCoversQuery('Custodial Services KS019', tokens)).toBe(false);
    expect(titleCoversQuery('One Acquisition Solution for Integrated Services Plus (OASIS+)', tokens)).toBe(false);
    expect(titleCoversQuery('Custodial/Janitorial Services (Norfolk, VA)', tokens)).toBe(true);
    expect(titleCoversQuery('Masan Ammo Site', ['masa'])).toBe(false);
  });

  it('a capability plus a bare place name is a buyer place without "at"', () => {
    const n = parseLookupQuery('Navy janitorial services Norfolk');
    expect(n.capability).toEqual(['janitorial']);
    expect(n.buyerGeo).toEqual(['Norfolk']);
    expect(parseLookupQuery('the bid we submitted for Cleaning Control Towers Windows').buyerGeo).toEqual([]);
  });

  it('program acronym does not match Masan as MASA', () => {
    const whyMasa = whyMatchedFor(AMD3 as never, {
      identifiers: [],
      acronyms: ['MASA'],
      capability: ['manufacturing'],
      buyerGeo: ['Indian Head'],
      buyerOrg: ['NAVY'],
      recentlyDays: 120,
      tokens: ['manufacturing'],
    }, { fromHistory: false, fromFilename: false });
    const whyMasan = whyMatchedFor(MASAN as never, {
      identifiers: [],
      acronyms: ['MASA'],
      capability: ['manufacturing'],
      buyerGeo: ['Indian Head'],
      buyerOrg: ['NAVY'],
      recentlyDays: 120,
      tokens: ['masa'],
    }, { fromHistory: false, fromFilename: false });
    expect(whyMasa).toContain('program_acronym');
    expect(whyMasan).not.toContain('program_acronym');
  });
});

describe('lookupSolicitation blinds A–G (stub corpus)', () => {
  it('A. MASA without number is MATCHED_CANDIDATE, not silently identity', async () => {
    const result = await lookupSolicitation({
      query: 'I submitted a Navy manufacturing bid at Indian Head recently. Can you find it?',
      client: makeDb() as never,
      now: NOW,
    });
    expect(result.intent).toBe('HISTORICAL');
    const masa = result.items.find((i) => i.notice_id === AMD3_ID || i.identifiers.includes(MASA_SOL));
    expect(masa).toBeTruthy();
    expect(masa!.kind).toBe('MATCHED_CANDIDATE');
    expect(masa!.title).toMatch(/MASA/);
    expect(masa!.not_biddable).toBe(true);
    expect(masa!.award_status).toBe('AWARD_NOT_ESTABLISHED');
    expect(masa!.latest_amendment).toMatch(/0003/);
    expect(masa!.status).toBe('archived');
    expect(result.items.every((i) => i.kind !== 'RESOLVED_SOLICITATION')).toBe(true);
    expect(result._meta.sow_text_used).toBe(false);
    expect(result._meta.external_api).toBe(false);
  });

  it('B. Endformers multi-version collapses to one candidate', async () => {
    const result = await lookupSolicitation({
      query: 'N00174-26-RFPREQ-M22-0011',
      client: makeDb() as never,
      now: NOW,
    });
    expect(result.intent).toBe('KNOWN_ID');
    expect(result.items).toHaveLength(1);
    expect(result.items[0].kind).toBe('RESOLVED_SOLICITATION');
    expect(result.items[0].notice_id).toBe(END_V3.notice_id);
    expect(result.items[0].version_count).toBe(3);
  });

  it('C. Archived construction N4008526R0187', async () => {
    const result = await lookupSolicitation({
      query: 'N4008526R0187',
      client: makeDb() as never,
      now: NOW,
    });
    expect(result.items[0].kind).toBe('RESOLVED_SOLICITATION');
    expect(result.items[0].not_biddable).toBe(true);
    expect(result.items[0].status).not.toBe('open');
    expect(result.items[0].award_status).toBe('AWARD_NOT_ESTABLISHED');
  });

  it('D. Archived VA IT 36C10B26Q0654', async () => {
    const result = await lookupSolicitation({
      query: '36C10B26Q0654',
      client: makeDb() as never,
      now: NOW,
    });
    expect(result.items[0].identifiers.some((id) => /36C10B26Q0654/i.test(id))).toBe(true);
    expect(result.items[0].not_biddable).toBe(true);
    expect(result.items[0].status).not.toBe('open');
  });

  it('E. OPEN CONTROL remains OPEN / not_biddable=false', async () => {
    const result = await lookupSolicitation({
      query: '70RTAC26R00000007',
      client: makeDb() as never,
      now: NOW,
    });
    expect(result.items[0].status).toBe('open');
    expect(result.items[0].not_biddable).toBe(false);
  });

  it('#3262: a pasted SAM.gov link resolves exactly like the bare notice id (KNOWN_ID, RESOLVED_SOLICITATION)', async () => {
    const bare = await lookupSolicitation({ query: OPEN_ID, client: makeDb() as never, now: NOW });
    expect(bare.intent).toBe('KNOWN_ID');
    expect(bare.items[0].kind).toBe('RESOLVED_SOLICITATION');
    for (const link of [
      `https://sam.gov/workspace/contract/opp/${OPEN_ID}/view`,
      `https://sam.gov/opp/${OPEN_ID}/view`,
      `Can you look at this one? https://sam.gov/opp/${OPEN_ID}/view.`,
    ]) {
      expect(classifySolicitationIntent(link)).toBe('KNOWN_ID');
      const r = await lookupSolicitation({ query: link, client: makeDb() as never, now: NOW });
      expect(r.intent).toBe('KNOWN_ID');
      expect(r.items).toHaveLength(1);
      expect(r.items[0].kind).toBe('RESOLVED_SOLICITATION');
      expect(r.items[0].notice_id).toBe(bare.items[0].notice_id);
    }
  });

  it('#3262: a link to a notice Mindy does not hold is an honest KNOWN_ID none_found, never a keyword match', async () => {
    const r = await lookupSolicitation({ query: 'https://sam.gov/opp/0123456789abcdef0123456789abcdef/view', client: makeDb() as never, now: NOW });
    expect(r.intent).toBe('KNOWN_ID');
    expect(r.items).toEqual([]);
  });

  it('#3279 case 1: an OLDER notice id stays that exact record and DISCLOSES the newer amendment', async () => {
    const r = await lookupSolicitation({ query: ORIG_ID, client: makeDb() as never, now: NOW });
    expect(r.intent).toBe('KNOWN_ID');
    expect(r.items).toHaveLength(1);
    const it0 = r.items[0];
    expect(it0.notice_id).toBe(ORIG_ID); // #1557: never silently swapped
    expect(it0.response_deadline?.slice(0, 10)).toBe('2026-07-21'); // the record's own deadline, unchanged
    expect(it0.newer_version?.notice_id).toBe(AMD3_ID);
    expect(it0.newer_version?.response_deadline?.slice(0, 10)).toBe('2026-08-27');
    expect(it0.newer_version?.posted_date?.slice(0, 10)).toBe('2026-07-29');
    expect(it0.version_count).toBe(2); // the family, never "1 version"
    expect(it0.newer_version_note).toMatch(/older version of this solicitation/);
    expect(it0.newer_version_note).toMatch(/2026-07-29/);
    expect(it0.newer_version_note).toMatch(/2026-08-27/);
    expect(r.host_rules.some((h) => /newer_version/.test(h))).toBe(true);
  });

  it('#3279 case 2: the same older notice as a SAM.gov link gives the same disclosure', async () => {
    for (const q of [`https://sam.gov/opp/${ORIG_ID}/view`, `https://sam.gov/workspace/contract/opp/${ORIG_ID}/view`]) {
      const r = await lookupSolicitation({ query: q, client: makeDb() as never, now: NOW });
      expect(r.items[0].notice_id).toBe(ORIG_ID);
      expect(r.items[0].newer_version?.notice_id).toBe(AMD3_ID);
      expect(r.items[0].version_count).toBe(2);
    }
  });

  it('#3279 case 3: the latest notice id, or the solicitation number, has no newer_version (unchanged)', async () => {
    const latest = await lookupSolicitation({ query: AMD3_ID, client: makeDb() as never, now: NOW });
    expect(latest.items[0].notice_id).toBe(AMD3_ID);
    expect(latest.items[0].newer_version).toBeUndefined();
    expect(latest.items[0].newer_version_note).toBeUndefined();
    const bySol = await lookupSolicitation({ query: MASA_SOL, client: makeDb() as never, now: NOW });
    expect(bySol.items[0].notice_id).toBe(AMD3_ID);
    expect(bySol.items[0].newer_version).toBeUndefined();
  });

  it('#3279 case 4: a notice with no solicitation_number is unchanged (no claim either way)', async () => {
    const lone = { ...ORIGINAL, notice_id: '33333333333333333333333333333333', solicitation_number: null };
    const r = await lookupSolicitation({ query: lone.notice_id, client: makeDb({ sam: [...CORPUS, lone] as typeof CORPUS }) as never, now: NOW });
    expect(r.items[0].notice_id).toBe(lone.notice_id);
    expect(r.items[0].newer_version).toBeUndefined();
    expect(r.items[0].version_count).toBe(1);
  });

  it('#3279: confirm_notice_id still upgrades to current truth and carries no newer_version', async () => {
    const r = await lookupSolicitation({ query: '', confirm_notice_id: ORIG_ID, client: makeDb() as never, now: NOW });
    expect(r.items[0].notice_id).toBe(AMD3_ID);
    expect(r.items[0].newer_version).toBeUndefined();
  });

  it('F. MASA vs Masan stay separate candidates', async () => {
    const result = await lookupSolicitation({
      query: 'What happened with MASA?',
      client: makeDb() as never,
      now: NOW,
    });
    const masa = result.items.filter((i) => (i.title || '').includes('(MASA)'));
    const masan = result.items.filter((i) => (i.title || '').includes('Masan'));
    expect(masa.length).toBeGreaterThan(0);
    expect(masa[0].kind).toBe('MATCHED_CANDIDATE');
    if (masan.length) {
      expect(masan[0].notice_id).not.toBe(masa[0].notice_id);
      expect(masan[0].identifiers.some((id) => id === MASA_SOL)).toBe(false);
    }
  });

  it('G. authenticated caller history ranks ahead of public corpus; other caller isolated', async () => {
    const db = makeDb({
      pipeline: [
        { user_email: CALLER_A, notice_id: ORIG_ID, title: 'Manufacturing ', agency: null },
      ],
      docs: [
        { user_email: CALLER_A, notice_id: ORIG_ID, filename: 'MASA_N0017426R1003.pdf' },
      ],
    });
    const a = await lookupSolicitation({
      query: 'I submitted a Navy manufacturing bid at Indian Head recently. Can you find it?',
      userEmail: CALLER_A,
      client: db as never,
      now: NOW,
    });
    expect(a.items[0].why_matched).toContain('user_pursuit');
    expect(a.items[0].notice_id).toBe(AMD3_ID);
    expect(JSON.stringify(a)).not.toMatch(/@example\.test/i);

    const b = await lookupSolicitation({
      query: 'I submitted a Navy manufacturing bid at Indian Head recently. Can you find it?',
      userEmail: CALLER_B,
      client: db as never,
      now: NOW,
    });
    expect(b.items[0].why_matched).not.toContain('user_pursuit');
    expect(b._meta.history_matches).toBe(0);
  });

  it('confirm upgrades MATCHED_CANDIDATE to RESOLVED current truth', async () => {
    const result = await lookupSolicitation({
      query: 'yes that is the one',
      confirm_notice_id: ORIG_ID,
      client: makeDb() as never,
      now: NOW,
    });
    expect(result.items[0].kind).toBe('RESOLVED_SOLICITATION');
    expect(result.items[0].notice_id).toBe(AMD3_ID);
    expect(result.items[0].latest_amendment).toMatch(/0003/);
    expect(result.items[0].contact?.name).toBe('Diane Hicks');
    expect(result.items[0].identifiers.some((id) => /N0017426R1003/i.test(id))).toBe(true);
  });
});

describe('caller pursuits never inject non-matching records (2026-10-02 repro)', () => {
  const NAVY_NORFOLK_JAN = masaRow({
    notice_id: '33333333333333333333333333333333',
    solicitation_number: 'N3220526Q0101',
    title: 'Custodial/Janitorial Services (Norfolk, VA)',
    agency_hierarchy: 'DEPT OF DEFENSE.DEPT OF THE NAVY.NAVFAC.NAVFAC MID-ATLANTIC',
    office_address: { city: 'Norfolk', state: 'VA' },
    posted_date: '2026-07-14T00:00:00+00:00',
    description: 'Janitorial services Norfolk',
    points_of_contact: [],
  });
  const USCG_BRAKES = masaRow({
    notice_id: '44444444444444444444444444444444',
    solicitation_number: '70Z03826QB0001',
    title: 'HC-130J Aircraft Brake Assembly Overhaul Services',
    agency_hierarchy: 'HOMELAND SECURITY.US COAST GUARD',
    office_address: { city: 'Elizabeth City', state: 'NC' },
    posted_date: '2026-09-15T00:00:00+00:00',
    description: 'Brake overhaul',
    points_of_contact: [],
  });
  const EMBASSY_AE = masaRow({
    notice_id: '55555555555555555555555555555555',
    solicitation_number: '19AQMM26R0001',
    title: 'Architect-Engineer Services for Embassy Design',
    agency_hierarchy: 'STATE, DEPARTMENT OF.OBO',
    office_address: { city: 'Arlington', state: 'VA' },
    posted_date: '2026-09-16T00:00:00+00:00',
    description: 'A/E services',
    points_of_contact: [],
  });
  const CUSTODIAL_KS = masaRow({
    notice_id: '66666666666666666666666666666666',
    solicitation_number: 'W9128F26Q0019',
    title: 'Custodial Services KS019',
    agency_hierarchy: 'DEPT OF DEFENSE.DEPT OF THE ARMY',
    office_address: { city: 'Topeka', state: 'KS' },
    posted_date: '2026-09-17T00:00:00+00:00',
    description: 'Custodial',
    points_of_contact: [],
  });
  const PURSUED_NORFOLK_JAN = masaRow({
    notice_id: '77777777777777777777777777777777',
    solicitation_number: 'N4008526Q0777',
    title: 'Janitorial Services Norfolk Naval Shipyard',
    agency_hierarchy: 'DEPT OF DEFENSE.DEPT OF THE NAVY.NAVFAC.NAVFAC MID-ATLANTIC',
    office_address: { city: 'Norfolk', state: 'VA' },
    posted_date: '2025-11-01T00:00:00+00:00',
    description: 'Janitorial',
    points_of_contact: [],
  });
  const CCT_WINDOWS = masaRow({
    notice_id: '88888888888888888888888888888888',
    solicitation_number: 'FA462026Q0042',
    title: "Cleaning Control Towers' Windows",
    agency_hierarchy: 'DEPT OF DEFENSE.DEPT OF THE AIR FORCE',
    office_address: { city: 'Fairchild', state: 'WA' },
    posted_date: '2026-06-01T00:00:00+00:00',
    description: 'Window cleaning',
    points_of_contact: [],
  });
  const BLDG_WINDOWS = masaRow({
    notice_id: '99999999999999999999999999999999',
    solicitation_number: 'W912DY26R0066',
    title: 'BLDG 66 Windows Replacement',
    agency_hierarchy: 'DEPT OF DEFENSE.DEPT OF THE ARMY',
    office_address: { city: 'Huntsville', state: 'AL' },
    posted_date: '2026-09-10T00:00:00+00:00',
    description: 'Windows',
    points_of_contact: [],
  });
  const SAM = [
    ...CORPUS, NAVY_NORFOLK_JAN, USCG_BRAKES, EMBASSY_AE, CUSTODIAL_KS, PURSUED_NORFOLK_JAN, CCT_WINDOWS, BLDG_WINDOWS,
  ];
  const unrelated = [USCG_BRAKES, EMBASSY_AE, CUSTODIAL_KS, CCT_WINDOWS, BLDG_WINDOWS];
  const pipe = (rows: Array<{ notice_id: string; title: string }>) =>
    rows.map((r) => ({ user_email: CALLER_A, notice_id: r.notice_id, title: r.title, agency: 'DEPT OF DEFENSE' }));

  it('a: non-matching pursuits do not appear for a query they do not match', async () => {
    const db = makeDb({
      sam: SAM as never,
      pipeline: pipe(unrelated),
      docs: [{ user_email: CALLER_A, notice_id: USCG_BRAKES.notice_id, filename: 'Services_Capability_Statement.pdf' }],
    });
    const r = await lookupSolicitation({
      query: 'Navy janitorial services Norfolk',
      userEmail: CALLER_A,
      client: db as never,
      now: NOW,
    });
    const ids = r.items.map((i) => i.notice_id);
    for (const u of unrelated) expect(ids).not.toContain(u.notice_id);
    expect(r.items.some((i) => i.why_matched.includes('user_pursuit'))).toBe(false);
    expect(r.items[0]?.notice_id).toBe(NAVY_NORFOLK_JAN.notice_id);
    expect(r.items[0]?.kind).toBe('MATCHED_CANDIDATE');
    expect(r.items[0]?.provenance).toBe('sam_opportunities');
  });

  it('b: a matching pursuit still surfaces and wins the tie, attributed to the caller', async () => {
    const db = makeDb({
      sam: SAM as never,
      pipeline: pipe([...unrelated, PURSUED_NORFOLK_JAN]),
    });
    const r = await lookupSolicitation({
      query: 'Navy janitorial services Norfolk',
      userEmail: CALLER_A,
      client: db as never,
      now: NOW,
    });
    expect(r.items[0]?.notice_id).toBe(PURSUED_NORFOLK_JAN.notice_id);
    expect(r.items[0]?.why_matched).toEqual(expect.arrayContaining(['user_pursuit', 'buyer_capability_date']));
    expect(r.items[0]?.provenance).toBe('user_pipeline+sam_opportunities');
    expect(r.items.map((i) => i.notice_id)).toContain(NAVY_NORFOLK_JAN.notice_id);
    for (const u of unrelated) expect(r.items.map((i) => i.notice_id)).not.toContain(u.notice_id);
    expect(r.items.every((i) => i.kind === 'MATCHED_CANDIDATE')).toBe(true);
  });

  it('b2: "the bid we submitted for <title>" still finds that pursuit, and only it', async () => {
    const db = makeDb({ sam: SAM as never, pipeline: pipe(unrelated) });
    const r = await lookupSolicitation({
      query: 'the bid we submitted for Cleaning Control Towers Windows',
      userEmail: CALLER_A,
      client: db as never,
      now: NOW,
    });
    expect(r.intent).toBe('HISTORICAL');
    expect(r.items.map((i) => i.notice_id)).toEqual([CCT_WINDOWS.notice_id]);
    expect(r.items[0].why_matched).toEqual(expect.arrayContaining(['user_pursuit', 'strong_title']));
  });

  it('c: a known identifier still resolves to one RESOLVED_SOLICITATION for a caller with pursuits', async () => {
    const db = makeDb({ sam: SAM as never, pipeline: pipe(unrelated) });
    const r = await lookupSolicitation({
      query: 'N4008526R0187',
      userEmail: CALLER_A,
      client: db as never,
      now: NOW,
    });
    expect(r.items).toHaveLength(1);
    expect(r.items[0].kind).toBe('RESOLVED_SOLICITATION');
    expect(r.items[0].notice_id).toBe(CONSTRUCTION.notice_id);
  });
});

describe('lookup tool contract', () => {
  it('is a 5-credit scan tool, not FIND', () => {
    expect(isMcpTool('lookup_solicitation')).toBe(true);
    expect(creditsFor('lookup_solicitation')).toBe(5);
    expect(TOOL_CREDITS.lookup_solicitation).toBe(5);
    expect(TOOL_CREDITS.find_opportunities).toBe(10);
    expect(listMcpTools().map((t) => (t.function as { name: string }).name)).toContain('lookup_solicitation');
    const def = listMcpTools().find((t) => (t.function as { name: string }).name === 'lookup_solicitation') as {
      function: { parameters: { properties: Record<string, unknown> } };
    };
    expect(def.function.parameters.properties.email).toBeUndefined();
  });

  it('does not invent awards in handoff', () => {
    const item: LookupItem = {
      kind: 'RESOLVED_SOLICITATION',
      title: MASA_TITLE,
      identifiers: [MASA_SOL],
      status: 'archived',
      award_status: 'AWARD_NOT_ESTABLISHED',
      latest_amendment: 'Amendment 0003',
      response_deadline: AMD3.response_deadline,
      posted_date: AMD3.posted_date,
      archive_date: AMD3.archive_date,
      buyer: 'NSWC INDIAN HEAD DIVISION',
      office_dodaac: 'N00174',
      naics: '332710',
      psc: '1377',
      contact: { name: 'Diane Hicks', email: 'diane.hicks@navy.mil', phone: null },
      notice_id: AMD3_ID,
      why_matched: ['program_acronym'],
      provenance: 'sam_opportunities',
      not_biddable: true,
      version_count: 4,
      deadline_conflict: false,
      deadline_conflict_reasons: [],
      lot_deadlines: [],
    };
    const prompt = pickHandoff([item], false);
    expect(prompt).toMatch(/award isn't in Mindy yet/i);
    expect(prompt).not.toMatch(/debrief/i);
  });

  // Reviewer B on #3607: an unconfirmed active notice is not "awaiting an award".
  describe('handoff for a not-biddable item that has not ended', () => {
    const closedItem = (extra: Partial<LookupItem>): LookupItem => ({
      kind: 'RESOLVED_SOLICITATION', title: MASA_TITLE, identifiers: [MASA_SOL], status: 'closed', award_status: 'AWARD_NOT_ESTABLISHED',
      latest_amendment: null, response_deadline: null, posted_date: null, archive_date: null, buyer: null, office_dodaac: null,
      naics: null, psc: null, contact: null, notice_id: AMD3_ID, why_matched: ['exact_identifier'], provenance: 'sam_opportunities',
      not_biddable: true, version_count: 1, deadline_conflict: false, deadline_conflict_reasons: [], lot_deadlines: [], ...extra,
    });
    it('unknown status (text unreadable) asks to confirm, never says an award is pending', () => {
      const prompt = pickHandoff([closedItem({ status: 'unknown', notice_text_unavailable: true })], false)!;
      expect(prompt).toMatch(/couldn't confirm this notice is still open/i);
      expect(prompt).not.toMatch(/award/i);
    });
    it('a notice its own text withdrew has no award coming', () => {
      const prompt = pickHandoff([closedItem({ notice_text: { withdrawn: true, restricted: false, findings: [], note: 'n' } })], false);
      expect(prompt ?? '').not.toMatch(/award/i);
    });
    it('a closed or archived notice still asks about the award', () => {
      expect(pickHandoff([closedItem({ status: 'closed' })], false)).toMatch(/award isn't in Mindy yet/i);
      expect(pickHandoff([closedItem({ status: 'archived' })], false)).toMatch(/award isn't in Mindy yet/i);
    });
    it('the host rules say unknown + not_biddable is unconfirmed, not closed', async () => {
      const result = await lookupSolicitation({ query: '70RTAC26R00000007', client: makeDb() as never, now: NOW });
      expect(result.host_rules.join('\n')).toMatch(/unconfirmed, not closed/);
    });
  });
});

// Regression case notice-body-overrides-status (2026-12-22). Real notice text, frozen in the fixture.
describe('lookup_solicitation: the latest notice text overrides its dates', () => {
  const NOW_DEC = new Date('2026-12-20T12:00:00Z');
  const rowFor = (c: (typeof noticeTextCases)[number], extra: Record<string, unknown> = {}) => masaRow({
    notice_id: c.notice_id,
    solicitation_number: c.solicitation_number,
    title: c.case,
    notice_type: c.notice_type,
    active: c.active,
    response_deadline: c.response_deadline,
    archive_date: c.archive_date,
    posted_date: '2026-12-11T00:00:00+00:00',
    description: c.description,
    ...extra,
  });

  for (const c of noticeTextCases) {
    it(`${c.case}: never open and biddable, with the notice's own words`, async () => {
      // An older version with ordinary text: the latest version's text must win.
      const older = rowFor(c, { notice_id: `old${c.notice_id}`.slice(0, 32), posted_date: '2026-10-01T00:00:00+00:00', description: 'Request for proposals.' });
      const result = await lookupSolicitation({ query: c.solicitation_number, client: makeDb({ sam: [older, rowFor(c)] as never }) as never, now: NOW_DEC });
      const item = result.items[0];
      expect(item.notice_id).toBe(c.notice_id);
      expect(item.not_biddable).toBe(true);
      if (c.expect.withdrawn) expect(item.status).toBe('closed');
      expect(item.notice_text).toBeDefined();
      for (const f of item.notice_text!.findings) expect(c.description).toContain(f.quote);
      expect(result.host_rules.some((r) => r.includes('notice_text'))).toBe(true);
    });
  }

  it('an OLDER version looked up by its UUID is not biddable when the newer version withdraws the solicitation', async () => {
    const c = noticeTextCases.find((x) => x.case === 'FA251827RCNECTS')!;
    const oldId = 'abcdefabcdefabcdefabcdefabcdef12';
    const older = rowFor(c, { notice_id: oldId, posted_date: '2026-10-01T00:00:00+00:00', description: 'Request for proposals for CNECTS.' });
    const result = await lookupSolicitation({ query: oldId, client: makeDb({ sam: [older, rowFor(c)] as never }) as never, now: NOW_DEC });
    const item = result.items[0];
    expect(item.notice_id).toBe(oldId); // #1557: the exact record stays the record
    expect(item.newer_version?.notice_id).toBe(c.notice_id);
    expect(item.not_biddable).toBe(true);
    expect(item.status).toBe('closed');
    expect(item.notice_text?.note).toContain(c.notice_id);
    expect(item.notice_text?.findings[0].quote).toBe('This posting is no long valid.');
  });

  // Codex on #3607: the newest version's text replaces the older record's in full, not only when it is adverse.
  it('an OLDER restricted version looked up by its UUID is lifted when the newer version is unrestricted', async () => {
    const c = noticeTextCases.find((x) => x.case === '1240BG27Q0004')!;
    const oldId = 'abcdefabcdefabcdefabcdefabcdef34';
    const older = rowFor(c, { notice_id: oldId, posted_date: '2026-10-01T00:00:00+00:00' });
    const newer = rowFor(c, { description: 'Request for quotes for weed thinning. Full and open competition.' });
    const result = await lookupSolicitation({ query: oldId, client: makeDb({ sam: [older, newer] as never }) as never, now: NOW_DEC });
    const item = result.items[0];
    expect(item.notice_id).toBe(oldId);
    expect(item.newer_version?.notice_id).toBe(c.notice_id);
    expect(item.notice_text).toBeUndefined();
    expect(item.not_biddable).toBe(item.status !== 'open');
  });

  // Codex round 9 on #3607: a failed family read is "not checked", never "no newer version".
  it('an exact UUID whose family read fails is unknown and not biddable, and says so', async () => {
    const c = noticeTextCases.find((x) => x.case === 'FA251827RCNECTS')!;
    const id = 'abcdefabcdefabcdefabcdefabcdef78';
    const row = rowFor(c, { notice_id: id, description: 'Request for proposals for CNECTS.', response_deadline: '2027-02-01T18:00:00+00:00', active: true });
    const result = await lookupSolicitation({ query: id, client: makeDb({ sam: [row] as never, failFamilyRead: true }) as never, now: NOW_DEC });
    const item = result.items[0];
    expect(item.notice_id).toBe(id);
    expect(item.status).toBe('unknown');
    expect(item.not_biddable).toBe(true);
    expect(item.latest_version_unchecked).toBe(true);
    // Codex round 10: the pinned record's own restriction is not presented as the latest version's.
    const bpaRow = { ...row, description: 'Only current BPA holders may submit quotes.' };
    const bpa = (await lookupSolicitation({ query: id, client: makeDb({ sam: [bpaRow] as never, failFamilyRead: true }) as never, now: NOW_DEC })).items[0];
    expect(bpa.status).toBe('unknown');
    expect(bpa.not_biddable).toBe(true);
    expect(bpa.notice_text).toBeUndefined();
    expect(bpa.notice_text_unavailable).toBe(true);
    // Control: the same record with a working family read is open.
    const ok = (await lookupSolicitation({ query: id, client: makeDb({ sam: [row] as never }) as never, now: NOW_DEC })).items[0];
    expect(ok.status).toBe('open');
    expect(ok.latest_version_unchecked).toBeUndefined();
  });

  // Codex on #3607 round 2: unreadable text never reads as open.
  it('a notice whose latest text cannot be read is unknown, never open and biddable', async () => {
    const c = noticeTextCases.find((x) => x.case === 'FA251827RCNECTS')!;
    const result = await lookupSolicitation({ query: c.solicitation_number, client: makeDb({ sam: [rowFor(c, { description: null })] as never }) as never, now: NOW_DEC });
    const item = result.items[0];
    expect(item.status).toBe('unknown');
    expect(item.not_biddable).toBe(true);
    expect(item.notice_text_unavailable).toBe(true);
  });

  // Reviewer B on #3607 (c060ff46): the newest version's text replaces the older record's reading, in BOTH directions.
  it('an OLDER readable open version is unknown, not biddable, when the newer version has no readable text', async () => {
    const c = noticeTextCases.find((x) => x.case === 'FA251827RCNECTS')!;
    for (const description of [null, 'https://api.sam.gov/prod/opportunities/v1/noticedesc?noticeid=abc']) {
      const oldId = 'abcdefabcdefabcdefabcdefabcdef56';
      const older = rowFor(c, { notice_id: oldId, posted_date: '2026-10-01T00:00:00+00:00', description: 'Request for proposals for CNECTS.' });
      const newer = rowFor(c, { description });
      const result = await lookupSolicitation({ query: oldId, client: makeDb({ sam: [older, newer] as never }) as never, now: NOW_DEC });
      const item = result.items[0];
      expect(item.notice_id).toBe(oldId);
      expect(item.newer_version?.notice_id).toBe(c.notice_id);
      expect(item.status).toBe('unknown');
      expect(item.not_biddable).toBe(true);
      expect(item.notice_text_unavailable).toBe(true);
      expect(item.notice_text).toBeUndefined();
    }
  });

  it('an OLDER unreadable version is open and biddable when the newer version is readable and ordinary', async () => {
    const c = noticeTextCases.find((x) => x.case === '1240BG27Q0004')!;
    const oldId = 'abcdefabcdefabcdefabcdefabcdef78';
    const older = rowFor(c, { notice_id: oldId, posted_date: '2026-10-01T00:00:00+00:00', description: null });
    const newer = rowFor(c, { description: 'Request for quotes for weed thinning. Full and open competition.' });
    const result = await lookupSolicitation({ query: oldId, client: makeDb({ sam: [older, newer] as never }) as never, now: NOW_DEC });
    const item = result.items[0];
    expect(item.notice_id).toBe(oldId);
    expect(item.newer_version?.notice_id).toBe(c.notice_id);
    const dateStatus = deriveSolicitationStatus(older as never, NOW_DEC);
    expect(dateStatus).toBe('open');
    expect(item.status).toBe('open');
    expect(item.not_biddable).toBe(false);
    expect(item.notice_text_unavailable).toBeUndefined();
    expect(item.notice_text).toBeUndefined();
  });

  it('the open control with ordinary text stays open', async () => {
    const result = await lookupSolicitation({ query: '70RTAC26R00000007', client: makeDb() as never, now: NOW });
    expect(result.items[0].status).toBe('open');
    expect(result.items[0].not_biddable).toBe(false);
    expect(result.items[0].notice_text).toBeUndefined();
  });
});
