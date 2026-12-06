import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { parseMasCsv, rollUpMasContracts, elibraryDate, masContractKey, decodeElibraryCsv, addWriteCount } from './mas-parse';

// SYNTHETIC fixture in eLibrary's exact header shape (embedded newline + doubled spaces, latin-1). No real vendor
// contact data.
const FIXTURE = join(__dirname, '__fixtures__', 'schedule_MAS.synthetic.csv');

describe('parseMasCsv (eLibrary schedule_MAS.csv shape)', () => {
  const text = decodeElibraryCsv(readFileSync(FIXTURE));
  const r = parseMasCsv(text);

  it('keeps contract × SIN rows, drops footer/blank rows and counts them', () => {
    expect(r.header_missing).toEqual([]);
    expect(r.rows).toHaveLength(4);
    expect(r.dropped_rows).toBe(2);
  });

  it('maps fields: normalized key, UEI, dates to ISO, closed flag, socio flags; latin-1 names survive', () => {
    const a = r.rows[0];
    expect(a).toMatchObject({
      contract_number: 'GS-07F-0001A', contract_key: 'GS07F0001A', vendor: 'ACMÉ FACILITIES LLC', uei: 'TESTUEI00001', sin: '561210',
      closed_for_new_award: false, state: 'VA', current_option_period_end: '2029-07-31', ultimate_contract_end: '2044-07-31',
    });
    expect(a.socio_flags).toEqual(['small_business', 'sdvo', '8a']);
    expect(r.rows[3]).toMatchObject({ closed_for_new_award: true, current_option_period_end: null });
  });

  it('never keeps vendor email or phone', () => {
    const json = JSON.stringify(r.rows);
    expect(json).not.toMatch(/@example\.com/);
    expect(json).not.toMatch(/555-0100/);
    for (const row of r.rows) { expect(row).not.toHaveProperty('email'); expect(row).not.toHaveProperty('phone'); }
  });

  it('a renamed/missing required column fails closed (no rows, named columns)', () => {
    const broken = parseMasCsv('Vendor,Contract Number\nX,Y\n');
    expect(broken.rows).toEqual([]);
    expect(broken.header_missing).toContain('Contract #');
  });

  it('rolls up to contracts: SIN union, closed only when every SIN is closed, latest dates', () => {
    const c = rollUpMasContracts(r.rows);
    expect(c).toHaveLength(2);
    const first = c.find((x) => x.contract_key === 'GS07F0001A')!;
    expect(first.sins).toEqual(['561210', '561720']);
    expect(first.closed_for_new_award).toBe(false);
    const second = c.find((x) => x.contract_key === '47QSMS24D0002')!;
    expect(second.closed_for_new_award).toBe(false); // one SIN open, one closed
  });
});

describe('helpers', () => {
  it('elibraryDate', () => {
    expect(elibraryDate('Jul 31, 2029')).toBe('2029-07-31');
    expect(elibraryDate('Sep 3, 2015')).toBe('2015-09-03');
    expect(elibraryDate('2029-07-31')).toBe('2029-07-31');
    expect(elibraryDate('07/31/2029')).toBe('2029-07-31');
    expect(elibraryDate('')).toBeNull();
    expect(elibraryDate('soon')).toBeNull();
  });
  it('masContractKey matches the USAspending/CALC PIID form', () => {
    expect(masContractKey('GS-07F-177AA')).toBe('GS07F177AA');
    expect(masContractKey('47qsms24d00ap')).toBe('47QSMS24D00AP');
  });
});

describe('unknown is never zero / never "no flag"', () => {
  const text = decodeElibraryCsv(readFileSync(FIXTURE));
  // Rename the header cell (its first occurrence is the header) so the column reads as missing.
  const dropColumn = (name: string) => text.replace(name, `${name} (renamed)`);
  it('a missing "Closed for New Award" column fails closed (never every contract "open")', () => {
    const r = parseMasCsv(dropColumn('Closed for New Award'));
    expect(r.rows).toEqual([]);
    expect(r.header_missing).toContain('Closed for New Award');
  });
  it('a missing socio-economic flag column fails closed (never "not 8(a)" for everyone)', () => {
    const r = parseMasCsv(dropColumn('8(a) - 8a'));
    expect(r.rows).toEqual([]);
    expect(r.header_missing).toContain('8(a) - 8a');
  });
  it('a write receipt without a count makes the total unknown, never summed as 0', () => {
    expect(addWriteCount(0, 500)).toBe(500);
    expect(addWriteCount(500, null)).toBeNull();
    expect(addWriteCount(null, 500)).toBeNull();
    expect(addWriteCount(500, undefined)).toBeNull();
  });
  it('the loader uses it (no "count ?? 0")', () => {
    const src = readFileSync(join(process.cwd(), 'scripts', 'gsa-mas-load.ts'), 'utf8');
    expect(src).not.toMatch(/count \?\? 0/);
    expect(src).toMatch(/upsertedSins = addWriteCount\(upsertedSins, count\)/);
  });
});

describe('migration shape', () => {
  it('both new tables are service-role only (RLS enabled + forced) and have a rollback outside migrations/', () => {
    const sql = readFileSync(join(process.cwd(), 'supabase', 'migrations', '20261129_gsa_mas_holders.sql'), 'utf8');
    for (const t of ['gsa_mas_contracts', 'gsa_mas_contract_sins']) {
      expect(sql).toContain(`ALTER TABLE public.${t} ENABLE ROW LEVEL SECURITY;`);
      expect(sql).toContain(`ALTER TABLE public.${t} FORCE ROW LEVEL SECURITY;`);
    }
    const down = readFileSync(join(process.cwd(), 'supabase', 'rollbacks', '20261129_gsa_mas_holders.down.sql'), 'utf8');
    expect(down).toMatch(/DROP TABLE IF EXISTS public\.gsa_mas_contracts;/);
  });
});

