import { describe, it, expect } from 'vitest';
import { rebuildNotesMarkdown, notesFileName, dropReasonText } from './notes-file';
import type { RebuildNotes } from './compose';

const NOTES: RebuildNotes = {
  history: 'Thin federal award history (2 awards found)',
  tailored: false,
  kept: [{ field: 'competencies', text: 'Help desk support for Veterans Affairs.', sources: ['award:CONT_AWD_B_3600'] }],
  dropped: [
    { field: 'competencies', text: 'Holds a $49M contract with the Army.', reason: 'uncited_number', detail: '49000000' },
    { field: 'differentiators', text: 'A self-certified SDVOSB.', reason: 'self_certified' },
  ],
  pastPerformance: [{ agency: 'Department of Veterans Affairs', work: 'Help desk support', value: '$480,000 obligated', source: 'https://www.usaspending.gov/award/CONT_AWD_B_3600' }],
  facts: [{ id: 'sam.uei', text: 'UEI: ZZTEST000001', source: 'sam_entity', url: null }],
  before: ['We are world-class — trusted by everyone'],
  wontDo: ["It doesn't predict wins."],
  certificationRecords: [{ text: '8(a): SBA-certified (active SBA record)', sbaRecordExit: '2031-01-01' }],
};

describe('rebuild notes file', () => {
  const md = rebuildNotesMarkdown('Example Systems LLC Capability Statement', NOTES);
  it('carries before, after with sources, past performance, removed with plain reasons, facts and limits', () => {
    expect(md).toContain('# Rebuild notes: Example Systems LLC Capability Statement');
    expect(md).toContain('**Award history:** Thin federal award history (2 awards found).');
    expect(md).toContain('**Not tailored:**');
    expect(md).toContain('Sources: award:CONT_AWD_B_3600');
    expect(md).toContain('$480,000 obligated');
    expect(md).toContain('removed because it stated a number no cited fact carries (49000000)');
    expect(md).toContain('removed because it said "self-certified"');
    expect(md).toContain('(SBA record valid through 2031-01-01)'); // notes only, never the statement
    expect(md).toContain("It doesn't predict wins.");
  });
  it('no em or en dashes, even when the customer\'s own text had one', () => {
    expect(md).not.toMatch(/[—–]/);
  });
  it('empty sections say so plainly, never a blank or a zero', () => {
    const empty = rebuildNotesMarkdown('X Capability Statement', { ...NOTES, history: 'Award history could not be checked', kept: [], dropped: [], pastPerformance: [], before: null });
    expect(empty).toContain('Award history could not be checked');
    expect(empty).toContain('- None provided.');
    expect(empty).toContain('- Nothing could be written from the facts on record.');
    expect(empty).toContain('placeholder for you to fill');
    expect(empty).toContain('- Nothing was removed.');
  });
  it('file name and reason text', () => {
    expect(notesFileName('Example Systems LLC Capability Statement')).toBe('Example-Systems-LLC-rebuild-notes.md');
    expect(dropReasonText('award_value_without_label')).toMatch(/without its label/);
  });
});
