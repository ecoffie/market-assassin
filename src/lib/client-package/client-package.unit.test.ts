import { describe, it, expect, vi } from 'vitest';
import { validateDocModel } from '@/lib/documents/validate';
import { DOC_SCHEMA, type DocModel } from '@/lib/documents/model';
import { plannedRecipe, recipeRef, runRecipe, stampRecipe, REASON_FAILED_CHECKS, REASON_UNAVAILABLE, type Recipe } from './recipes';
import { CLIENT_PACKAGE_V1, buildPackageIndex, indexRowFor } from './package';
import { gradeRebuiltStatement } from '@/lib/capstat-rebuild/grade';

const MODEL: DocModel = {
  schema: DOC_SCHEMA, kind: 'capability_statement', title: 'Example Systems LLC Capability Statement', subtitle: 'Builds applications for the Army.', date: '2026-11-29',
  sources: [{ id: 's-sam', kind: 'tool', label: 'SAM', recordId: 'ZZTEST000001' }, { id: 's-a', kind: 'usaspending', label: 'Award', recordId: 'CONT_AWD_A' }],
  sections: [
    { id: 'c', heading: 'Core Competencies', blocks: [{ type: 'bullets', id: 'b1', items: [{ text: 'Application development for the Army.', claim: 'fact', cites: ['s-a'] }] }] },
    { id: 'p', heading: 'Past Performance', blocks: [{ type: 'table', id: 't', claim: 'fact', cites: ['s-a'], columns: [{ key: 'a', label: 'Agency' }, { key: 'w', label: 'Work' }, { key: 'v', label: 'Value' }], rows: [{ a: 'Department of the Army', w: 'Apps', v: '$1,200,000 obligated' }] }] },
    { id: 'd', heading: 'Differentiators', blocks: [{ type: 'bullets', id: 'b2', items: [{ text: '8(a): SBA-certified (active SBA record)', claim: 'fact', cites: ['s-sam'] }] }] },
    { id: 'cd', heading: 'Company Data', blocks: [{ type: 'bullets', id: 'b3', items: [{ text: 'UEI: ZZTEST000001', claim: 'fact', cites: ['s-sam'] }] }] },
    { id: 'pc', heading: 'Point of Contact', blocks: [{ type: 'bullets', id: 'b4', items: [{ text: 'Name: Pat Example', claim: 'fact', cites: ['s-sam'] }] }] },
  ],
} as DocModel;

describe('recipe registry', () => {
  it('a recipe version is written id@version and stamped in stored metadata (never printed)', () => {
    const r = { id: 'capability_statement' as const, version: 1 };
    expect(recipeRef(r)).toBe('capability_statement@1');
    const m = stampRecipe(MODEL, r, { packageId: 'pkg-1', clientWorkspaceId: 'ws-1', uei: 'ZZTEST000001' });
    expect(m.meta?.recipe).toEqual({ id: 'capability_statement', version: 1, packageId: 'pkg-1', clientWorkspaceId: 'ws-1', uei: 'ZZTEST000001' });
    expect(JSON.stringify(m.sections)).not.toContain('pkg-1');
  });

  it('runRecipe: a skip, a thrown error and a failed grade are each "not built" with a reason; nothing is ever half-built', async () => {
    const ok: Recipe = { id: 'capability_statement', version: 1, name: 'X', skipReason: () => null, run: async () => ({ status: 'built', model: MODEL, grade: { pass: true, failures: [] } }) };
    expect((await runRecipe(ok, { uei: 'ZZTEST000001' }, {})).status).toBe('built');
    expect(await runRecipe({ ...ok, skipReason: () => 'no requirement' }, { uei: 'ZZTEST000001' }, {})).toEqual({ status: 'not_built', reason: 'no requirement' });
    // Customer-facing reason is fixed and plain; the technical detail is kept for logs only.
    const thrown = await runRecipe({ ...ok, run: async () => { throw new Error('bq down: secret-host:5432'); } }, { uei: 'ZZTEST000001' }, {});
    expect(thrown).toEqual({ status: 'not_built', reason: REASON_UNAVAILABLE, detail: 'bq down: secret-host:5432' });
    const failed = await runRecipe({ ...ok, run: async () => ({ status: 'built', model: MODEL, grade: { pass: false, failures: ['a date prints (2025)'] } }) }, { uei: 'ZZTEST000001' }, {});
    expect(failed).toEqual({ status: 'not_built', reason: REASON_FAILED_CHECKS, detail: 'a date prints (2025)' });
  });

  it('a planned recipe never runs and says why', async () => {
    const p = plannedRecipe('prime_list', 'Prime list', 'waiting on a template');
    const run = vi.spyOn(p, 'run');
    expect(await runRecipe(p, { uei: 'ZZTEST000001' }, {})).toEqual({ status: 'not_built', reason: 'waiting on a template' });
    expect(run).not.toHaveBeenCalled();
  });
});

describe('v1 section list (Eric decisions)', () => {
  it('capstat first and real; PAE absent; requirement MRR skipped without a requirement', () => {
    expect(CLIENT_PACKAGE_V1.map((r) => r.id)).toEqual(['capability_statement', 'company_market_report', 'requirement_mrr', 'prime_list', 'dsbs_profile', 'action_plan', 'how_they_buy_now']);
    expect(CLIENT_PACKAGE_V1[0]!.version).toBe(1);
    expect(CLIENT_PACKAGE_V1.some((r) => /pae/i.test(r.id))).toBe(false);
    const mrr = CLIENT_PACKAGE_V1.find((r) => r.id === 'requirement_mrr')!;
    expect(mrr.skipReason({ uei: 'ZZTEST000001' })).toBe('no specific requirement was given');
    // Client-facing: no internal names or process words in any reason.
    for (const r of CLIENT_PACKAGE_V1) {
      const reason = r.skipReason({ uei: 'ZZTEST000001', requirement: {} }) ?? '';
      expect(reason).not.toMatch(/eric|template|wired|de-identified/i);
    }
  });
});

describe('package index document', () => {
  it('lists every section with status, recipe version and the reason for each not-built one; valid DocModel', () => {
    const rows = [
      indexRowFor(CLIENT_PACKAGE_V1[0]!, { status: 'built', documentId: 'd1', version: 2 }),
      indexRowFor(CLIENT_PACKAGE_V1[3]!, { status: 'not_built', reason: 'waiting on a template' }),
    ];
    const m = buildPackageIndex({ clientName: 'Example Systems LLC', packageId: 'pkg-1', rows, today: '2026-11-29' });
    expect(validateDocModel(m).ok).toBe(true);
    expect(m.subtitle).toBe('1 of 2 sections built in this run');
    const t = m.sections[0]!.blocks[0] as unknown as { rows: Array<Record<string, string>> };
    expect(t.rows[0]).toMatchObject({ s: 'Capability statement', st: 'Built (version 2)', v: 'capability_statement@1' });
    expect(t.rows[1]).toMatchObject({ s: 'Prime list', st: 'Not built', v: 'prime_list@0', n: 'waiting on a template' });
  });
});

describe('gradeRebuiltStatement', () => {
  it('a clean statement passes; a date, an em dash, self-certified, a stray SBA-certified or an unlabelled value fail', () => {
    expect(gradeRebuiltStatement(MODEL)).toEqual({ pass: true, failures: [] });
    const withText = (t: string) => ({ ...MODEL, subtitle: t } as DocModel);
    expect(gradeRebuiltStatement(withText('Since 2015, applications.')).failures.join()).toMatch(/a date prints/);
    expect(gradeRebuiltStatement(withText('Apps — fast.')).failures.join()).toMatch(/dash/);
    expect(gradeRebuiltStatement(withText('A self-certified SDVOSB.')).failures.join()).toMatch(/self-certified/);
    expect(gradeRebuiltStatement(withText('An SBA-certified HUBZone firm.')).failures.join()).toMatch(/SBA-certified/);
    const unlabelled = JSON.parse(JSON.stringify(MODEL)) as DocModel;
    (unlabelled.sections[1]!.blocks[0] as unknown as { rows: Array<Record<string, string>> }).rows[0]!.v = '$49,000,000';
    expect(gradeRebuiltStatement(unlabelled).failures.join()).toMatch(/no label/);
  });
  it('an empty Company Data section fails, and so does a citation to a source that does not exist', () => {
    const empty = JSON.parse(JSON.stringify(MODEL)) as DocModel;
    empty.sections[3]!.blocks = [];
    expect(gradeRebuiltStatement(empty).failures).toContain('Company Data is empty');
    const emptyItems = JSON.parse(JSON.stringify(MODEL)) as DocModel;
    (emptyItems.sections[3]!.blocks[0] as unknown as { items: unknown[] }).items = [];
    expect(gradeRebuiltStatement(emptyItems).failures).toContain('Company Data is empty');
    const dangling = JSON.parse(JSON.stringify(MODEL)) as DocModel;
    (dangling.sections[3]!.blocks[0] as unknown as { items: Array<{ cites: string[] }> }).items[0]!.cites = ['s-nowhere'];
    expect(gradeRebuiltStatement(dangling).failures).toContain('a citation points to no declared source');
  });
  it('no award rows: the empty Past Performance (renderer placeholder) is excused, nothing else is', () => {
    const empty = JSON.parse(JSON.stringify(MODEL)) as DocModel;
    empty.sections[1]!.blocks = [];
    expect(gradeRebuiltStatement(empty).pass).toBe(true);
  });
});

describe('capability_statement@1 end to end (fake reads): the composed statement passes its own grade', () => {
  it('built, graded clean, and nothing is saved by the recipe itself', async () => {
    const { CAPABILITY_STATEMENT_RECIPE } = await import('./capstat-recipe');
    const entity = {
      ueiSAM: 'ZZTEST000001', cageCode: '0ZZ01', legalBusinessName: 'Example Systems LLC', registrationStatus: 'Active', isActive: true, primaryNaics: '541512',
      naicsList: [{ naicsCode: '541512', isPrimary: true }], pscList: [{ pscCode: 'DA01' }], businessTypes: ['Service-Disabled Veteran-Owned Small Business'],
      pointsOfContact: [{ name: 'Pat Example', email: 'pat@example.com', type: 'Electronic' }],
      certificationStatus: [{ program: '8(a)', status: 'active', basis: 'sam_sba_certification_list', source_label: 'SAM', sam_codes: ['A6'], entry_date: '2022-01-01', exit_date: '2031-01-01', reasons: [] }],
    };
    const awards = [{ awardId: 'CONT_AWD_A_9700', piid: 'W91ZZZ20C0001', agency: 'Department of Defense', subAgency: 'Department of the Army', description: 'Application development', naics: '541512', obligated: 1_200_000, end: '2024-01-01' }];
    const res = await CAPABILITY_STATEMENT_RECIPE.run({ uei: 'ZZTEST000001' }, {
      sam: async () => entity as never,
      awards: async () => ({ history: { state: 'known', awards }, totalAwards: 12 }),
      upload: async () => null,
      writer: async () => JSON.stringify({
        value_statement: [{ text: 'Example Systems builds applications for the Army ($1.2M obligated).', cites: ['award.CONT_AWD_A_9700'] }],
        competencies: [{ text: 'Application development for the Army.', cites: ['award.CONT_AWD_A_9700'] }],
        differentiators: [{ text: '8(a): SBA-certified (active SBA record).', cites: ['sam.cert.8-a'] }],
      }),
      today: () => '2026-11-29',
    });
    expect(res.status).toBe('built');
    if (res.status !== 'built') return;
    expect(res.grade).toEqual({ pass: true, failures: [] });
    expect(validateDocModel(res.model).ok).toBe(true);
  });
});
