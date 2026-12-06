/**
 * An amendment changes the base solicitation (#3106): its passage must never be crowded out by base-RFP passages that
 * merely match more words, and the latest amendment leads.
 */
import { describe, it, expect } from 'vitest';
import { amendmentNumber, isQaCompanion, selectPursuitDocExcerpts, MAX_EXCERPTS } from './pursuit-doc-excerpts';

const pad = (s: string) => s + ' '.repeat(10) + 'x'.repeat(480); // one passage per 500-char chunk
const base = { filename: 'RFP_Base.pdf', doc_kind: 'solicitation', extracted_text: Array.from({ length: 8 }, (_, i) => pad(`Section L.${i}: the technical volume page limit is 25 pages for the proposal volume.`)).join('') };
const amd1 = { filename: 'Amendment 0001.pdf', doc_kind: 'amendment', extracted_text: pad('Amendment 0001: the page limit is changed to 30 pages.') };
const amd2 = { filename: 'Amendment 0002.pdf', doc_kind: 'amendment', extracted_text: pad('Amendment 0002: the page limit is changed to 35 pages.') };

describe('amendment-first excerpt ranking', () => {
  it('six strongly matching base passages do not crowd out the amendment that changed the page limit', () => {
    const { excerpts } = selectPursuitDocExcerpts([base, amd1], 'What is the technical volume page limit for the proposal?');
    expect(excerpts.length).toBeLessThanOrEqual(MAX_EXCERPTS);
    expect(excerpts[0]).toMatchObject({ filename: 'Amendment 0001.pdf', amendment: 1 });
    expect(excerpts.some((e) => /30 pages/.test(e.text))).toBe(true);
  });
  it('the latest amendment leads', () => {
    const { excerpts } = selectPursuitDocExcerpts([base, amd1, amd2], 'page limit');
    expect(excerpts[0]).toMatchObject({ filename: 'Amendment 0002.pdf', amendment: 2 });
    expect(excerpts[1]).toMatchObject({ filename: 'Amendment 0001.pdf', amendment: 1 });
  });
  it('without an amendment, ranking is unchanged (no amendment field)', () => {
    const { excerpts } = selectPursuitDocExcerpts([base], 'page limit');
    expect(excerpts.every((e) => e.amendment === undefined)).toBe(true);
  });
  it('amendmentNumber reads common filenames', () => {
    expect(amendmentNumber({ filename: 'Amendment 0003.pdf', doc_kind: 'amendment' })).toBe(3);
    expect(amendmentNumber({ filename: 'W912_Amd_2.pdf' })).toBe(2);
    expect(amendmentNumber({ filename: 'notes.pdf', doc_kind: 'amendment' })).toBe(0);
    expect(amendmentNumber({ filename: 'RFP_Base.pdf', doc_kind: 'solicitation' })).toBeNull();
    expect(amendmentNumber({ filename: 'A0002.pdf' })).toBe(2);            // SAM-style id, no doc_kind
    expect(amendmentNumber({ filename: 'Attachment A1.pdf' })).toBeNull(); // a bare A1 is an attachment
    expect(amendmentNumber({ filename: 'Attachment A0002.pdf', doc_kind: 'attachment' })).toBeNull(); // classified: never promoted
  });
  it('an incidental mention in the newest amendment cannot hide the amendment that governs (one slot per amendment, relevance first)', () => {
    const governing = { filename: 'Amendment 0001.pdf', doc_kind: 'amendment', extracted_text: pad('Amendment 0001: the technical volume page limit is changed to 30 pages.') };
    const incidental = { filename: 'Amendment 0002.pdf', doc_kind: 'amendment', extracted_text: pad('Amendment 0002: cover letter page limit is one page.') + pad('Amendment 0002: past performance page limit unchanged.') };
    const { excerpts } = selectPursuitDocExcerpts([base, governing, incidental], 'What is the technical volume page limit?');
    expect(excerpts.some((e) => /changed to 30 pages/.test(e.text))).toBe(true);
    expect(excerpts.filter((e) => e.filename === 'Amendment 0002.pdf').length).toBeLessThanOrEqual(1);
  });
  it('two files of the SAME numbered amendment take at most one reserved slot', () => {
    const governing = { filename: 'Amendment 0001.pdf', doc_kind: 'amendment', extracted_text: pad('Amendment 0001: the technical volume page limit is changed to 30 pages.') };
    const a2 = { filename: 'Amendment 0002.pdf', doc_kind: 'amendment', extracted_text: pad('Amendment 0002: technical volume page limit note, cover letter excluded.') };
    const a2qa = { filename: 'Amendment 0002 - Q&A.pdf', doc_kind: 'qa', extracted_text: pad('Amendment 0002 Q&A: technical volume page limit question answered, see L.4.') };
    const { excerpts } = selectPursuitDocExcerpts([base, governing, a2, a2qa], 'What is the technical volume page limit?');
    expect(excerpts.some((e) => /changed to 30 pages/.test(e.text))).toBe(true);
  });
  it('the newest amendment is never squeezed out by older ones that match more words', () => {
    const a1 = { filename: 'Amendment 0001.pdf', doc_kind: 'amendment', extracted_text: pad('Amendment 0001: technical volume page limit technical volume page limit.') };
    const a2 = { filename: 'Amendment 0002.pdf', doc_kind: 'amendment', extracted_text: pad('Amendment 0002: technical volume page limit technical volume page limit.') };
    const a3 = { filename: 'Amendment 0003.pdf', doc_kind: 'amendment', extracted_text: pad('Amendment 0003: Page limit is now 35 pages.') };
    const { excerpts } = selectPursuitDocExcerpts([base, a1, a2, a3], 'What is the technical volume page limit?');
    expect(excerpts[0]).toMatchObject({ filename: 'Amendment 0003.pdf', amendment: 3 });
  });
  it('within one amendment, the amendment document beats its companion Q&A', () => {
    const a2 = { filename: 'Amendment 0002.pdf', doc_kind: 'amendment', extracted_text: pad('Amendment 0002: Page limit is now 35 pages.') };
    const a2qa = { filename: 'Amendment 0002 - Q&A.pdf', doc_kind: 'qa', extracted_text: pad('Q&A for Amendment 0002: technical volume page limit, see Section L.') };
    const { excerpts } = selectPursuitDocExcerpts([base, a2, a2qa], 'What is the technical volume page limit?');
    expect(excerpts[0]).toMatchObject({ filename: 'Amendment 0002.pdf' });
  });
  // Codex pre-check on #3109 (round 2).
  it('an amendment that changes TWO details keeps both passages ahead of stronger base matches', () => {
    const baseBoth = { filename: 'RFP_Base.pdf', doc_kind: 'solicitation', extracted_text: Array.from({ length: 8 }, (_, i) => pad(`Section L.${i}: technical volume page limit is 25 pages; proposal deadline is Monday.`)).join('') };
    const a2 = { filename: 'Amendment 0002.pdf', doc_kind: 'amendment', extracted_text: pad('Amendment 0002: the page limit is changed to 35 pages.') + pad('Amendment 0002: the proposal deadline moves to Friday.') };
    const { excerpts } = selectPursuitDocExcerpts([baseBoth, a2], 'What is the page limit and the deadline?');
    expect(excerpts.some((e) => /35 pages/.test(e.text))).toBe(true);
    expect(excerpts.some((e) => /moves to Friday/.test(e.text))).toBe(true);
  });
  it('a Q&A companion the classifier labels "amendment" still ranks below the official amendment', () => {
    const a2 = { filename: 'Amendment 0002.pdf', doc_kind: 'amendment', extracted_text: pad('Amendment 0002: Page limit is now 35 pages.') };
    const a2qa = { filename: 'Amendment 0002 - Q&A.pdf', doc_kind: 'amendment', extracted_text: pad('Q&A for Amendment 0002: technical volume page limit question, see Section L.') };
    const { excerpts } = selectPursuitDocExcerpts([base, a2, a2qa], 'What is the technical volume page limit?');
    expect(excerpts[0]).toMatchObject({ filename: 'Amendment 0002.pdf' });
    expect(isQaCompanion({ filename: 'Amendment 0002 - Q&A.pdf', doc_kind: 'amendment' })).toBe(true);
    expect(isQaCompanion({ filename: 'Amd 3 Questions and Answers.pdf' })).toBe(true);
    expect(isQaCompanion({ filename: 'Amendment 0002.pdf', doc_kind: 'amendment' })).toBe(false);
  });
  it('"Mod 0002" / "Modification 3" carry their number, so the newest leads', () => {
    expect(amendmentNumber({ filename: 'Mod 0002.pdf', doc_kind: 'amendment' })).toBe(2);
    expect(amendmentNumber({ filename: 'Modification_3.pdf' })).toBe(3);
    expect(amendmentNumber({ filename: 'Model 3 drawings.pdf' })).toBeNull();
    const m1 = { filename: 'Amendment 0001.pdf', doc_kind: 'amendment', extracted_text: pad('Amendment 0001: the page limit is changed to 30 pages.') };
    const m2 = { filename: 'Mod 0002.pdf', doc_kind: 'amendment', extracted_text: pad('Mod 0002: the page limit is changed to 35 pages.') };
    expect(selectPursuitDocExcerpts([base, m1, m2], 'page limit').excerpts[0]).toMatchObject({ filename: 'Mod 0002.pdf', amendment: 2 });
  });
  it('"Amendment No. 0004" is numbered; underscore Q&A names are companions; Q&A-only groups never outrank official text', () => {
    expect(amendmentNumber({ filename: 'Amendment No. 0004.pdf', doc_kind: 'amendment' })).toBe(4);
    expect(amendmentNumber({ filename: 'Amd #5.pdf' })).toBe(5);
    expect(isQaCompanion({ filename: 'Amendment 0002 - Questions_and_Answers.pdf', doc_kind: 'amendment' })).toBe(true);
    const a4 = { filename: 'Amendment No. 0004.pdf', doc_kind: 'amendment', extracted_text: pad('Amendment 0004: page limit is now 40 pages.') };
    const qas = [5, 6, 7].map((n) => ({ filename: `Amendment 000${n} - Q&A.pdf`, doc_kind: 'amendment', extracted_text: pad(`Q&A ${n}: technical volume page limit question.`) }));
    const { excerpts } = selectPursuitDocExcerpts([base, a4, ...qas], 'What is the technical volume page limit?');
    expect(excerpts[0]).toMatchObject({ filename: 'Amendment No. 0004.pdf', amendment: 4 });
  });
});
