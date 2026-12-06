/**
 * Pursuit-document excerpts for Ask Mindy — the passages relevant to ONE question,
 * never whole files.
 *
 * Ask Mindy reads a pursuit's stored documents (pursuit_documents.extracted_text, the
 * same text Proposal AI uses) only after strong auth + an ownership check
 * (authorizePursuitRead). Even then it returns bounded excerpts: the model needs the
 * clause that answers the question, and a whole RFP in the transcript is both a
 * disclosure surface and a context-budget problem.
 *
 * Selection is deterministic and explainable: split each document at paragraph
 * boundaries (chunkText, shared with the compliance matrix), score a passage by how
 * many DISTINCT question terms it contains (whole-word match, plural allowed), keep the best few.
 * A passage with no question term is never returned — no filler.
 */
import { chunkText } from '@/lib/proposal/compliance-matrix';

export interface PursuitDocText {
  filename: string;
  doc_kind?: string | null;
  extracted_text: string | null;
}

export interface PursuitDocExcerpt {
  filename: string;
  doc_kind: string | null;
  passage: number;
  matched_terms: string[];
  text: string;
  /** Set when the passage comes from an amendment (its number when the filename carries one, else 0). */
  amendment?: number;
}

/** Amendment detection: doc_kind 'amendment', or a filename like "Amendment 0003" / "Amd_2" / "A0002". */
export function amendmentNumber(d: { filename?: string | null; doc_kind?: string | null }): number | null {
  const fn = String(d.filename || '');
  const named = fn.match(/(?:amendment|amd)[\s_-]*0*(\d+)/i);
  // SAM-style zero-padded amendment ids ("A0002") count even without doc_kind; a bare "A1" is usually an attachment.
  const padded = fn.match(/(?:^|[^A-Za-z0-9])A0(\d{3})(?![0-9])/);
  if (d.doc_kind === 'amendment') return named ? parseInt(named[1], 10) : padded ? parseInt(padded[1], 10) : 0;
  if (named) return parseInt(named[1], 10);
  // The bare padded-id fallback only when the document is unclassified: an explicitly classified attachment, Q&A or
  // template named "A0002" is never promoted to a governing amendment.
  if (padded && !d.doc_kind) return parseInt(padded[1], 10);
  return null;
}

/** Up to this many slots go to matching amendments (one passage each, newest first) before base passages fill the rest. */
export const AMENDMENT_RESERVED = 3;

// 500 = chat's LONG_STRING_CHARS (bound-tool-result.ts): a longer excerpt would be clipped
// mid-passage before the model saw it.
export const EXCERPT_CHARS = 500;
export const MAX_EXCERPTS = 6;
export const MAX_TOTAL_CHARS = 3000;

const STOP = new Set([
  'the', 'and', 'for', 'are', 'what', 'which', 'who', 'how', 'does', 'did', 'this', 'that', 'with', 'from',
  'they', 'their', 'there', 'about', 'into', 'have', 'has', 'any', 'all', 'can', 'will', 'would', 'should',
  'when', 'where', 'why', 'our', 'your', 'you', 'its', 'was', 'were', 'is', 'be', 'it', 'of', 'to', 'in',
  'on', 'or', 'an', 'as', 'at', 'by', 'me', 'my', 'we', 'us', 'say', 'says', 'tell', 'show', 'find', 'need',
  'document', 'documents', 'doc', 'docs', 'rfp', 'solicitation', 'pursuit', 'file', 'files', 'please',
]);

export function questionTerms(question: string): string[] {
  const terms = String(question || '')
    .toLowerCase()
    .split(/[^a-z0-9.\-]+/)
    .map((t) => t.replace(/^[.\-]+|[.\-]+$/g, ''))
    .filter((t) => t.length >= 3 && !STOP.has(t));
  return [...new Set(terms)].slice(0, 12);
}

function escapeRe(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

export function selectPursuitDocExcerpts(
  docs: PursuitDocText[],
  question: string,
): { excerpts: PursuitDocExcerpt[]; terms: string[]; truncated: boolean } {
  const terms = questionTerms(question);
  if (terms.length === 0) return { excerpts: [], terms, truncated: false };
  // Whole word, plural allowed: "fire" matches "fire"/"fires", never "firearm".
  const matchers = terms.map((t) => ({ t, re: new RegExp(`(^|[^a-z0-9])${escapeRe(t)}(s|es)?(?![a-z0-9])`, 'i') }));

  const scored: Array<PursuitDocExcerpt & { score: number; order: number }> = [];
  let order = 0;
  for (const d of docs) {
    const text = (d.extracted_text || '').trim();
    if (!text) continue;
    const amd = amendmentNumber(d);
    chunkText(text, EXCERPT_CHARS).forEach((chunk, i) => {
      const matched = matchers.filter((m) => m.re.test(chunk)).map((m) => m.t);
      order += 1;
      if (matched.length === 0) return;
      scored.push({
        filename: d.filename,
        doc_kind: d.doc_kind ?? null,
        passage: i + 1,
        matched_terms: matched,
        text: chunk.slice(0, EXCERPT_CHARS),
        ...(amd !== null ? { amendment: amd } : {}),
        score: matched.length,
        order,
      });
    });
  }
  scored.sort((a, b) => b.score - a.score || a.order - b.order);
  // An amendment changes the base solicitation (a page limit, a date): its matching passages must never be crowded out
  // by base-RFP passages that merely match more words. Reserve the first slots for the latest amendments' best passages.
  // One reserved slot per AMENDMENT, newest amendment first (the latest governs). Within an amendment, its own
  // document's best passage beats a companion Q&A's, then the stronger match. Unnumbered amendments group by file.
  const byAmendment = new Map<string, typeof scored>();
  for (const x of scored) {
    if (x.amendment === undefined) continue;
    const key = (x.amendment ?? 0) > 0 ? `#${x.amendment}` : `file:${x.filename}`;
    byAmendment.set(key, [...(byAmendment.get(key) ?? []), x]);
  }
  const best = [...byAmendment.values()].map((group) => [...group].sort((a, b) =>
    Number(b.doc_kind === 'amendment') - Number(a.doc_kind === 'amendment') || b.score - a.score || a.order - b.order)[0]);
  const amendmentFirst = best
    .sort((a, b) => (b.amendment ?? 0) - (a.amendment ?? 0) || b.score - a.score || a.order - b.order)
    .slice(0, AMENDMENT_RESERVED);
  const ordered = [...amendmentFirst, ...scored.filter((s) => !amendmentFirst.includes(s))];

  const excerpts: PursuitDocExcerpt[] = [];
  let total = 0;
  for (const s of ordered) {
    if (excerpts.length >= MAX_EXCERPTS || total + s.text.length > MAX_TOTAL_CHARS) break;
    const { score: _s, order: _o, ...ex } = s;
    excerpts.push(ex);
    total += s.text.length;
  }
  return { excerpts, terms, truncated: scored.length > excerpts.length };
}
