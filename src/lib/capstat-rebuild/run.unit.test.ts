import { describe, it, expect, vi } from 'vitest';
import type { SAMEntity } from '@/lib/sam/entity-api';
import { validateDocModel } from '@/lib/documents/validate';
import { extractCapability } from '@/lib/documents/capability-statement';
import { rebuildCapabilityStatement, samInputFromEntity, type RebuildDeps } from './run';
import { selectAwards } from './compose';
import type { AwardInput } from './facts';

// Synthetic identifiers only (public repo).
const ENTITY = {
  ueiSAM: 'ZZTEST000001', cageCode: '0ZZ01', legalBusinessName: 'Example Systems LLC', registrationStatus: 'Active', isActive: true,
  entityUrl: 'example.com', primaryNaics: '541512',
  naicsList: [{ naicsCode: '541512', naicsDescription: 'Computer Systems Design Services', isPrimary: true }, { naicsCode: '541519' }],
  pscList: [{ pscCode: 'DA01', pscDescription: 'IT application development' }],
  businessTypes: ['Limited Liability Company', 'Service-Disabled Veteran-Owned Small Business', 'Women-Owned Small Business'],
  pointsOfContact: [{ name: 'Pat Example', title: 'President', email: 'pat@example.com', type: 'Electronic' }, { name: 'Gov Person', type: 'Government' }],
  certificationStatus: [
    { program: '8(a)', status: 'active', basis: 'sam_sba_certification_list', source_label: 'SAM', sam_codes: ['A6'], entry_date: '2022-01-01', exit_date: '2031-01-01', reasons: [] },
    { program: 'WOSB', status: 'not_established', basis: 'none', source_label: 'SAM', sam_codes: [], entry_date: null, exit_date: null, reasons: [] },
  ],
} as unknown as SAMEntity;

const AWARDS: AwardInput[] = [
  { awardId: 'CONT_AWD_A_9700', piid: 'W91ZZZ20C0001', agency: 'Department of Defense', subAgency: 'Department of the Army', description: 'Application development and sustainment', naics: '541512', psc: 'DA01', obligated: 1_200_000, ceiling: 49_000_000, end: '2024-01-01' },
  { awardId: 'CONT_AWD_B_3600', piid: '36C10X21F0002', parentPiid: '36C10X19D0009', agency: 'Department of Veterans Affairs', description: 'Help desk support', naics: '541519', obligated: 480_000, end: '2025-06-01' },
  { awardId: 'CONT_AWD_C_7008', piid: '70Z0ZZ22P0003', agency: 'Department of Homeland Security', subAgency: 'U.S. Coast Guard', description: 'Data migration', naics: '999999', obligated: -5_000, end: '2023-01-01' },
  { awardId: 'CONT_AWD_D_4700', piid: '47QTCA20D0001', agency: 'General Services Administration', description: 'Cloud hosting', naics: '518210', obligated: 2_000_000, end: '2022-01-01' },
];

function deps(over: Partial<RebuildDeps> = {}, writerJson?: unknown): RebuildDeps & { saved: unknown[] } {
  const saved: unknown[] = [];
  return {
    saved,
    sam: async () => ENTITY,
    awards: async () => ({ history: { state: 'known', awards: AWARDS }, totalAwards: 4 }),
    upload: async () => null,
    writer: async () => JSON.stringify(writerJson ?? {
      value_statement: [{ text: 'Example Systems builds and sustains applications for the Army ($1.2M obligated).', cites: ['award.CONT_AWD_A_9700'] }],
      competencies: [
        { text: 'Application development and sustainment for the Army.', cites: ['award.CONT_AWD_A_9700'] },
        { text: 'Help desk support for Veterans Affairs.', cites: ['award.CONT_AWD_B_3600'] },
        { text: 'Holds a $49M contract with the Army.', cites: ['award.CONT_AWD_A_9700'] }, // ceiling leak → dropped
        { text: 'Trusted by NASA.', cites: ['sam.legal_name'] }, // invented agency → dropped
      ],
      differentiators: [
        { text: 'Holds 8(a) status: SBA-certified (active SBA record).', cites: ['sam.cert.8-a'] },
        { text: 'A self-certified SDVOSB.', cites: ['sam.type.service-disabled-veteran-owned-small-business'] }, // dropped
        { text: 'A world-class partner.', cites: ['sam.legal_name'] }, // filler → dropped
      ],
    }),
    save: async (m) => { saved.push(m); return { ok: true, files: [{ format: 'pdf', document_id: 'd1' }] }; },
    today: () => '2026-11-29',
    ...over,
  } as RebuildDeps & { saved: unknown[] };
}

describe('samInputFromEntity', () => {
  it('socio-economic business types only, minus a program SAM has a record for; government POCs dropped', () => {
    const s = samInputFromEntity(ENTITY);
    expect(s.businessTypes).toEqual(['Service-Disabled Veteran-Owned Small Business']); // LLC dropped; WOSB has a cert record
    expect(s.pocs?.map((p) => p.name)).toEqual(['Pat Example']);
    expect(s.certifications?.[0]).toEqual({ program: '8(a)', status: 'active', basis: 'sam_sba_certification_list', exit: '2031-01-01' });
  });
});

describe('selectAwards', () => {
  it('drops net-zero/negative awards; target agency first, then the firm\'s codes, then recency', () => {
    const sam = samInputFromEntity(ENTITY);
    expect(selectAwards(AWARDS, sam, null).map((a) => a.awardId)).toEqual(['CONT_AWD_B_3600', 'CONT_AWD_A_9700', 'CONT_AWD_D_4700']);
    expect(selectAwards(AWARDS, sam, 'General Services Administration').map((a) => a.awardId)[0]).toBe('CONT_AWD_D_4700');
  });
});

describe('rebuildCapabilityStatement', () => {
  it('builds a valid one-page DocModel from facts; only validated writer sentences reach it; notes list what was dropped and why', async () => {
    const d = deps();
    const r = await rebuildCapabilityStatement({ uei: 'zztest000001' }, d);
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(validateDocModel(r.model).ok).toBe(true);
    const text = JSON.stringify(r.model);
    expect(text).not.toMatch(/\$49M|NASA|self-certified|world-class/i);
    expect(text).not.toMatch(/2031/); // the SBA record's exit date never reaches the document (notes only)
    const cap = extractCapability(r.model);
    expect(r.model.title).toBe('Example Systems LLC Capability Statement');
    expect(r.model.subtitle).toBe('Example Systems builds and sustains applications for the Army ($1.2M obligated).');
    // Past Performance: real awards only, each value with its label, order under its parent
    const pp = r.model.sections.find((s) => s.heading === 'Past Performance')!.blocks[0] as { rows: Array<Record<string, string>> };
    expect(pp.rows.map((x) => x.v)).toEqual(['$480,000 obligated', '$1,200,000 obligated', '$2,000,000 obligated']);
    expect(pp.rows[0]!.w).toContain('36C10X21F0002 (order under 36C10X19D0009)');
    // Company Data: SAM, one wording
    const data = (r.model.sections.find((s) => s.heading === 'Company Data')!.blocks[0] as { items: Array<{ text: string }> }).items.map((i) => i.text);
    expect(data).toEqual(expect.arrayContaining([
      'UEI: ZZTEST000001', 'CAGE: 0ZZ01', 'NAICS: 541512 (primary), 541519', 'PSC: DA01',
      '8(a): SBA-certified (active SBA record)',
      'Socioeconomic: Listed in SAM as WOSB; SBA certification not confirmed here',
      'Socioeconomic: Listed in SAM as Service-Disabled Veteran-Owned Small Business; SBA certification not confirmed here',
      'Contract vehicles held: 36C10X19D0009',
    ]));
    expect(cap).toBeTruthy();
    // Notes
    expect(r.notes.dropped.map((x) => x.reason).sort()).toEqual(['filler', 'self_certified', 'uncited_agency', 'uncited_number'].sort());
    expect(r.notes.history).toBeNull();
    expect(r.notes.tailored).toBe(false);
    expect(r.notes.wontDo.at(-1)).toMatch(/not tailored/);
    expect(r.notes.certificationRecords).toContainEqual({ text: '8(a): SBA-certified (active SBA record)', sbaRecordExit: '2031-01-01' });
    expect(d.saved).toHaveLength(1);
  });

  it('unknown award history: no Past Performance rows (placeholder on the page), notes say it could not be checked, never 0', async () => {
    const d = deps({ awards: async () => ({ history: { state: 'unknown', reason: 'award_history_unavailable' }, totalAwards: null }) }, { value_statement: [], competencies: [], differentiators: [] });
    const r = await rebuildCapabilityStatement({ uei: 'ZZTEST000001' }, d);
    expect(r.ok && r.notes.history).toBe('Award history could not be checked');
    expect(r.ok && r.model.sections.find((s) => s.heading === 'Past Performance')!.blocks).toEqual([]);
    expect(r.ok && JSON.stringify(r.notes)).not.toMatch(/\b0 awards\b/);
  });

  it('thin history is marked from the warehouse count', async () => {
    const d = deps({ awards: async () => ({ history: { state: 'known', awards: AWARDS.slice(0, 1) }, totalAwards: 1 }) });
    const r = await rebuildCapabilityStatement({ uei: 'ZZTEST000001' }, d);
    expect(r.ok && r.notes.history).toBe('Thin federal award history (1 award found)');
  });

  it('nothing is saved when the firm is not found, SAM is down, the upload is missing, or the writer fails', async () => {
    const save = vi.fn();
    expect(await rebuildCapabilityStatement({ uei: 'bad' }, deps({ save }))).toMatchObject({ ok: false, error: 'invalid_uei' });
    expect(await rebuildCapabilityStatement({ uei: 'ZZTEST000001' }, deps({ save, sam: async () => null }))).toMatchObject({ ok: false, error: 'entity_not_found' });
    expect(await rebuildCapabilityStatement({ uei: 'ZZTEST000001' }, deps({ save, sam: async () => 'unavailable' }))).toMatchObject({ ok: false, error: 'sam_unavailable' });
    expect(await rebuildCapabilityStatement({ uei: 'ZZTEST000001', uploadDocumentId: 'u1' }, deps({ save }))).toMatchObject({ ok: false, error: 'upload_not_found' });
    expect(await rebuildCapabilityStatement({ uei: 'ZZTEST000001' }, deps({ save, writer: async () => 'not json' }))).toMatchObject({ ok: false, error: 'writer_failed' });
    expect(await rebuildCapabilityStatement({ uei: 'ZZTEST000001' }, deps({ save, writer: async () => { throw new Error('llm'); } }))).toMatchObject({ ok: false, error: 'writer_failed' });
    expect(save).not.toHaveBeenCalled();
  });

  it('upload: its claims are the "before", its POC wins over SAM, and a sentence may repeat only what it says', async () => {
    const d = deps({
      upload: async () => ({ documentId: 'u1', fileName: 'current.pdf', claims: ['ISO 9001 registered', 'Supported the Navy on a $2,000,000 effort'], poc: { name: 'Jordan Example', email: 'jordan@example.com' } }),
    }, {
      value_statement: [],
      competencies: [{ text: 'ISO 9001 registered.', cites: ['upload.1'] }, { text: 'ISO 27001 registered.', cites: ['upload.1'] }],
      differentiators: [],
    });
    const r = await rebuildCapabilityStatement({ uei: 'ZZTEST000001', uploadDocumentId: 'u1', targetAgency: 'Department of the Navy' }, d);
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.notes.before).toEqual(['ISO 9001 registered', 'Supported the Navy on a $2,000,000 effort']);
    expect(r.notes.kept.map((k) => k.text)).toEqual(['ISO 9001 registered.']);
    expect(r.notes.tailored).toBe(true);
    const poc = (r.model.sections.find((s) => s.heading === 'Point of Contact')!.blocks[0] as { items: Array<{ text: string; cites: string[] }> }).items;
    expect(poc[0]).toEqual({ text: 'Name: Jordan Example', claim: 'fact', cites: ['s-upload'] });
    expect(r.model.sources.find((s) => s.id === 's-upload')).toMatchObject({ kind: 'upload', recordId: 'u1' });
  });
});

describe('the composed statement passes its own grade (structure + content)', () => {
  it('Company Data reads "Label: value" and is cited; no grade failures on a full run', async () => {
    const { gradeRebuiltStatement } = await import('./grade');
    const r = await rebuildCapabilityStatement({ uei: 'ZZTEST000001' }, deps());
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(gradeRebuiltStatement(r.model)).toEqual({ pass: true, failures: [] });
  });
});
