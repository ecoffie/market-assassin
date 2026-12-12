/**
 * Customer report 2026-12-12: the user pasted corrected Technical text on a supplies RFQ, then
 * drafted the rest. The drafts ignored the edit (unrelated cybersecurity/staffing scope, wrong
 * codes) and "Draft my proposal" overwrote the edited Technical section.
 * These tests pin: the edited text is collected for the request, reaches the v2 prompt as the
 * primary context, and draft-all never redrafts a user-edited section.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';

const { callLLM } = vi.hoisted(() => ({
  callLLM: vi.fn(async (_a: Record<string, unknown>) => ({ text: '{"outlines":[]}', provider: 'stub' })),
}));
vi.mock('@/lib/llm/call-llm', () => ({ callLLM }));
vi.mock('@/lib/rag/retrieve', () => ({ retrieveRagContext: vi.fn(async () => []), formatChunksForPrompt: () => '' }));
vi.mock('./loaders', () => ({
  loadBidderProfile: vi.fn(async () => ({})),
  loadVaultContext: vi.fn(async () => ({ has_any: false })),
  formatProfileForPrompt: () => '', formatVaultForPrompt: () => '', formatEvidenceGapsForPrompt: () => '',
}));

import { buildV2Prompt, generateV2Draft } from './v2';
import { generateAllSections } from './draft-all';
import { collectUserEditedSections, sanitizeUserSections, sanitizeUserSectionIds, MAX_USER_SECTIONS_TOTAL_CHARS, MAX_USER_SECTION_CHARS, formatUserSectionsForPrompt } from './user-sections';
import type { SectionType } from './types';

const RFQ = 'Request for Quotation W912XX-31-Q-0001. Supply 40 each nitrile gloves, NSN 6515-01-000-0000, FOB destination.';
const EDITED_TECH = 'We will deliver 40 boxes of nitrile exam gloves, NSN 6515-01-000-0000, within 14 days ARO, FOB destination.';
const TABS: Array<{ id: SectionType; label: string }> = [
  { id: 'exec_summary', label: 'Exec Summary' },
  { id: 'technical', label: 'Technical' },
  { id: 'pricing', label: 'Pricing' },
];

beforeEach(() => { process.env.GROQ_API_KEY = process.env.GROQ_API_KEY || 'test'; callLLM.mockClear(); });

describe('collectUserEditedSections (request body)', () => {
  it('sends the user-edited Technical text when drafting the Exec Summary', () => {
    const drafts = {
      technical: { draft: EDITED_TECH, userEdited: true },
      pricing: { draft: 'AI pricing draft' }, // fresh AI draft — not user text
    };
    expect(collectUserEditedSections(drafts, TABS, 'exec_summary')).toEqual([
      { sectionType: 'technical', label: 'Technical', text: EDITED_TECH },
    ]);
  });

  it('treats an editor-saved section (has html) as edited, and skips the section being redrafted', () => {
    const drafts = { technical: { draft: EDITED_TECH, html: `<p>${EDITED_TECH}</p>` } };
    expect(collectUserEditedSections(drafts, TABS).map(s => s.sectionType)).toEqual(['technical']);
    expect(collectUserEditedSections(drafts, TABS, 'technical')).toEqual([]);
  });
});

describe('sanitizeUserSections (server input)', () => {
  it('drops unknown section types, empty text and duplicates', () => {
    expect(sanitizeUserSections([
      { sectionType: 'technical', text: EDITED_TECH },
      { sectionType: 'technical', text: 'dup' },
      { sectionType: 'not_a_section', text: 'x' },
      { sectionType: 'pricing', text: '   ' },
    ])).toEqual([{ sectionType: 'technical', label: undefined, text: EDITED_TECH }]);
    expect(sanitizeUserSections('nope')).toEqual([]);
  });
});

describe('v2 prompt uses the edited sections', () => {
  it('the Exec Summary prompt carries the edited Technical text as primary context', async () => {
    const built = await buildV2Prompt({
      email: 'owner@x.com', sectionType: 'exec_summary', sourceText: RFQ,
      userSections: [{ sectionType: 'technical', label: 'Technical', text: EDITED_TECH }],
    });
    expect(built.userPrompt).toContain('PRIMARY SOURCE OF TRUTH');
    expect(built.userPrompt).toContain(EDITED_TECH);
  });

  it('the section being drafted is not fed back as context', () => {
    expect(formatUserSectionsForPrompt([{ sectionType: 'technical', text: EDITED_TECH }], 'technical')).toBe('');
  });

  it('the LLM call for the Exec Summary receives the edited text', async () => {
    callLLM.mockResolvedValueOnce({ text: 'Summary for 40 boxes of nitrile exam gloves.', provider: 'stub' });
    await generateV2Draft({
      email: 'owner@x.com', sectionType: 'exec_summary', sourceText: RFQ,
      userSections: [{ sectionType: 'technical', label: 'Technical', text: EDITED_TECH }],
    });
    expect(String(callLLM.mock.calls[0][0].user)).toContain(EDITED_TECH);
  });
});

describe('draft-all never overwrites a user-edited section', () => {
  it('drafts only the other sections, each with the edited text in its prompt', async () => {
    callLLM.mockImplementation(async (a: Record<string, unknown>) => (
      a.json ? { text: '{"outlines":[]}', provider: 'stub' } : { text: 'Drafted text about nitrile gloves.', provider: 'stub' }
    ));
    const result = await generateAllSections({
      email: 'owner@x.com', sourceText: RFQ,
      sectionTypes: ['exec_summary', 'technical'],
      userSections: [{ sectionType: 'technical', label: 'Technical', text: EDITED_TECH }],
    });
    expect(result.sections.map(s => s.section)).toEqual(['exec_summary']);
    const draftCalls = callLLM.mock.calls.filter(c => !c[0].json);
    expect(draftCalls).toHaveLength(1);
    expect(String(draftCalls[0][0].user)).toContain(EDITED_TECH);
  });

  it('never redrafts any of 5 edited sections that together exceed the prompt budget', async () => {
    callLLM.mockImplementation(async (a: Record<string, unknown>) => (
      a.json ? { text: '{"outlines":[]}', provider: 'stub' } : { text: 'Drafted text.', provider: 'stub' }
    ));
    const edited: SectionType[] = ['exec_summary', 'technical', 'past_performance', 'management', 'pricing'];
    const raw = edited.map(sectionType => ({ sectionType, text: 'x'.repeat(MAX_USER_SECTION_CHARS) }));
    expect(raw.length * MAX_USER_SECTION_CHARS).toBeGreaterThan(MAX_USER_SECTIONS_TOTAL_CHARS);
    expect(sanitizeUserSections(raw).length).toBeLessThan(edited.length);
    expect(sanitizeUserSectionIds(raw)).toEqual(edited);

    const result = await generateAllSections({
      email: 'owner@x.com', sourceText: RFQ,
      sectionTypes: [...edited, 'capabilities'],
      userSections: sanitizeUserSections(raw),
      userEditedIds: sanitizeUserSectionIds(raw),
    });
    const drafted = result.sections.map(s => s.section);
    for (const id of edited) expect(drafted).not.toContain(id);
    expect(drafted).toEqual(['capabilities']);
  });
});
