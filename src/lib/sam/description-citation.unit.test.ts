/**
 * A solicitation identifier that a notice merely CITES must not resolve as that notice's identity.
 *
 * Production repro (read-only, 2026-12-13): lookup_solicitation "DECAWTO2026" returned RESOLVED_SOLICITATION
 * "HQ Maintenance Services" (HQC01026QE022), and get_solicitation_documents("DECAWTO2026") returned its 14
 * attachments. DECAWTO2026 is a separate DeCA notice (the OCONUS Europe 2026 WTO/FTA yearly acquisition strategy).
 * Two unrelated DeCA presolicitations cite it in the same boilerplate sentence (text below is from SAM.gov):
 *   "World Trade Organization Government Procurement Agreement (WTO GPA) Items: Not applicable but this yearly
 *    acquisition strategy and WTO posting notice previously provided by Notice ID DECAWTO2026."
 *
 * The #1560 MASA canary must keep resolving: "Request for Proposal (RFP) N0017426R1003 is hereby issued" is the
 * notice naming ITSELF.
 */
import { describe, expect, it } from 'vitest';
import { lookupSolicitation } from '@/lib/sam/lookup-solicitation';

const NOW = new Date('2026-12-13T18:00:00.000Z');

const WTO_CITATION =
  'World Trade Organization Government Procurement Agreement (WTO GPA) Items: Not applicable but this yearly ' +
  'acquisition strategy and WTO posting notice previously provided by Notice ID DECAWTO2026. Technical Data: ' +
  'Draft Requirements are provided.';

function samRow(p: Record<string, unknown> & { notice_id: string; solicitation_number: string }) {
  return {
    title: null,
    department: 'DEPT OF DEFENSE',
    sub_tier: 'DEFENSE COMMISSARY AGENCY (DECA)',
    office: 'DEFENSE COMMISSARY AGENCY- EUR AREA',
    naics_code: '238990',
    psc_code: 'Z1JZ',
    set_aside_description: null,
    notice_type: 'Presolicitation',
    posted_date: null,
    response_deadline: null,
    archive_date: '2026-10-01T00:00:00+00:00',
    active: false,
    description: null,
    ui_link: null,
    agency_hierarchy: 'DEPT OF DEFENSE.DEFENSE COMMISSARY AGENCY (DECA).DEFENSE COMMISSARY AGENCY- EUR AREA',
    office_address: null,
    points_of_contact: [],
    ...p,
  };
}

// HQ Maintenance: the presolicitation cites DECAWTO2026; the later combined synopsis does not.
const HQ_PRESOL = samRow({
  notice_id: 'd9d0d2daee294938b347e7c2bee0dea3',
  solicitation_number: 'HQC01026QE022',
  title: 'HQ Maintenance Services',
  posted_date: '2026-08-04T00:00:00+00:00',
  description: `Preventive, unscheduled and emergency maintenance for DeCA Vogelweh HQ. ${WTO_CITATION}`,
});
const HQ_COMBINED = samRow({
  notice_id: '3186bcea31ad46b684256aa4865b6f5d',
  solicitation_number: 'HQC01026QE022',
  title: 'HQ Maintenance Services',
  notice_type: 'Combined Synopsis/Solicitation',
  posted_date: '2026-08-25T00:00:00+00:00',
  response_deadline: '2026-08-26T15:00:00+00:00',
  description: 'Combined Synopsis Update 3: Questions and Answers added. Vogelweh Headquarters in Germany.',
});
// A different solicitation that cites the same notice.
const SPANGDAHLEM = samRow({
  notice_id: 'efd38b9ecf4749848b515e42a2fa29fd',
  solicitation_number: 'HQC01026QE016',
  title: 'Spangdahlem Total Maintenance',
  posted_date: '2026-06-25T00:00:00+00:00',
  description: `Total maintenance, Spangdahlem commissary. ${WTO_CITATION}`,
});

const MASA_SOL = 'N0017425RFPREQIHDMDept0002';
const MASA_AMD3 = samRow({
  notice_id: 'f1aa309fa39040a4929d90a7d88fd091',
  solicitation_number: MASA_SOL,
  title: 'Manufacturing & Services Acquisition (MASA) Manufacturing Support',
  notice_type: 'Solicitation',
  posted_date: '2026-07-29T00:00:00+00:00',
  response_deadline: '2026-08-27T19:00:00+00:00',
  description:
    'Amendment 0003, extending the solicitation response/closing date.\n\nRequest for Proposal (RFP) N0017426R1003 is hereby issued as of 17 June 2026.',
});
const MASA_ORIG = samRow({
  notice_id: 'ce85c48dc296497eb902a0a73ac45680',
  solicitation_number: MASA_SOL,
  title: 'Manufacturing & Services Acquisition (MASA) Manufacturing Support',
  notice_type: 'Solicitation',
  posted_date: '2026-06-17T00:00:00+00:00',
  response_deadline: '2026-07-21T19:00:00+00:00',
  description: 'Request for Proposal (RFP) N0017426R1003 is hereby issued as of 17 June 2026.',
});

const CORPUS = [HQ_PRESOL, HQ_COMBINED, SPANGDAHLEM, MASA_AMD3, MASA_ORIG];

function contains(value: unknown, needle: string): boolean {
  return String(value ?? '').toLowerCase().includes(needle.toLowerCase());
}

/** Minimal PostgREST stand-in: only the calls the resolver and lookup make. */
function makeDb(sam: Record<string, unknown>[] = CORPUS) {
  const tables: Record<string, Record<string, unknown>[]> = {
    sam_opportunities: sam,
    user_pipeline: [],
    pursuit_documents: [],
    user_saved_opportunities: [],
  };
  return {
    from(table: string) {
      let rows = [...(tables[table] || [])];
      const self: Record<string, (...a: never[]) => unknown> = {};
      const chain = () => self;
      self.select = chain;
      self.order = chain;
      self.limit = chain;
      self.eq = ((col: string, val: unknown) => {
        rows = rows.filter((r) => String(r[col] ?? '') === String(val));
        return self;
      }) as never;
      self.in = ((col: string, vals: unknown[]) => {
        const set = new Set(vals.map(String));
        rows = rows.filter((r) => set.has(String(r[col] ?? '')));
        return self;
      }) as never;
      self.ilike = ((col: string, pat: string) => {
        const needle = pat.replace(/^%/, '').replace(/%$/, '').replace(/\\/g, '').trim();
        rows = rows.filter((r) =>
          pat.startsWith('%') || pat.endsWith('%')
            ? contains(r[col], needle)
            : String(r[col] ?? '').toLowerCase() === pat.toLowerCase());
        return self;
      }) as never;
      self.or = ((expr: string) => {
        const needles = [...expr.matchAll(/%([^%]+)%/g)].map((m) => m[1].replace(/\\/g, ''));
        rows = rows.filter((r) => needles.some((n) =>
          contains(`${r.title} ${r.description} ${r.agency_hierarchy} ${r.sub_tier}`, n)));
        return self;
      }) as never;
      self.textSearch = ((_col: string, token: string) => {
        rows = rows.filter((r) => contains(r.title, token) || contains(r.description, token));
        return self;
      }) as never;
      self.maybeSingle = (() => Promise.resolve({ data: rows[0] ?? null, error: null })) as never;
      self.then = ((resolve: (v: unknown) => unknown, reject?: (e: unknown) => unknown) =>
        Promise.resolve({ data: rows, error: null }).then(resolve, reject)) as never;
      return self;
    },
  };
}

describe('a cited identifier is not the citing notice\'s identity', () => {
  // KNOWN BUG on main: it.fails passes while the bug exists. The fix PR flips these two to it().
  it.fails('DECAWTO2026 does not resolve as HQ Maintenance (or any notice that only mentions it)', async () => {
    const result = await lookupSolicitation({ query: 'DECAWTO2026', client: makeDb() as never, now: NOW });
    expect(result.items.every((i) => i.kind !== 'RESOLVED_SOLICITATION')).toBe(true);
    for (const item of result.items) {
      expect(item.why_matched).not.toContain('exact_identifier');
      expect(item.why_matched).toContain('description_mention');
      // The cited token is not this notice's identifier.
      expect(item.identifiers.map((s) => s.toUpperCase())).not.toContain('DECAWTO2026');
    }
  });

  it.fails('two solicitations that both cite the token stay separate, never one merged family', async () => {
    const result = await lookupSolicitation({ query: 'DECAWTO2026', client: makeDb() as never, now: NOW });
    const sols = new Set(result.items.map((i) => i.identifiers.find((s) => /^HQC010/.test(s))));
    // Either no candidates, or one per solicitation number — never HQ + Spangdahlem counted as 11 "versions".
    if (result.items.length) expect(sols.size).toBe(result.items.length);
    for (const item of result.items) {
      expect(item.version_count).toBeLessThanOrEqual(2);
    }
  });

  it('#1560 MASA canary: an RFP number the notice issues under its own name still resolves', async () => {
    const result = await lookupSolicitation({ query: 'N0017426R1003', client: makeDb() as never, now: NOW });
    expect(result.items).toHaveLength(1);
    expect(result.items[0].kind).toBe('RESOLVED_SOLICITATION');
    expect(result.items[0].notice_id).toBe(MASA_AMD3.notice_id);
    expect(result.items[0].identifiers).toContain('N0017426R1003');
    expect(result.items[0].version_count).toBe(2);
  });
});
