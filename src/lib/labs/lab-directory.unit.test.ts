import { describe, it, expect } from 'vitest';
import labData from '@/data/national-lab-suppliers.json';
import { LAB_ENTRIES, LAB_FIELDS, DOE_LAB_COUNT, FFRDC_ENTRIES, FFRDC_WITH_SUPPLIER_DETAIL, NSF_NON_DOE_FFRDC_COUNT, unsourcedFields, findLabs, labDirectoryAnswer, type LabSupplierEntry } from './lab-directory';

// Official lab or DOE hosts only. .gov, plus the three lab sites DOE's own directory links that are not .gov.
const DOMAIN_OK = /^https:\/\/(([a-z0-9-]+\.)*gov|([a-z0-9-]+\.)*slac\.stanford\.edu|www\.jlab\.org|sites\.google\.com\/pppl\.gov)(\/|$)/i;

// Every address in the file, reviewed: office or role mailboxes printed on the lab's own page. A new address fails until
// it is reviewed here — never a named person's email.
const REVIEWED_OFFICE_EMAILS = new Set([
  'netlsmallbusiness@netl.doe.gov', 'procurement@srnl.doe.gov', 'procurement@srnl.gov', 'small.business@nlr.gov', 'ppc@nlr.gov',
  'aribasuppliers@lanl.gov', 'business@lanl.gov', 'infosmallbiz@ornl.gov', 'vendoradm@ornl.gov', 'procurement@pppl.gov',
  'sblo@bnl.gov', 'selfservice.acq@pnnl.gov', 'small.business@pnnl.gov', 'smallbusiness@llnl.gov', 'supplier@sandia.gov',
  'supreg@sandia.gov', 'suppliers@slac.stanford.edu', 'vendormanagment@inl.gov',
]);

import RAW_DATA from '@/data/national-lab-suppliers.json';
const RAW_ALL = [...(RAW_DATA as { labs: Array<{ id: string }> }).labs, ...(RAW_DATA as { ffrdcs: Array<{ id: string }> }).ffrdcs];

describe('national lab supplier directory — data integrity', () => {
  it('every published field carries an https source_url and a retrieved_on date', () => {
    expect(unsourcedFields()).toEqual([]);
  });

  it('sources are official lab or DOE pages (.gov) only', () => {
    const off: string[] = [];
    for (const l of LAB_ENTRIES) for (const k of LAB_FIELDS) {
      const f = l[k] as { value: unknown; source_url: string | null };
      if (f.value != null && f.source_url && !DOMAIN_OK.test(f.source_url)) off.push(`${l.id}.${k}: ${f.source_url}`);
    }
    expect(off).toEqual([]);
  });

  it('retrieved_on is an ISO date', () => {
    for (const l of LAB_ENTRIES) for (const k of LAB_FIELDS) {
      const f = l[k] as { value: unknown; retrieved_on: string | null };
      if (f.value != null) expect(f.retrieved_on, `${l.id}.${k}`).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    }
  });

  it('no personal email addresses (only reviewed office mailboxes)', () => {
    const json = JSON.stringify(LAB_ENTRIES);
    const found = [...json.matchAll(/[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+(\.[A-Za-z0-9-]+)*\.[a-z]{2,}/g)].map((m) => m[0].toLowerCase());
    expect(found.filter((e) => !REVIEWED_OFFICE_EMAILS.has(e))).toEqual([]);
  });

  it('operator UEI is never filled from a non-official source (none is published)', () => {
    for (const l of LAB_ENTRIES) if (l.operator_uei.value != null) expect(l.operator_uei.source_url, l.id).toMatch(DOMAIN_OK);
  });

  it('every row has a sourced name, unique ids, and stays within the 17 DOE labs', () => {
    const ids = LAB_ENTRIES.map((l) => l.id);
    expect(new Set(ids).size).toBe(ids.length);
    expect(LAB_ENTRIES.length).toBeLessThanOrEqual(DOE_LAB_COUNT);
    for (const l of LAB_ENTRIES) expect(l.name.value, l.id).toBeTruthy();
  });

  it('the guard actually fails on an unsourced field', () => {
    const bad = { ...(LAB_ENTRIES[0] ?? {}), id: 'x', aliases: [], name: { value: 'X Lab', source_url: null, retrieved_on: null } } as LabSupplierEntry;
    for (const k of LAB_FIELDS) if (k !== 'name' && !(bad as unknown as Record<string, unknown>)[k]) (bad as unknown as Record<string, unknown>)[k] = { value: null, source_url: null, retrieved_on: null };
    expect(unsourcedFields([bad])).toContain('x.name');
  });
});

describe('national lab supplier directory — answer', () => {
  it('states coverage as N of 17', () => {
    expect(labDirectoryAnswer(null).coverage).toMatch(new RegExp(`^${LAB_ENTRIES.length} of 17 DOE national labs`));
  });

  it('marks unpublished fields "not published", never fabricates', () => {
    const a = labDirectoryAnswer(null) as { labs: Array<Record<string, { value: unknown; note?: string; source_url?: string }>> };
    for (const lab of a.labs) for (const k of LAB_FIELDS) {
      const f = lab[k];
      // "not verified" only for an unchecked entry or a field that records WHY it could not be verified.
      const raw = (RAW_ALL.find((e) => e.id === (lab.id as unknown as string)) as Record<string, { unverified?: string }> | undefined)?.[k];
      if (f.value == null) expect(f.note).toBe(lab.unchecked || raw?.unverified ? 'not verified' : 'not published');
      else expect(f.source_url).toMatch(/^https:\/\//);
    }
  });

  it('an unknown lab name says so instead of matching everything', () => {
    const a = labDirectoryAnswer('Acme Widget Institute') as { matched: number; rules: string[] };
    expect(a.matched).toBe(0);
    expect(a.rules.join(' ')).toMatch(/No lab in this directory matches/);
  });

  it('a generic national-labs ask stays the DOE labs; an FFRDC ask adds the FFRDCs', () => {
    expect((labDirectoryAnswer('how do I sell to an FFRDC') as { matched: number }).matched).toBe(17 + FFRDC_ENTRIES.length);
  });

  it('covers the 17 DOE labs', () => {
    expect(LAB_ENTRIES.length).toBe(17);
  });

  it('finds a lab by alias', () => {
    expect(findLabs('how do I sell to NREL').map((l) => l.id)).toEqual(['nlr']);
    expect(findLabs('Los Alamos supplier portal').map((l) => l.id)).toEqual(['lanl']);
    expect(findLabs('Oak Ridge and PNNL').map((l) => l.id).sort()).toEqual(['ornl', 'pnnl']);
    expect(findLabs('how do I sell to Sandia?').map((l) => l.id)).toEqual(['sandia']);
    expect((labDirectoryAnswer('Sandia') as { matched: number }).matched).toBe(1);
  });

  it('"the national labs" returns the whole directory', () => {
    expect((labDirectoryAnswer('how do I sell to the national labs') as { matched: number }).matched).toBe(17);
  });

  it("Sandia carries Eric's named rule with its source", () => {
    const s = LAB_ENTRIES.find((l) => l.id === 'sandia')!;
    expect(s.buying_rules.value!.join(' ')).toMatch(/under \$350K.*3 business days.*Small Business First/);
    expect(s.buying_rules.source_url).toMatch(/^https:\/\/www\.sandia\.gov\//);
  });
});

describe('non-DOE FFRDCs (NSF NCSES Master Government List, Feb 2026)', () => {
  const FFRDC_FIELDS = [...LAB_FIELDS, 'sponsor'] as const;
  const host = (u: string) => new URL(u).hostname.toLowerCase();
  const onDomain = (h: string, d: string) => h === d || h.endsWith(`.${d}`);

  it('all 25 non-DOE FFRDCs, unique ids distinct from the DOE labs, each with a sourced name, operator and sponsor', () => {
    expect(FFRDC_ENTRIES.length).toBe(NSF_NON_DOE_FFRDC_COUNT);
    const ids = [...LAB_ENTRIES, ...FFRDC_ENTRIES].map((l) => l.id);
    expect(new Set(ids).size).toBe(ids.length);
    for (const f of FFRDC_ENTRIES) {
      for (const k of ['name', 'operator', 'sponsor'] as const) {
        expect(f[k]?.value, `${f.id}.${k}`).toBeTruthy();
        expect(f[k]?.source_url, `${f.id}.${k}`).toBe('https://ncses.nsf.gov/statistics/ffrdclist/');
      }
    }
  });

  it('every published field is sourced from .gov or the entry\'s own official domains', () => {
    expect(unsourcedFields(FFRDC_ENTRIES)).toEqual([]);
    const off: string[] = [];
    for (const f of FFRDC_ENTRIES) for (const k of FFRDC_FIELDS) {
      const v = f[k] as { value: unknown; source_url: string | null } | undefined;
      if (v?.value == null) continue;
      const h = host(v.source_url!);
      if (!h.endsWith('.gov') && !(f.official_domains ?? []).some((d) => onDomain(h, d))) off.push(`${f.id}.${k}: ${h}`);
    }
    expect(off).toEqual([]);
  });

  it('carries NO email addresses at all; suppliers are pointed to each lab\u2019s cited contact page (Release Bay option a)', () => {
    const json = JSON.stringify(FFRDC_ENTRIES);
    expect(json.match(/[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+(\.[A-Za-z0-9-]+)*\.[a-z]{2,}/g)).toBeNull();
    expect('ffrdc_reviewed_role_mailboxes' in (labData as Record<string, unknown>)).toBe(false);
  });

  it('every entry that names a contact office cites the page that holds its contact details', () => {
    for (const f of FFRDC_ENTRIES) {
      const sbo = f.small_business_office;
      if (sbo?.value && /contact details on the cited page/.test(String(sbo.value))) expect(sbo.source_url, f.id).toMatch(/^https:\/\//);
    }
  });

  it('operator UEI is never filled (none was published)', () => {
    for (const f of FFRDC_ENTRIES) expect(f.operator_uei.value, f.id).toBeNull();
  });

  it('an unchecked entry reads "not verified", never "not published"; a checked one reads "not published"', () => {
    const mitre = labDirectoryAnswer('MITRE CAASD') as { labs: Array<Record<string, { value: unknown; note?: string } | string>> };
    expect(mitre.labs.map((l) => l.id)).toEqual(['mitre-caasd']);
    expect(mitre.labs[0].supplier_portal_url).toEqual({ value: null, note: 'not verified' });
    expect(mitre.labs[0].unchecked).toMatch(/unverified, not unpublished/);
    const cna = labDirectoryAnswer('Center for Naval Analyses') as { labs: Array<Record<string, { value: unknown; note?: string }>> };
    expect(cna.labs[0].supplier_portal_url).toEqual({ value: null, note: 'not published' });
    // Every unchecked entry carries no supplier detail at all (otherwise it was partly checked and the label lies).
    for (const f of FFRDC_ENTRIES.filter((e) => e.unchecked)) {
      for (const k of ['supplier_portal_url', 'registration_system', 'small_business_office', 'buying_rules'] as const) expect(f[k].value, `${f.id}.${k}`).toBeNull();
    }
  });

  it('coverage line names both denominators and the supplier-detail count', () => {
    expect(labDirectoryAnswer(null).coverage).toBe(
      `17 of 17 DOE national labs (official lab or DOE pages only), and 25 of 25 non-DOE FFRDCs on NSF's Master Government List (February 2026), ${FFRDC_WITH_SUPPLIER_DETAIL} of them with sourced supplier details.`,
    );
    expect(FFRDC_WITH_SUPPLIER_DETAIL).toBe(14);
  });

  it('finds FFRDCs by alias, with kind and sponsor', () => {
    expect(findLabs('how do I sell to Lincoln Lab').map((l) => l.id)).toEqual(['mit-lincoln-lab']);
    expect(findLabs('JPL small business office').map((l) => l.id)).toEqual(['jpl']);
    const a = labDirectoryAnswer('Frederick National Lab') as { labs: Array<Record<string, unknown>> };
    expect(a.labs[0]).toMatchObject({ id: 'fnlcr', kind: 'ffrdc' });
    expect((a.labs[0].sponsor as { value: string }).value).toMatch(/National Institutes of Health/);
  });
});

describe('Codex pre-check on the #2662 refresh', () => {
  it('the spelled-out "federally funded research and development centers" lists the directory (not zero)', async () => {
    const { labDirectoryAnswer } = await import('./lab-directory');
    const r = labDirectoryAnswer('List federally funded research and development centers') as { matched: number };
    expect(r.matched).toBeGreaterThan(25);
  });
  it('a page that refused automated loading reads "not verified", never "not published" (Aerospace)', async () => {
    const { labDirectoryAnswer } = await import('./lab-directory');
    const r = labDirectoryAnswer('Aerospace FFRDC') as { labs: Array<{ id: string; supplier_portal_url: { value: unknown; note?: string } }> };
    const a = r.labs.find((l) => l.id === 'aerospace-ffrdc');
    expect(a?.supplier_portal_url).toEqual({ value: null, note: 'not verified' });
  });
  it('Lincoln: the $250k is labelled as the Laboratory’s own figure (FAR SAT is $350k); no unsourced SPRS claim', async () => {
    const data = (await import('@/data/national-lab-suppliers.json')).default as { ffrdcs: Array<{ id: string; buying_rules: { value: string[] }; small_business_office: { value: string } }> };
    const l = data.ffrdcs.find((e) => e.id === 'mit-lincoln-lab')!;
    const rules = l.buying_rules.value.join(' ');
    expect(rules).toMatch(/Laboratory's page states as < \$250k/);
    expect(rules).toMatch(/\$350,000/);
    expect(JSON.stringify(l)).not.toMatch(/SPRS/);
    expect(l.small_business_office.value).toMatch(/NIST SP 800-171/);
  });
});
