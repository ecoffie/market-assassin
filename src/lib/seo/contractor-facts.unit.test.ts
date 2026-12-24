import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { addMonths, changePct, completeSections, endingSoon, loadContractorFacts, MIN_SECTIONS, type ContractorFacts } from './contractor-facts';
import { KEPT_CONTRACTOR_SLUGS, LISTED_CONTRACTORS } from './index-list';

const DIR = join(process.cwd(), 'src/data/contractor-facts');
const read = (slug: string) => JSON.parse(readFileSync(join(DIR, `${slug}.json`), 'utf8')) as ContractorFacts;

describe('stored facts of the listed contractors', () => {
  it('one file per listed contractor, and no others', () => {
    expect(readdirSync(DIR).sort()).toEqual(LISTED_CONTRACTORS.map((c) => `${c.slug}.json`).sort());
  });
  it('every listed contractor passes the completeness check; the kept pages are the only exception', () => {
    const failing = LISTED_CONTRACTORS.map((c) => c.slug).filter((s) => completeSections(read(s)).length < MIN_SECTIONS);
    expect(failing).toEqual([...KEPT_CONTRACTOR_SLUGS]);
  });
  it('every file is about the company its URL names, with award rows and real numbers', () => {
    const wrong: string[] = [];
    for (const { slug, contracts } of LISTED_CONTRACTORS) {
      const f = read(slug);
      if (f.recipient.canonical_slug !== slug) wrong.push(`${slug}: canonical ${f.recipient.canonical_slug}`);
      if (contracts && f.recentAwards.length === 0) wrong.push(`${slug}: no award rows`);
      if (!f.yearly.length || !f.topAgencies.length) wrong.push(`${slug}: no yearly or agency rows`);
      if (f.ranks.some((r) => r.rank < 1 || r.rank > r.of || !(r.obligated > 0))) wrong.push(`${slug}: bad rank`);
      if (JSON.stringify(f).includes('NaN')) wrong.push(`${slug}: NaN`);
      if (f.latest12.start <= f.prior12.end || f.latest12.end > f.awardsThrough) wrong.push(`${slug}: periods`);
    }
    expect(wrong).toEqual([]);
  });
  it('loads a listed slug and answers null for any other', async () => {
    expect((await loadContractorFacts('ernst-and-young-llp'))?.recipient.canonical_slug).toBe('ernst-and-young-llp');
    expect(await loadContractorFacts('the-boeing-company-not-listed')).toBeNull();
    expect(await loadContractorFacts('../../package')).toBeNull();
    expect(existsSync(DIR)).toBe(true);
  });
});

describe('completeSections', () => {
  const full = read('ernst-and-young-llp');
  it('drops each section when its data is missing', () => {
    expect(completeSections(full)).toHaveLength(6);
    expect(completeSections({ ...full, largestCustomer: null })).not.toContain('last12Months');
    expect(completeSections({ ...full, latest12: { ...full.latest12, obligated: 0 } })).not.toContain('last12Months');
    expect(completeSections({ ...full, size: null, certifications: null })).not.toContain('sizeAndCertifications');
    expect(completeSections({ ...full, size: null })).toContain('sizeAndCertifications');
    expect(completeSections({ ...full, recentAwards: [{ ...full.recentAwards[0], piid: null }] })).not.toContain('contractNumbers');
    expect(completeSections({ ...full, recentAwards: [] })).not.toContain('contractNumbers');
    expect(completeSections({ ...full, expiring: [] })).not.toContain('endingContracts');
    expect(completeSections({ ...full, ranks: [] })).not.toContain('ranks');
    expect(completeSections({ ...full, upcoming: { forecasts: [], notices: [] } })).not.toContain('upcomingWork');
  });
});

describe('period helpers', () => {
  it('change has no value without a positive base', () => {
    const p = (obligated: number) => ({ start: '', end: '', obligated, contracts: 1 });
    expect(changePct({ latest12: p(150), prior12: p(100) })).toBe(50);
    expect(changePct({ latest12: p(150), prior12: p(0) })).toBeNull();
    expect(changePct({ latest12: p(150), prior12: p(-5) })).toBeNull();
  });
  it('addMonths clamps to the end of a short month', () => {
    expect(addMonths('2020-12-24', 18)).toBe('2022-06-24');
    expect(addMonths('2020-08-31', 6)).toBe('2021-02-28');
  });
  it('endingSoon keeps today through 18 months, and drops ended, later and undated rows', () => {
    const r = (end: string | null) => ({ contract_id: String(end), end }) as never;
    const kept = endingSoon([r('2020-12-23'), r('2020-12-24'), r('2022-06-24'), r('2022-06-25'), r(null)], '2020-12-24');
    expect(kept.map((x) => x.end)).toEqual(['2020-12-24', '2022-06-24']);
  });
});
