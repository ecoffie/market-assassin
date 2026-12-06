/** Capability Statement v1: the first named, versioned recipe (recipes as product). */
import { describe, it, expect } from 'vitest';
import { RECIPES, gradeCapabilityStatement, CAPABILITY_STATEMENT_SECTIONS, type CsModel } from './recipes';
import { HELP_ENTRIES } from './help-answers';
import { CREATE_DOCUMENT_TOOL_DEF } from '@/lib/chat/generate-document-tool';

const R = RECIPES.capability_statement;
const good = (): CsModel => ({
  kind: 'capability_statement',
  title: 'Northwind Federal Partners Capability Statement',
  subtitle: 'Facility maintenance for VA medical centers, with on-site crews in three states',
  sections: [
    { heading: 'Core Competencies', blocks: [{ type: 'list', items: ['HVAC maintenance', 'Janitorial services for VA clinics', 'Grounds care'] }] },
    { heading: 'Past Performance', blocks: [{ type: 'table', columns: ['Agency', 'Work', 'Value'], rows: [['VA', 'Clinic janitorial', '$412,000']], cites: ['s1'] }] },
    { heading: 'Differentiators', blocks: [{ type: 'list', items: ['Crews within one hour of each VA site'] }] },
    { heading: 'Company Data', blocks: [{ type: 'list', items: ['UEI: ABCDEFGH1234', 'NAICS: 561720 (primary)'], cites: ['sam'] }] },
    { heading: 'Point of Contact', blocks: [{ type: 'list', items: ['Name: Pat Lee', 'Email: pat@northwind.example'] }] },
  ],
});

describe('Capability Statement v1 recipe contract', () => {
  it('is named and versioned, with its inputs, output bar and "what it won\'t do"', () => {
    expect(R).toMatchObject({ id: 'capability_statement', name: 'Capability Statement v1', version: '1', priority: 'high' });
    expect(R.inputs!.map((i) => i.name)).toEqual(['uei', 'naics_codes', 'target_agency']);
    expect(R.inputs!.find((i) => i.name === 'uei')!.required).toBe(true);
    expect(R.output).toEqual(['core_competencies', 'past_performance', 'differentiators', 'company_data', 'point_of_contact']);
    expect(R.wontDo).toMatch(/will not invent past performance, award values, certifications or eligibility, will not present a certification the SAM record does not show as current/);
  });
  it('steps: SAM entity, award history, keywords, and the target agency (skipped, never guessed, when none is named)', () => {
    expect(R.steps.map((s) => `${s.id}:${s.tool}`)).toEqual(['sam:lookup_sam_entity', 'awards:get_contractor_award_history', 'keywords:derive_company_keywords', 'agency:get_agency_intel']);
    const agency = R.steps.find((s) => s.id === 'agency')!;
    expect(agency.args!({ question: 'q', profile: {} }, {})).toEqual({ skip: 'no target agency: the statement is general, not tailored' });
    expect(agency.args!({ question: 'q', profile: {}, targetAgency: 'Department of Veterans Affairs' }, {})).toEqual({ args: { agency: 'Department of Veterans Affairs' } });
  });
  it('the bar is the same five sections the help answer teaches and create_document builds', () => {
    expect([...CAPABILITY_STATEMENT_SECTIONS]).toEqual(['Core Competencies', 'Past Performance', 'Differentiators', 'Company Data', 'Point of Contact']);
    expect(JSON.stringify(CREATE_DOCUMENT_TOOL_DEF)).toMatch(/'Core Competencies' .* 'Past Performance' .* 'Differentiators' .* 'Company Data' .* 'Point of Contact'/);
    expect(HELP_ENTRIES.write_capability_statement.answer).toMatch(/Core competencies.*Past performance.*Differentiators.*Company data.*Tailored/s);
  });
});

describe('gradeCapabilityStatement: grades a run\'s structure', () => {
  it('a well-formed, tailored statement passes', () => {
    expect(gradeCapabilityStatement(good(), { companyName: 'Northwind Federal Partners', targetAgency: 'VA' })).toEqual({ pass: true, failures: [] });
  });
  it('wrong or missing sections, too many items, a bad table, unsourced company data, dates and no tailoring all fail', () => {
    const m = good();
    m.title = 'Company overview';
    m.subtitle = '';
    m.sections![0].blocks![0].items = Array.from({ length: 9 }, (_, i) => `Competency ${i}`);
    m.sections![1].blocks![0] = { type: 'table', columns: ['Client', 'Value'], rows: [[1], [2], [3], [4], [5]] };
    m.sections![3].blocks![0] = { type: 'list', items: ['UEI ABCDEFGH1234'] };
    m.sections![4].blocks!.push({ type: 'paragraph', text: 'Updated 2026-11-28' });
    const g = gradeCapabilityStatement(m, { companyName: 'Northwind Federal Partners', targetAgency: 'Department of the Navy' });
    expect(g.pass).toBe(false);
    for (const want of [/title is not/, /no one-line value statement/, /more than 8 core competencies/, /columns must be Agency \| Work \| Value/, /more than 4 past performance rows/, /cites no source/, /"Label: value"/, /no dates/, /not tailored to Department of the Navy/]) {
      expect(g.failures.some((x) => want.test(x)), String(want)).toBe(true);
    }
  });
  it('Company Data is cited when every item cites a source (real DocModel bullets), and not when one item has none', () => {
    const m = good();
    m.sections![3].blocks![0] = { type: 'bullets', items: [{ text: 'UEI: ABCDEFGH1234', cites: ['sam'] }, { text: 'CAGE: 0AB12', cites: ['sam'] }] };
    expect(gradeCapabilityStatement(m).failures.some((x) => /cites no source/.test(x))).toBe(false);
    m.sections![3].blocks![0] = { type: 'bullets', items: [{ text: 'UEI: ABCDEFGH1234', cites: ['sam'] }, { text: 'CAGE: 0AB12' }] };
    expect(gradeCapabilityStatement(m).failures.some((x) => /cites no source/.test(x))).toBe(true);
  });
  it('an empty Company Data section fails (no blocks, or a block with no items even when it cites)', () => {
    const m = good();
    m.sections![3].blocks = [];
    expect(gradeCapabilityStatement(m).failures).toContain('Company Data is empty');
    m.sections![3].blocks = [{ type: 'bullets', items: [], cites: ['sam'] }];
    expect(gradeCapabilityStatement(m).failures).toContain('Company Data is empty');
  });
  it('an executive summary or "How to read this" section fails, and so does a reordered set of sections', () => {
    const m = good();
    m.sections = [m.sections![1], m.sections![0], ...m.sections!.slice(2), { heading: 'Executive Summary', blocks: [] }];
    const g = gradeCapabilityStatement(m);
    expect(g.failures.some((x) => /sections must be exactly/.test(x))).toBe(true);
    expect(g.failures.some((x) => /executive summary/.test(x))).toBe(true);
  });
});
