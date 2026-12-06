import { describe, expect, it } from 'vitest';
import {
  draftGold,
  findAnchorCandidates,
  guessCategory,
  sampleCandidates,
  sentenceSpans,
  sha256,
  validateGold,
  type GoldFile,
  type PackageSnapshot,
  type SnapshotDocument,
} from './gold';

const BASE =
  'SECTION E INSTRUCTIONS\n\n' +
  'Offerors shall submit a technical volume not to exceed ten (10) pages. ' +
  'The Government will evaluate past performance on recency and relevance. ' +
  'This paragraph is background and imposes nothing on anyone at all here. ' +
  'The contractor shall maintain general liability insurance of at least $500,000.';

const doc = (id: string, text: string): SnapshotDocument => ({ document_id: id, filename: `${id}.docx`, text, doc_kind: null, role: 'attachment' });
const snap = (docs: SnapshotDocument[]): PackageSnapshot => ({
  notice_id: 'n1', solicitation_number: 'W1', title: 'Test', notice_type: 'Solicitation', fetched_at: '2025-03-01T00:00:00Z', documents: docs,
});
const gold = (over: Partial<GoldFile> = {}): GoldFile => ({
  notice_id: 'n1', solicitation_number: 'W1', label: 'Test', notice_type: 'Solicitation', built: '2025-03-01', method: 'm',
  selection: { source: 'sam_opportunities_public_sample', rule: 'test sample', seed: 't' },
  reviewed_by: 'Reviewer', reviewed_at: '2025-03-01',
  documents: [{ document_id: 'd1', filename: 'd1.docx', sha256: sha256(BASE), chars: BASE.length }],
  anchors: [{ id: 'A01', document_id: 'd1', category: 'submission', sentence: 'Offerors shall submit a technical volume not to exceed ten (10) pages.' }],
  ...over,
});

describe('validateGold', () => {
  it('resolves each anchor to its character range', () => {
    const v = validateGold(gold(), snap([doc('d1', BASE)]));
    expect(v.errors).toEqual([]);
    expect(v.anchors[0].char_start).toBe(BASE.indexOf('Offerors shall'));
    expect(v.anchors[0].char_end - v.anchors[0].char_start).toBe(70);
  });

  it('refuses a snapshot whose text changed since the gold was built', () => {
    const v = validateGold(gold(), snap([doc('d1', BASE + ' Amended.')]));
    expect(v.ok).toBe(false);
    expect(v.errors.join()).toMatch(/text changed/);
  });

  it('refuses a package that gained or lost a document, even one with no anchor', () => {
    const extra = doc('d2', 'Attachment 2: wage determination.');
    const added = validateGold(gold(), snap([doc('d1', BASE), extra]));
    expect(added.ok).toBe(false);
    expect(added.errors.join()).toMatch(/d2.*not pinned/);
    const pinnedBoth = gold({ documents: [...gold().documents, { document_id: 'd2', filename: 'd2.docx', sha256: sha256(extra.text), chars: extra.text.length }] });
    expect(validateGold(pinnedBoth, snap([doc('d1', BASE), extra])).ok).toBe(true);
    expect(validateGold(pinnedBoth, snap([doc('d1', BASE), { ...extra, text: extra.text + ' Rev 2.' }])).errors.join()).toMatch(/text changed/);
    expect(validateGold(pinnedBoth, snap([doc('d1', BASE)])).ok).toBe(false);
  });

  it('refuses an anchor that is not an exact substring, is ambiguous, or has a bad category', () => {
    const text = 'The vendor shall deliver within 30 days of award. The vendor shall deliver within 30 days of award.';
    const g = gold({
      documents: [{ document_id: 'd1', filename: 'd1.docx', sha256: sha256(text), chars: text.length }],
      anchors: [
        { id: 'A01', document_id: 'd1', category: 'technical', sentence: 'The vendor shall deliver within 30 days of award.' },
        { id: 'A02', document_id: 'd1', category: 'technical', sentence: 'The vendor must deliver within thirty days of award.' },
        { id: 'A02', document_id: 'd1', category: 'bogus' as never, sentence: 'The vendor shall deliver within 30 days of award. The' },
      ],
    });
    const errs = validateGold(g, snap([doc('d1', text)])).errors.join('\n');
    expect(errs).toMatch(/A01: sentence occurs more than once/);
    expect(errs).toMatch(/A02: sentence is not an exact substring/);
    expect(errs).toMatch(/duplicate anchor id A02/);
    expect(errs).toMatch(/category "bogus"/);
  });
});

describe('candidate proposer', () => {
  it('splits sentences without changing the bytes', () => {
    const spans = sentenceSpans(BASE);
    for (const s of spans) expect(BASE.slice(s.start, s.end)).toBe(BASE.slice(s.start, s.end).trim());
    expect(spans.map((s) => BASE.slice(s.start, s.end))).toContain('The Government will evaluate past performance on recency and relevance.');
  });

  it('keeps obligation sentences and drops headings and background', () => {
    const found = findAnchorCandidates([doc('d1', BASE)]).map((c) => c.sentence);
    expect(found).toEqual([
      'Offerors shall submit a technical volume not to exceed ten (10) pages.',
      'The Government will evaluate past performance on recency and relevance.',
      'The contractor shall maintain general liability insurance of at least $500,000.',
    ]);
  });

  it('guesses a starting category from keywords', () => {
    expect(guessCategory('The Government will evaluate past performance on recency.')).toBe('evaluation');
    expect(guessCategory('Quotes shall be emailed by the closing date.')).toBe('submission');
    expect(guessCategory('The contractor shall maintain insurance.')).toBe('admin');
  });

  it('samples across documents and through each document, deterministically', () => {
    const big = Array.from({ length: 40 }, (_, i) => `Item ${i}: the contractor shall perform task number ${i} as written.`).join(' ');
    const small = 'Offerors must submit two signed copies of the price schedule with the quote.';
    const cands = findAnchorCandidates([doc('big', big), doc('small', small)]);
    const pick = sampleCandidates(cands, 10);
    expect(pick).toHaveLength(10);
    expect(pick.filter((c) => c.document_id === 'small')).toHaveLength(1);
    const bigPos = pick.filter((c) => c.document_id === 'big').map((c) => c.position);
    expect(Math.min(...bigPos)).toBeLessThan(0.15);
    expect(Math.max(...bigPos)).toBeGreaterThan(0.85);
    expect(sampleCandidates(cands, 10)).toEqual(pick);
  });

  it('drafts an unreviewed gold file that validates against its own snapshot', () => {
    const s = { ...snap([doc('d1', BASE)]), selection: { source: 'sam_opportunities_public_sample', rule: 'test sample', seed: 't' } };
    const g = draftGold(s, s.documents, 20, '2025-03-01');
    expect(g.reviewed_by).toBeNull();
    expect(g.anchors).toHaveLength(3);
    expect(g.selection).toEqual(s.selection);
    expect(validateGold(g, s).ok).toBe(true);
  });
  it('a snapshot without public selection provenance drafts a gold file that cannot validate', () => {
    const s = snap([doc('d1', BASE)]);
    expect(validateGold(draftGold(s, s.documents, 20, '2025-03-01'), s).errors.join('\n')).toMatch(/not a public selection rule/);
  });
});
