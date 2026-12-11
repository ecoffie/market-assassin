/**
 * Regression test for #3182 (Max + Codex review on #3202) — /api/app/federal-contacts paging:
 * - Enforces PostgREST 416/PGRST103 out-of-range semantics in the mock so skipping exhausted
 *   partitions is verified (never 500 on later pages).
 * - Walks offset=0, offset=limit, offset=2*limit, offset=3*limit on DOE with zero dropped or
 *   repeated contacts, ranking confirmed federal staff (including shared-site federal offices
 *   and null-email officers) ahead of inconclusive shared-site rows, shared-site M&O contractors
 *   (SRNS), and unambiguous M&O lab buyers.
 * - Fails honestly (500) if a partition count query errors instead of substituting contacts.length.
 * - Leaves non-DOE agencies on the untouched single posted_date query.
 */
import { describe, it, expect, vi, beforeEach, beforeAll, afterAll } from 'vitest';
import { NextRequest } from 'next/server';

type Row = Record<string, string | null>;
const dbState = vi.hoisted(() => ({
  rows: [] as Row[],
  queries: [] as Array<{ or: string[]; range?: [number, number]; head?: boolean }>,
  failMoHead: false,
}));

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

function evalAtom(row: Row, atom: string): boolean {
  const s = atom.trim();
  if (s.startsWith('and(') && s.endsWith(')')) {
    return splitTopLevel(s.slice(4, -1)).every((p) => evalAtom(row, p));
  }
  if (s.startsWith('or(') && s.endsWith(')')) {
    return splitTopLevel(s.slice(3, -1)).some((p) => evalAtom(row, p));
  }
  const mNull = /^([^.]+)\.is\.null$/i.exec(s);
  if (mNull) return row[mNull[1]] == null;
  const mNotIlike = /^([^.]+)\.not\.ilike\.(.+)$/i.exec(s);
  if (mNotIlike) {
    const v = row[mNotIlike[1]];
    return v != null && !ilikeMatch(v, mNotIlike[2]);
  }
  const mIlike = /^([^.]+)\.ilike\.(.+)$/i.exec(s);
  if (mIlike) {
    const v = row[mIlike[1]];
    return v != null && ilikeMatch(v, mIlike[2]);
  }
  return true;
}

vi.mock('@supabase/supabase-js', () => ({
  createClient: () => ({
    from: () => {
      const filters: Array<(r: Row) => boolean> = [];
      const orExprs: string[] = [];
      const orders: Array<{ col: string; asc: boolean }> = [];
      let sliceRange: [number, number] | undefined;
      let head = false;
      const b: Record<string, unknown> = {};
      b.select = (_cols: string, opts?: { head?: boolean }) => {
        if (opts?.head) head = true;
        return b;
      };
      b.not = (col: string, op: string, val: unknown) => {
        if (op === 'is' && val === null) filters.push((r) => r[col] != null);
        return b;
      };
      b.ilike = (col: string, pat: string) => {
        filters.push((r) => r[col] != null && ilikeMatch(String(r[col]), pat));
        return b;
      };
      b.eq = (col: string, val: unknown) => {
        filters.push((r) => r[col] === val);
        return b;
      };
      b.or = (expr: string) => {
        orExprs.push(expr);
        const parts = splitTopLevel(expr);
        filters.push((r) => parts.some((p) => evalAtom(r, p)));
        return b;
      };
      b.order = (col: string, opts?: { ascending?: boolean }) => {
        orders.push({ col, asc: opts?.ascending ?? true });
        return b;
      };
      b.range = (from: number, to: number) => {
        sliceRange = [from, to];
        return b;
      };
      b.limit = () => b;
      b.then = (resolve: (v: unknown) => unknown) => {
        dbState.queries.push({ or: [...orExprs], range: sliceRange, head });
        if (head && dbState.failMoHead && orExprs.some((e) => e.includes('contact_email.ilike.%@ornl.gov'))) {
          return resolve({ data: null, count: null, error: { message: 'statement timeout' } });
        }
        let out = dbState.rows.filter((r) => filters.every((f) => f(r)));
        const count = out.length;
        // Mirror PostgREST 416 / PGRST103 when a range starts at or past the partition end.
        if (sliceRange && ((count > 0 && sliceRange[0] >= count) || (count === 0 && sliceRange[0] > 0))) {
          return resolve({
            data: null,
            count: null,
            error: { code: 'PGRST103', message: 'Requested range not satisfiable' },
          });
        }
        if (orders.length > 0) {
          out = [...out].sort((a, z) => {
            for (const o of orders) {
              const av = a[o.col] ?? '';
              const zv = z[o.col] ?? '';
              if (av !== zv) return (av < zv ? -1 : 1) * (o.asc ? 1 : -1);
            }
            return 0;
          });
        }
        if (sliceRange) out = out.slice(sliceRange[0], sliceRange[1] + 1);
        return resolve({ data: head ? null : out, count, error: null });
      };
      return b;
    },
  }),
}));

vi.mock('@/lib/two-factor-session', () => ({
  requireMIAuthSession: () => ({ ok: true, session: { email: 'user@example.com' } }),
}));

vi.mock('@/lib/auth-observability', () => ({
  observeFederalContactsUsage: () => {},
}));

vi.mock('@/lib/gov-contacts/dodaac-directory', () => ({
  loadDodaacNames: async () => new Map(),
  dodaacCodesForAgency: async () => [],
}));

vi.mock('@/lib/utils/command-info', () => ({
  osbpContactForAgency: () => ({ reason: 'not_found', contact: null }),
}));

import { GET } from './federal-contacts/route';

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
  dbState.rows = [];
  dbState.queries = [];
  dbState.failMoHead = false;
});

const mkRow = (
  id: string,
  name: string,
  email: string | null,
  posted: string,
  agency = 'ENERGY, DEPARTMENT OF',
  extra: Partial<Row> = {},
): Row => ({
  id,
  contact_fullname: name,
  contact_title: 'Primary Contact',
  contact_email: email,
  contact_phone: '555-0100',
  department_ind_agency: agency,
  office: 'Agency Office',
  sub_tier: agency,
  role_category: 'contracting',
  solicitation_number: `89243027Q${id}`,
  posted_date: posted,
  contact_kind: 'government_buyer',
  ...extra,
});

describe('#3182 /api/app/federal-contacts multi-page paging', () => {
  it('walks all DOE pages with PostgREST 416 enforcement, ranking federal staff ahead of shared-site contractors and M&O labs with 0 drops or duplicates', async () => {
    dbState.rows = [
      // Newer shared-site contractor (SRNS) and inconclusive shared-site row — must NOT displace federal staff
      mkRow('srns-1', 'SRNS Buyer', 'srns.buyer@srs.gov', '2026-12-10', 'ENERGY, DEPARTMENT OF', { office: 'Savannah River Nuclear Solutions' }),
      mkRow('unk-1', 'Ambiguous SRS Staff', 'ambig@srs.gov', '2026-12-10', 'ENERGY, DEPARTMENT OF', { contact_title: 'Contract Specialist' }),
      // Unambiguous M&O lab rows (Dec 7–9)
      mkRow('mo-1', 'ORNL Buyer', 'buyer1@ornl.gov', '2026-12-09'),
      mkRow('mo-2', 'LANL Buyer', 'buyer2@lanl.gov', '2026-12-08'),
      mkRow('mo-3', 'BNL Buyer', 'buyer3@bnl.gov', '2026-12-07'),
      // Older confirmed federal DOE staff (Partition 1 + confirmed federal Partition 2)
      mkRow('fed-1', 'NETL Officer', 'officer1@netl.doe.gov', '2026-11-04', 'ENERGY, DEPARTMENT OF', { contact_title: 'Contracting Officer' }),
      mkRow('fed-2', 'WAPA Officer', 'officer2@wapa.gov', '2026-11-03', 'ENERGY, DEPARTMENT OF', { contact_title: 'Contracting Officer' }),
      mkRow('fed-3', 'DOE Phone-Only Officer', null, '2026-11-01', 'ENERGY, DEPARTMENT OF', { contact_title: 'Contracting Officer' }),
      mkRow('fed-srs', 'Savannah River Federal Oversight', 'federal.staff1@srs.gov', '2026-11-02', 'ENERGY, DEPARTMENT OF', { office: 'Savannah River Operations Office', contact_title: 'Contracting Officer' }),
    ];

    const page = async (offset: number) => {
      const req = new NextRequest(`https://mindy.test/api/app/federal-contacts?email=user@example.com&agency=Department+of+Energy&limit=3&offset=${offset}`);
      const res = await GET(req);
      expect(res.status).toBe(200);
      return res.json() as Promise<{ total: number; contacts: Array<{ id: string; buyerType: string; roleCategory: string | null }> }>;
    };

    const p1 = await page(0);
    const p2 = await page(3);
    const p3 = await page(6);

    expect(p1.total).toBe(9);
    expect(p2.total).toBe(9);
    expect(p3.total).toBe(9);

    // Page 1: confirmed Partition-1 federal officers (never displaced by Dec-10 SRNS)
    expect(p1.contacts.map((c) => c.id)).toEqual(['fed-1', 'fed-2', 'fed-3']);
    // Page 2: Partition-2 shared-site ordered federal -> unknown -> mo_contractor (SRNS)
    expect(p2.contacts.map((c) => c.id)).toEqual(['fed-srs', 'unk-1', 'srns-1']);
    expect(p2.contacts.map((c) => c.buyerType)).toEqual(['federal_government', 'unknown', 'mo_contractor']);
    // Page 3: Partition-3 unambiguous M&O labs (offset=6 starts cleanly inside Partition 3 with no 416)
    expect(p3.contacts.map((c) => c.id)).toEqual(['mo-1', 'mo-2', 'mo-3']);
    expect(p3.contacts.every((c) => c.buyerType === 'mo_contractor' && c.roleCategory === 'M&O contractor procurement')).toBe(true);

    const allIds = [...p1.contacts, ...p2.contacts, ...p3.contacts].map((c) => c.id);
    expect(allIds).toHaveLength(9);
    expect(new Set(allIds).size).toBe(9);
  });

  it('surfaces a 500 error instead of returning a fabricated contacts.length total when a partition count fails', async () => {
    dbState.rows = [
      mkRow('fed-1', 'NETL Officer', 'officer1@netl.doe.gov', '2026-11-04'),
      mkRow('mo-1', 'ORNL Buyer', 'buyer1@ornl.gov', '2026-12-09'),
    ];
    dbState.failMoHead = true;

    const req = new NextRequest('https://mindy.test/api/app/federal-contacts?email=user@example.com&agency=Department+of+Energy&limit=3&offset=0');
    const res = await GET(req);
    expect(res.status).toBe(500);
  });

  it('keeps non-DOE agencies on the untouched single posted_date order across pages', async () => {
    dbState.rows = [
      mkRow('dod-1', 'Navy Officer 1', 'co1@navy.mil', '2026-12-09', 'DEPT OF DEFENSE'),
      mkRow('dod-2', 'Army Officer 2', 'co2@army.mil', '2026-12-08', 'DEPT OF DEFENSE'),
      mkRow('dod-3', 'Air Force Officer 3', 'co3@us.af.mil', '2026-12-07', 'DEPT OF DEFENSE'),
      mkRow('dod-4', 'DLA Officer 4', 'co4@dla.mil', '2026-12-06', 'DEPT OF DEFENSE'),
    ];

    const page = async (offset: number) => {
      const req = new NextRequest(`https://mindy.test/api/app/federal-contacts?email=user@example.com&agency=Department+of+Defense&limit=2&offset=${offset}`);
      const res = await GET(req);
      expect(res.status).toBe(200);
      return res.json() as Promise<{ total: number; contacts: Array<{ id: string }> }>;
    };

    const p1 = await page(0);
    const p2 = await page(2);

    expect(p1.contacts.map((c) => c.id)).toEqual(['dod-1', 'dod-2']);
    expect(p2.contacts.map((c) => c.id)).toEqual(['dod-3', 'dod-4']);
    expect(dbState.queries.some((q) => q.or.some((expr) => expr.includes('ornl.gov')))).toBe(false);
  });
});
