import { describe, it, expect } from 'vitest';
import { buildFactSheet, certificationText, codesIn, contractNumbersIn, numbersIn, type FactSheetInput } from './facts';
import { validateSentence, validateSentences, historyLine, agenciesIn } from './validate';

// Fixtures modelled on real SAM entity + warehouse award shapes. Synthetic identifiers only (public repo).
const SAM: FactSheetInput['sam'] = {
  uei: 'ZZTEST000001',
  legalName: 'Example Systems LLC',
  cage: '0ZZ01',
  primaryNaics: '541512',
  naics: [{ code: '541519', description: 'Other Computer Related Services' }, { code: '541512', description: 'Computer Systems Design Services' }],
  psc: [{ code: 'DA01', description: 'IT and Telecom: Business Application/Application Development Support Services' }],
  certifications: [
    { program: '8(a)', status: 'active', basis: 'sam_sba_certification_list', exit: '2028-03-31' },
    { program: 'HUBZone', status: 'not_established', basis: 'none' },
    { program: 'WOSB', status: 'not_listed', basis: 'sam_extract' },
  ],
  businessTypes: ['Service-Disabled Veteran-Owned Small Business'],
  pocs: [{ name: 'Pat Example', title: 'President', email: 'pat@example.com' }],
};

const AWARDS = [
  { awardId: 'CONT_AWD_W91ZZZ20C0001_9700', piid: 'W91ZZZ20C0001', agency: 'Department of Defense', subAgency: 'Department of the Army', description: 'Application development and sustainment', naics: '541512', psc: 'DA01', obligated: 1_234_567 },
  { awardId: 'CONT_AWD_36C10X21F0002_3600', piid: '36C10X21F0002', parentPiid: '36C10X19D0009', agency: 'Department of Veterans Affairs', description: 'Help desk support', naics: '541519', psc: 'DA01', obligated: 480_000 },
  { awardId: 'CONT_AWD_70Z0ZZ22P0003_7008', piid: '70Z0ZZ22P0003', agency: 'Department of Homeland Security', subAgency: 'U.S. Coast Guard', description: 'Data migration', naics: '541512', obligated: null, currentValue: 95_000 },
];

const sheet = (over: Partial<FactSheetInput> = {}) => buildFactSheet({ sam: SAM, history: { state: 'known', awards: AWARDS }, ...over });
const army = 'award.CONT_AWD_W91ZZZ20C0001_9700';
const va = 'award.CONT_AWD_36C10X21F0002_3600';

describe('fact sheet', () => {
  it('builds SAM facts with the primary NAICS first and the one certification wording', () => {
    const s = sheet();
    const naics = s.facts.filter((f) => f.kind === 'naics');
    expect(naics[0]!.codes).toEqual(['541512']);
    expect(naics[0]!.text).toContain('(primary)');
    const cert8a = s.byId.get('sam.cert.8-a')!;
    expect(cert8a.sbaCertified).toBe(true);
    expect(cert8a.text).toBe('8(a): SBA-certified (active SBA record)');
    expect(cert8a.text).not.toMatch(/\d{4}/); // no date on the statement
    expect(cert8a.meta).toEqual({ sba_record_exit: '2028-03-31' }); // notes card only
    // not_established = unknown → never "not certified", and never SBA-certified
    expect(s.byId.get('sam.cert.hubzone')!.text).toBe('Listed in SAM as HUBZone; SBA certification not confirmed here');
    expect(s.byId.get('sam.cert.hubzone')!.sbaCertified).toBe(false);
    expect(s.byId.has('sam.cert.wosb')).toBe(false); // not listed: no fact at all
    expect(s.facts.some((f) => /self[- ]?certif/i.test(f.text))).toBe(false);
  });

  it('certificationText: active without a dated record is never SBA-certified', () => {
    expect(certificationText('8(a)', 'active', 'sam_extract', null)).toEqual({ text: 'Listed in SAM as 8(a); SBA certification not confirmed here', sbaCertified: false });
    expect(certificationText('8(a)', 'active', 'sam_sba_certification_list', '2028-03-31')).toEqual({ text: '8(a): SBA-certified (active SBA record)', sbaCertified: true, exit: '2028-03-31' });
    expect(certificationText('8(a)', 'inactive', 'sam_extract', '2020-01-01')).toBeNull();
  });

  it('award facts carry their labelled value, contract number (order under parent) and USAspending link', () => {
    const s = sheet();
    const order = s.byId.get(va)!;
    expect(order.text).toContain('$480,000 obligated');
    expect(order.text).toContain('36C10X21F0002 (order under 36C10X19D0009)');
    expect(order.url).toBe('https://www.usaspending.gov/award/CONT_AWD_36C10X21F0002_3600');
    const cg = s.byId.get('award.CONT_AWD_70Z0ZZ22P0003_7008')!;
    expect(cg.text).toContain('$95,000 current award amount');
  });

  it('thin history is marked; unknown history is unknown, never 0', () => {
    expect(sheet({ history: { state: 'known', awards: AWARDS.slice(0, 2) } }).history).toEqual({ state: 'known', count: 2, thin: true });
    expect(sheet().history).toEqual({ state: 'known', count: 3, thin: false });
    const unknown = sheet({ history: { state: 'unknown', reason: 'warehouse_unavailable' } });
    expect(unknown.history).toEqual({ state: 'unknown', reason: 'warehouse_unavailable' });
    expect(unknown.facts.some((f) => f.kind === 'award')).toBe(false);
    expect(historyLine(unknown.history)).toBe('Award history could not be checked');
    expect(historyLine(unknown.history)).not.toMatch(/\b0\b/);
    expect(historyLine({ state: 'known', count: 1, thin: true })).toBe('Thin federal award history (1 award found)');
    expect(historyLine({ state: 'known', count: 0, thin: true })).toBe('Thin federal award history (0 awards found)');
    expect(historyLine({ state: 'known', count: 12, thin: false })).toBeNull();
  });

  it('agency buying: a spend the data did not report is no fact (never a zero)', () => {
    const s = sheet({ agencyBuying: { agency: 'Department of Veterans Affairs', spend: [{ code: '541512', amount: 52_000_000 }, { code: '541519', amount: null }], setAsides: [{ label: 'Small Business Set-Aside', share: 0.42 }] } });
    expect(s.byId.get('agency.spend.541512')!.numbers).toEqual([52_000_000]);
    expect(s.byId.has('agency.spend.541519')).toBe(false);
    expect(s.byId.get('agency.setaside.small-business-set-aside')!.numbers).toEqual([42]);
  });

  it('token extraction', () => {
    expect(numbersIn('about $1.25M across 3 contracts')).toEqual(expect.arrayContaining([1_250_000, 3]));
    expect(numbersIn('$1,250,000')).toEqual([1_250_000]);
    expect(codesIn('NAICS 541512 and PSC DA01')).toEqual(expect.arrayContaining(['541512', 'DA01']));
    expect(contractNumbersIn('under W912DY-20-C-0001')).toEqual(['W912DY-20-C-0001']);
    expect(agenciesIn('the U.S. Army and the VA')).toEqual(new Set(['army', 'va']));
    expect(agenciesIn('8(a): SBA-certified')).toEqual(new Set());
  });
});

describe('validator: kept when every claim is in a cited fact', () => {
  const s = sheet({ agencyBuying: { agency: 'Department of Veterans Affairs', spend: [{ code: '541512', amount: 52_000_000 }], setAsides: [{ label: 'Small Business Set-Aside', share: 0.42 }] } });
  it.each([
    ['Builds and sustains applications for the Army ($1.2M obligated).', [army]],
    ['Delivered help desk support for Veterans Affairs under 36C10X21F0002.', [va]],
    ['Supports the Army and Veterans Affairs on 2 awards with $1.7M obligated.', [army, va]],
    ['Registered under NAICS 541512 and PSC DA01.', ['sam.naics.541512', 'sam.psc.DA01']],
    ['Holds 8(a) status: SBA-certified (active SBA record).', ['sam.cert.8-a']],
    ['Veterans Affairs obligated $52M in 541512 and used small business set-asides on 42% of that work.', ['agency.spend.541512', 'agency.setaside.small-business-set-aside']],
  ])('%s', (text, cites) => {
    expect(validateSentence({ text, cites }, s)).toBeNull();
  });
});

describe('validator: dropped, never fixed', () => {
  const s = sheet();
  const reason = (text: string, cites: string[], sh = s) => validateSentence({ text, cites }, sh)?.reason;

  it('an invented number is dropped', () => {
    expect(reason('Delivered $4.8M of application work for the Army.', [army])).toBe('uncited_number');
    expect(reason('Completed 14 projects for the Army.', [army])).toBe('uncited_number');
    expect(reason('Supports 3 agencies with application work.', [army])).toBe('uncited_number');
  });
  it('an award ceiling never passes as its value (MRR §9 class)', () => {
    const big = sheet({ history: { state: 'known', awards: [{ awardId: 'CONT_IDV_ZZ1_9700', piid: 'W91ZZZ21D0007', agency: 'Department of the Army', description: 'Enterprise IT support', obligated: 1_200_000, ceiling: 49_000_000 }] } });
    const id = 'award.CONT_IDV_ZZ1_9700';
    expect(big.byId.get(id)!.numbers).toEqual([1_200_000]); // only the labelled value awardValue picked
    expect(big.byId.get(id)!.valueLabel).toBe('obligated');
    expect(reason('Holds a $49M contract with the Army.', [id], big)).toBe('uncited_number');
    expect(reason('Holds a $49M ceiling contract with the Army.', [id], big)).toBe('uncited_number');
    expect(reason('Delivered a $1.2M contract for the Army.', [id], big)).toBe('award_value_without_label');
    expect(reason('Delivered enterprise IT support for the Army ($1.2M obligated).', [id], big)).toBeUndefined();
  });
  it('a sum is allowed only over awards sharing one label, stated with it', () => {
    const cg = 'award.CONT_AWD_70Z0ZZ22P0003_7008'; // current award amount, not obligated
    expect(reason('Supports the Army and the Coast Guard with $1.33M obligated.', [army, cg])).toBe('uncited_number');
    expect(reason('Supports the Army and Veterans Affairs with $1.7M in awards.', [army, va])).toBe('award_value_without_label');
  });
  it('an invented agency is dropped', () => {
    expect(reason('Builds applications for NASA and the Army.', [army])).toBe('uncited_agency');
    expect(reason('Trusted by the Department of Energy.', ['sam.naics.541512'])).toBe('uncited_agency');
  });
  it('an invented code is dropped', () => {
    expect(reason('Performs work under NAICS 541330.', ['sam.naics.541512'])).toBe('uncited_code');
    expect(reason('Delivers PSC R425 engineering support.', ['sam.psc.DA01'])).toBe('uncited_code');
  });
  it('an invented contract number is dropped', () => {
    expect(reason('Prime on W912DY-20-C-0099 for the Army.', [army])).toBe('uncited_contract_number');
    expect(reason('Prime on GS35F0119Y.', [army])).toBe('uncited_contract_number');
  });
  it('"self-certified" is dropped, even when citing a certification fact', () => {
    expect(reason('A self-certified SDVOSB.', ['sam.type.service-disabled-veteran-owned-small-business'])).toBe('self_certified');
    expect(reason('Self certified HUBZone firm.', ['sam.cert.hubzone'])).toBe('self_certified');
  });
  it('"SBA-certified" without a current dated record is dropped', () => {
    expect(reason('An SBA-certified HUBZone small business.', ['sam.cert.hubzone'])).toBe('sba_certified_without_record');
    expect(reason('Certified by the SBA as a service-disabled veteran-owned business.', ['sam.type.service-disabled-veteran-owned-small-business'])).toBe('sba_certified_without_record');
  });
  it('no citation / an unknown fact id is dropped', () => {
    expect(reason('Builds applications.', [])).toBe('no_citation');
    expect(reason('Builds applications for the Army.', ['award.invented'])).toBe('unknown_fact_id');
  });
  it('em dashes, dates and filler are dropped', () => {
    expect(reason('Application work for the Army — on time.', [army])).toBe('em_dash');
    expect(reason('Supporting the Army since 2015.', [army])).toBe('date');
    expect(reason('Delivered for the Army in March 2021.', [army])).toBe('date');
    expect(reason('A world-class partner to the Army.', [army])).toBe('filler');
    expect(reason('Brings a proven track record to Veterans Affairs.', [va])).toBe('filler');
  });
  it('unknown history is never stated as zero', () => {
    const unknown = sheet({ history: { state: 'unknown', reason: 'warehouse_unavailable' } });
    expect(reason('Example Systems LLC has no federal contracts yet.', ['sam.legal_name'], unknown)).toBe('unknown_history_as_zero');
    expect(reason('Example Systems LLC has 0 past performance.', ['sam.legal_name'], unknown)).toBe('unknown_history_as_zero');
  });

  it('validateSentences splits kept and dropped with reasons', () => {
    const r = validateSentences([
      { text: 'Builds and sustains applications for the Army.', cites: [army] },
      { text: 'Builds applications for NASA.', cites: [army] },
    ], s);
    expect(r.kept.map((k) => k.text)).toEqual(['Builds and sustains applications for the Army.']);
    expect(r.dropped).toEqual([{ text: 'Builds applications for NASA.', cites: [army], reason: 'uncited_agency', detail: 'nasa' }]);
  });
});

describe('upload claims', () => {
  it("a sentence may repeat the customer's own claim, cited as the upload, and nothing beyond it", () => {
    const s = sheet({ upload: { documentId: 'doc-1', fileName: 'current.pdf', claims: ['ISO 9001 registered', 'Supported the Navy on a $2,000,000 effort'] } });
    expect(validateSentence({ text: 'ISO 9001 registered.', cites: ['upload.1'] }, s)).toBeNull();
    expect(validateSentence({ text: 'Supported the Navy on a $2M effort.', cites: ['upload.2'] }, s)).toBeNull();
    expect(validateSentence({ text: 'Supported the Navy on a $5M effort.', cites: ['upload.2'] }, s)?.reason).toBe('uncited_number');
    expect(validateSentence({ text: 'ISO 27001 registered.', cites: ['upload.1'] }, s)?.reason).toBe('uncited_number');
  });
});
