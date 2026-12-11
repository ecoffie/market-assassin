/**
 * Regression tests for #3182 — DOE M&O national-lab contractor buyers must be labeled as
 * "M&O contractor procurement" (contractor-operated, not federal contracting officers),
 * shared DOE site domains (@srs.gov, @hanford.gov) must not misclassify federal DOE staff,
 * and federal DOE staff past the initial limit*4 recency slice must still surface ahead of M&O buyers.
 */
import { describe, it, expect, vi, beforeEach, beforeAll, afterAll } from 'vitest';

const queryRows = vi.hoisted(() => ({ data: [] as Array<Record<string, unknown>>, count: 0 }));

function ilikeMatch(val: string, pattern: string): boolean {
  const re = new RegExp(`^${pattern.replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/%/g, '.*')}$`, 'i');
  return re.test(val);
}

function splitTopLevel(expr: string): string[] {
  const out: string[] = [];
  let depth = 0;
  let cur = '';
  for (const ch of expr) {
    if (ch === '(') depth++;
    else if (ch === ')') depth--;
    if (ch === ',' && depth === 0) {
      out.push(cur);
      cur = '';
    } else {
      cur += ch;
    }
  }
  if (cur) out.push(cur);
  return out;
}

function evalAtom(row: Record<string, unknown>, atom: string): boolean {
  const s = atom.trim();
  if (s.startsWith('and(') && s.endsWith(')')) return splitTopLevel(s.slice(4, -1)).every((p) => evalAtom(row, p));
  if (s.startsWith('or(') && s.endsWith(')')) return splitTopLevel(s.slice(3, -1)).some((p) => evalAtom(row, p));
  const mNull = /^([^.]+)\.is\.null$/i.exec(s);
  if (mNull) return row[mNull[1]] == null;
  const mNotIlike = /^([^.]+)\.not\.ilike\.(.+)$/i.exec(s);
  if (mNotIlike) {
    const v = row[mNotIlike[1]];
    return v != null && !ilikeMatch(String(v), mNotIlike[2]);
  }
  const mIlike = /^([^.]+)\.ilike\.(.+)$/i.exec(s);
  if (mIlike) {
    const v = row[mIlike[1]];
    return v != null && ilikeMatch(String(v), mIlike[2]);
  }
  return true;
}

vi.mock('@supabase/supabase-js', () => ({
  createClient: () => {
    const chain = (): Record<string, unknown> => {
      const filters: Array<(r: Record<string, unknown>) => boolean> = [];
      let sliceRange: [number, number] | null = null;
      const b: Record<string, unknown> = {};
      for (const m of ['from', 'select', 'eq', 'ilike', 'order', 'neq', 'is', 'in', 'limit']) {
        b[m] = () => b;
      }
      b.not = (col: string, op: string, val: string) => {
        if (op === 'ilike') filters.push((r) => r[col] != null && !ilikeMatch(String(r[col]), val));
        return b;
      };
      b.or = (expr: string) => {
        const parts = splitTopLevel(expr);
        filters.push((r) => parts.some((p) => evalAtom(r, p)));
        return b;
      };
      b.range = (from: number, to: number) => {
        sliceRange = [from, to];
        return b;
      };
      b.then = (resolve: (v: unknown) => unknown) => {
        let rows = queryRows.data.filter((r) => filters.every((fn) => fn(r)));
        const count = queryRows.count || rows.length;
        if (sliceRange) rows = rows.slice(sliceRange[0], sliceRange[1] + 1);
        return resolve({ data: rows, count, error: null });
      };
      return b;
    };
    return chain();
  },
}));

vi.mock('@/lib/gov-contacts/dodaac-directory', () => ({
  loadDodaacNames: async () => new Map(),
  dodaacCodesForAgency: async () => [],
}));

vi.mock('@/lib/utils/command-info', () => ({
  osbpContactForAgency: () => ({
    reason: 'established',
    contact: {
      director: 'DOE OSDBU Director',
      email: 'smallbusiness@hq.doe.gov',
      phone: '202-586-7377',
      name: 'Office of Small and Disadvantaged Business Utilization',
      directorVerified: '2026-10',
      emailVerified: '2026-10',
    },
  }),
}));

import { queryFederalContacts } from './contact-roster';
import { classifyDoeBuyerAffiliation, nonMoAndSharedDomainOrExpr, sharedSiteDomainOrExpr, unambiguousMoDomainOrExpr } from './mo-contractor';
import { searchFederalContacts } from '@/mcp/tools/federal-contacts';

const prevUrl = process.env.NEXT_PUBLIC_SUPABASE_URL;
const prevKey = process.env.SUPABASE_SERVICE_ROLE_KEY;

beforeAll(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date('2026-12-10T15:00:00Z'));
  process.env.NEXT_PUBLIC_SUPABASE_URL = 'https://example.supabase.co';
  process.env.SUPABASE_SERVICE_ROLE_KEY = 'test-key';
});

afterAll(() => {
  vi.useRealTimers();
  if (prevUrl === undefined) delete process.env.NEXT_PUBLIC_SUPABASE_URL; else process.env.NEXT_PUBLIC_SUPABASE_URL = prevUrl;
  if (prevKey === undefined) delete process.env.SUPABASE_SERVICE_ROLE_KEY; else process.env.SUPABASE_SERVICE_ROLE_KEY = prevKey;
});

beforeEach(() => {
  queryRows.data = [];
  queryRows.count = 0;
});

const mkRow = (
  id: string,
  name: string,
  email: string | null,
  title = 'Contracting Officer',
  posted = '2026-12-08',
  extra: Record<string, unknown> = {},
) => ({
  id,
  contact_fullname: name,
  contact_title: title,
  contact_email: email,
  contact_phone: '555-0100',
  department_ind_agency: 'ENERGY, DEPARTMENT OF',
  office: 'DOE Office',
  sub_tier: 'ENERGY, DEPARTMENT OF',
  role_category: 'contracting',
  solicitation_number: `89243027Q${id}`,
  posted_date: posted,
  ...extra,
});

const UNAMBIGUOUS_MO_DOMAINS = [
  'ornl.gov',
  'lbl.gov',
  'y12nsc.doe.gov',
  'fnal.gov',
  'rl.gov',
  'slac.stanford.edu',
  'inl.gov',
  'lanl.gov',
  'bnl.gov',
  'nlr.gov',
];

const FEDERAL_DOE_DOMAINS = ['netl.doe.gov', 'wapa.gov', 'sepa.doe.gov', 'hq.doe.gov'];

describe('#3182 DOE M&O contractor procurement contacts', () => {
  it('labels unambiguous DOE M&O lab buyers as "M&O contractor procurement" and keeps federal DOE staff as federal buyers', async () => {
    const moRows = UNAMBIGUOUS_MO_DOMAINS.map((d, i) => mkRow(`MO${i}`, `Lab Buyer ${i}`, `buyer${i}@${d}`, 'Primary Contact', '2026-12-09'));
    const fedRows = FEDERAL_DOE_DOMAINS.map((d, i) => mkRow(`FED${i}`, `Federal Officer ${i}`, `officer${i}@${d}`, 'Contracting Officer', '2026-12-01'));
    queryRows.data = [...moRows, ...fedRows];
    queryRows.count = queryRows.data.length;

    const res = await queryFederalContacts({ agency: 'Department of Energy', limit: 25 });

    for (const d of UNAMBIGUOUS_MO_DOMAINS) {
      const c = res.contacts.find((x) => x.contact_email?.endsWith(`@${d}`));
      expect(c, `expected contact for ${d}`).toBeDefined();
      expect(c!.role_category_label).toBe('M&O contractor procurement');
      expect(c!.buyer_type).toBe('mo_contractor');
      expect(c!.buyer_type_note).toMatch(/contractor-operated|M&O/i);
    }

    for (const d of FEDERAL_DOE_DOMAINS) {
      const c = res.contacts.find((x) => !x.is_osbp && x.contact_email?.endsWith(`@${d}`));
      expect(c, `expected federal contact for ${d}`).toBeDefined();
      expect(c!.role_category_label).toBe('Contracting Officer');
      expect(c!.buyer_type).toBe('federal_government');
    }

    // Ordering: OSDBU first, then federal DOE staff, then M&O contractor buyers.
    const nonOsbp = res.contacts.filter((c) => !c.is_osbp);
    const firstMoIdx = nonOsbp.findIndex((c) => c.buyer_type === 'mo_contractor');
    const lastFedIdx = nonOsbp.map((c) => c.buyer_type).lastIndexOf('federal_government');
    expect(firstMoIdx).toBeGreaterThan(-1);
    expect(lastFedIdx).toBeLessThan(firstMoIdx);
  });

  it('handles shared DOE site domains (@srs.gov, @hanford.gov) honestly: federal oversight stays federal, M&O contractor cues label M&O, inconclusive stays unknown', () => {
    // Synthetic federal oversight examples on shared DOE site domains
    expect(
      classifyDoeBuyerAffiliation('federal.staff1@srs.gov', { office: 'Savannah River Operations Office', contact_title: 'Contracting Officer' }),
    ).toMatchObject({ buyerType: 'federal_government' });
    expect(
      classifyDoeBuyerAffiliation('federal.staff2@hanford.gov', { office: 'Richland Operations Office', contact_title: 'Primary Contact' }),
    ).toMatchObject({ buyerType: 'federal_government' });

    // Corroborated site M&O contractor rows on shared domains
    expect(
      classifyDoeBuyerAffiliation('buyer@srs.gov', { office: 'Savannah River Nuclear Solutions', contact_title: 'Subcontract Administrator' }),
    ).toMatchObject({ buyerType: 'mo_contractor', label: 'M&O contractor procurement' });
    expect(
      classifyDoeBuyerAffiliation('buyer@hanford.gov', { office: 'Hanford Mission Integration Solutions', contact_title: 'Procurement Specialist' }),
    ).toMatchObject({ buyerType: 'mo_contractor', label: 'M&O contractor procurement' });

    // Generic job titles ("Contract Specialist") without an employer-specific office/sub-tier stay unknown (never guessed federal)
    const genericTitle = classifyDoeBuyerAffiliation('jane.doe@srs.gov', { office: 'DOE Office', contact_title: 'Contract Specialist' });
    expect(genericTitle.buyerType).toBe('unknown');
    expect(genericTitle.note).toMatch(/Shared DOE site domain/i);

    // Inconclusive bare shared-domain contact with no federal or contractor corroboration -> unknown (never fabricated)
    const unverified = classifyDoeBuyerAffiliation('jane.doe@srs.gov', { office: 'DOE Office', contact_title: 'Primary Contact' });
    expect(unverified.buyerType).toBe('unknown');
    expect(unverified.note).toMatch(/Shared DOE site domain/i);
  });

  it('surfaces federal DOE staff (including confirmed shared-site and null-email officers) beyond the initial limit*4 recency cutoff', async () => {
    // 25 newer M&O lab rows exceed limit*4 (5*4 = 20), pushing federal DOE COs past the initial range(0, 19) slice.
    const newerMo = Array.from({ length: 25 }, (_, i) =>
      mkRow(`MO${i}`, `ORNL Buyer ${i}`, `ornl-buyer-${i}@ornl.gov`, 'Primary Contact', '2026-12-09'),
    );
    const olderFed = [
      mkRow('FED1', 'NETL Officer', 'co1@netl.doe.gov', 'Contracting Officer', '2026-11-15'),
      mkRow('FED2', 'Savannah River Federal Officer', 'federal.staff1@srs.gov', 'Contracting Officer', '2026-11-12', { office: 'Savannah River Operations Office' }),
      mkRow('FED3', 'DOE Phone-Only Officer', null, 'Contracting Officer', '2026-11-10'),
    ];
    queryRows.data = [...newerMo, ...olderFed];
    queryRows.count = queryRows.data.length;

    const res = await queryFederalContacts({ agency: 'Department of Energy', limit: 5 });
    const names = res.contacts.map((c) => c.contact_fullname);
    // OSDBU + all 3 federal DOE officers (including shared-site federal + phone-only null-email) must precede M&O lab buyers!
    expect(names.slice(0, 4)).toEqual([
      'DOE OSDBU Director',
      'NETL Officer',
      'Savannah River Federal Officer',
      'DOE Phone-Only Officer',
    ]);
    expect(res.contacts[4].buyer_type).toBe('mo_contractor');
  });

  it('surfaces mo_contractor_count in search_federal_contacts _meta so hosts distinguish M&O buyers from federal COs', async () => {
    queryRows.data = [
      mkRow('1', 'Oak Ridge Buyer', 'buyer@ornl.gov', 'Primary Contact'),
      mkRow('2', 'Savannah River Buyer', 'buyer@srs.gov', 'Subcontract Administrator', '2026-12-08', { office: 'Savannah River Nuclear Solutions' }),
      mkRow('3', 'NETL Officer', 'co@netl.doe.gov', 'Contracting Officer'),
    ];
    queryRows.count = 3;

    const r = await searchFederalContacts({ agency: 'Department of Energy', limit: 10 });
    expect(r._meta.mo_contractor_count).toBe(2);
    expect(r.contacts.filter((c) => c.buyer_type === 'mo_contractor')).toHaveLength(2);
    expect(r.contacts.find((c) => c.contact_email === 'buyer@ornl.gov')?.role_category_label).toBe('M&O contractor procurement');
    expect(r.contacts.find((c) => c.contact_email === 'buyer@srs.gov')?.role_category_label).toBe('M&O contractor procurement');
    expect(r.contacts.find((c) => c.contact_email === 'co@netl.doe.gov')?.role_category_label).toBe('Contracting Officer');
  });
});

// #3182 attempt 2 (self-check probe 2026-12-11, search_federal_contacts(agency="Department of Energy"), 200 rows):
// contractor-operated domains and a free-mail address were still labelled federal_government.
describe('#3182 leftovers after #3202', () => {
  it('Jefferson Lab legacy (cebaf.gov) and Naval Nuclear Laboratory (unnpp.gov) are M&O contractor domains', () => {
    expect(classifyDoeBuyerAffiliation('x@cebaf.gov').buyerType).toBe('mo_contractor');
    expect(classifyDoeBuyerAffiliation('x@unnpp.gov').buyerType).toBe('mo_contractor');
  });

  it('Pantex and the Strategic Petroleum Reserve domains are shared: unknown without a cue, federal with a federal-office cue, M&O with the operator', () => {
    expect(classifyDoeBuyerAffiliation('x@pantex.doe.gov').buyerType).toBe('unknown');
    expect(classifyDoeBuyerAffiliation('x@spr.doe.gov').buyerType).toBe('unknown');
    expect(classifyDoeBuyerAffiliation('x@pantex.doe.gov', { office: 'NNSA Production Office' }).buyerType).toBe('federal_government');
    expect(classifyDoeBuyerAffiliation('x@spr.doe.gov', { office: 'SPR Project Management Office' }).buyerType).toBe('federal_government');
    expect(classifyDoeBuyerAffiliation('x@pantex.doe.gov', { office: 'Consolidated Nuclear Security, LLC' }).buyerType).toBe('mo_contractor');
    expect(classifyDoeBuyerAffiliation('x@spr.doe.gov', { contact_title: 'Fluor Federal Petroleum Operations buyer' }).buyerType).toBe('mo_contractor');
  });

  it('a free-mail address cannot establish federal affiliation: unknown', () => {
    for (const d of ['yahoo.com', 'gmail.com', 'hotmail.com', 'outlook.com', 'aol.com']) {
      const r = classifyDoeBuyerAffiliation(`someone@${d}`);
      expect(r.buyerType, d).toBe('unknown');
      expect(r.note, d).toMatch(/free-mail|personal/i);
    }
  });

  it('federal DOE domains are unchanged', () => {
    for (const d of ['netl.doe.gov', 'wapa.gov', 'nnsa.doe.gov', 'hq.doe.gov', 'npo.doe.gov', 'osti.gov']) {
      expect(classifyDoeBuyerAffiliation(`co@${d}`).buyerType, d).toBe('federal_government');
    }
  });

  it('the three SQL partitions stay disjoint and cover every row (null emails, federal, shared/free-mail, M&O)', () => {
    const parts = { fed: nonMoAndSharedDomainOrExpr(), shared: sharedSiteDomainOrExpr(), mo: unambiguousMoDomainOrExpr() };
    const inPart = (email: string | null, expr: string) => splitTopLevel(expr).some((p) => evalAtom({ contact_email: email }, p));
    const emails = [null, 'co@netl.doe.gov', 'co@npo.doe.gov', 'x@cebaf.gov', 'x@unnpp.gov', 'x@pantex.doe.gov', 'x@spr.doe.gov', 'x@srs.gov',
      'x@yahoo.com', 'x@gmail.com', 'buyer@ornl.gov', 'a@sub.lanl.gov', 'x@wapa.gov']; // secret-scan: allow (placeholder addresses testing the free-mail rule)
    for (const e of emails) {
      const hits = (Object.keys(parts) as Array<keyof typeof parts>).filter((k) => inPart(e, parts[k]));
      expect(hits, String(e)).toHaveLength(1);
    }
    expect(inPart('x@cebaf.gov', parts.mo) && inPart('x@yahoo.com', parts.shared) && inPart('x@spr.doe.gov', parts.shared)).toBe(true); // secret-scan: allow (placeholder addresses)
  });
});
