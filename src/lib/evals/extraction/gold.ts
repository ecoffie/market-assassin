/**
 * Extraction gold set: the answer key for the compliance-matrix extraction eval
 * (scripts/extraction-eval). One gold file per solicitation.
 *
 * A gold file holds ANCHORS: obligation sentences copied character-for-character from
 * one document of a frozen package snapshot, each with the category a reviewer gave it.
 * Same method as the 36C24226Q0857 completeness benchmark
 * (scripts/acceptance/fixtures/compliance-matrix-completeness-anchors-36C24226Q0857.json):
 *
 *   - Anchors come from the SOURCE TEXT, never from a model's output. The candidate list
 *     is produced by a deterministic sentence filter (proposeAnchors); a person keeps,
 *     drops and categorises them. A model-drafted key would reward models that read the
 *     way the drafting model reads.
 *   - The set is a recall sample, not an exhaustive list of every obligation, so it
 *     scores what a model FOUND. What a model INVENTED is scored separately by the
 *     production truth gate (verifyComplianceMatrix), which needs no answer key.
 *   - A file is gold only once a person has reviewed it (`reviewed_by` set). Until then
 *     every report labels its numbers DRAFT.
 *   - The snapshot each anchor points into is pinned by sha256, so a re-fetched package
 *     whose text changed fails validation instead of silently moving the anchors.
 */
import { createHash } from 'node:crypto';

export const GOLD_CATEGORIES = [
  'submission',
  'evaluation',
  'technical',
  'past_performance',
  'pricing',
  'admin',
  'other',
] as const;
export type GoldCategory = (typeof GOLD_CATEGORIES)[number];

export interface SnapshotDocument {
  document_id: string;
  filename: string;
  text: string;
  /** pursuit_documents.doc_kind ('notice' for the notice body); null when unknown. */
  doc_kind: string | null;
  role: 'notice_description' | 'attachment';
}

/** A frozen copy of one solicitation package: the exact bytes every model reads. */
/**
 * How a solicitation was chosen for the gold set. The repo is public, so a gold file may only come from a PUBLIC
 * selection rule: a seeded random sample of public SAM notices, or the committed hand-made benchmark. A case chosen
 * from customer activity (saved, pursued or uploaded notices) would publish what our customers are pursuing, and
 * fails validation (Reviewer B / Release Bay on #2992).
 */
export const PUBLIC_SAMPLE_SOURCE = 'sam_opportunities_public_sample';
export const COMMITTED_BENCHMARK_SOURCE = 'committed_benchmark';
export const ALLOWED_SELECTION_SOURCES: readonly string[] = [PUBLIC_SAMPLE_SOURCE, COMMITTED_BENCHMARK_SOURCE];
export interface GoldSelection { source: string; rule: string; seed?: string }

export interface PackageSnapshot {
  notice_id: string;
  solicitation_number: string | null;
  title: string | null;
  notice_type: string | null;
  fetched_at: string;
  documents: SnapshotDocument[];
  /** Carried from the case list into the draft gold file. */
  selection?: GoldSelection;
}

export interface GoldAnchor {
  id: string;
  document_id: string;
  category: GoldCategory;
  /** Exact substring of that document's text. */
  sentence: string;
  /** Free-text note on where it sits (e.g. "Section E, evaluation factor 2"). */
  region?: string;
}

export interface GoldFile {
  notice_id: string;
  solicitation_number: string | null;
  label: string;
  notice_type: string | null;
  built: string;
  method: string;
  /** How this solicitation was chosen. Must be a public rule (ALLOWED_SELECTION_SOURCES). */
  selection: GoldSelection;
  /** Who checked every anchor against the document. null = DRAFT, not gold. */
  reviewed_by: string | null;
  reviewed_at: string | null;
  /** sha256 of each document's text in the snapshot the anchors were cut from. */
  documents: Array<{ document_id: string; filename: string; sha256: string; chars: number }>;
  anchors: GoldAnchor[];
}

export function sha256(text: string): string {
  return createHash('sha256').update(text, 'utf8').digest('hex');
}

export interface ResolvedAnchor extends GoldAnchor {
  filename: string;
  char_start: number;
  char_end: number;
}

export interface GoldValidation {
  ok: boolean;
  errors: string[];
  anchors: ResolvedAnchor[];
}

/**
 * Check a gold file against the snapshot it will be scored on: same documents, same
 * bytes, every anchor an exact and unambiguous substring, valid categories, unique ids.
 * Any error means the case cannot be scored; it is never scored on a guess.
 */
export function validateGold(gold: GoldFile, snapshot: PackageSnapshot): GoldValidation {
  const errors: string[] = [];
  errors.push(...selectionErrors(gold));
  if (gold.notice_id !== snapshot.notice_id) {
    errors.push(`gold is for notice ${gold.notice_id}, snapshot is ${snapshot.notice_id}`);
  }
  const docs = new Map(snapshot.documents.map((d) => [d.document_id, d]));
  // The whole package is pinned, not only documents holding an anchor: every document is
  // extracted and can change window scheduling, deadline coverage, cost and invented rows.
  const pinnedSet = new Set(gold.documents.map((d) => d.document_id));
  for (const d of snapshot.documents) {
    if (!pinnedSet.has(d.document_id)) {
      errors.push(`document ${d.document_id} (${d.filename}) is in the snapshot but not pinned in the gold: the package changed`);
    }
  }
  for (const pinned of gold.documents) {
    const d = docs.get(pinned.document_id);
    if (!d) { errors.push(`document ${pinned.document_id} (${pinned.filename}) is not in the snapshot`); continue; }
    if (sha256(d.text) !== pinned.sha256) {
      errors.push(`document ${pinned.document_id} (${pinned.filename}) text changed since the gold was built`);
    }
  }
  const pinnedIds = new Set(gold.documents.map((d) => d.document_id));
  const seen = new Set<string>();
  const anchors: ResolvedAnchor[] = [];
  if (gold.anchors.length === 0) errors.push('gold has no anchors');
  for (const a of gold.anchors) {
    if (seen.has(a.id)) errors.push(`duplicate anchor id ${a.id}`);
    seen.add(a.id);
    if (!(GOLD_CATEGORIES as readonly string[]).includes(a.category)) {
      errors.push(`${a.id}: category "${a.category}" is not one of ${GOLD_CATEGORIES.join(', ')}`);
    }
    if (!pinnedIds.has(a.document_id)) errors.push(`${a.id}: document ${a.document_id} is not pinned in gold.documents`);
    const d = docs.get(a.document_id);
    if (!d) { errors.push(`${a.id}: document ${a.document_id} is not in the snapshot`); continue; }
    if (a.sentence.trim().length < 20) errors.push(`${a.id}: sentence is shorter than 20 characters`);
    const at = d.text.indexOf(a.sentence);
    if (at < 0) { errors.push(`${a.id}: sentence is not an exact substring of ${d.filename}`); continue; }
    if (d.text.indexOf(a.sentence, at + 1) >= 0) {
      errors.push(`${a.id}: sentence occurs more than once in ${d.filename}; lengthen it so it is unique`);
      continue;
    }
    anchors.push({ ...a, filename: d.filename, char_start: at, char_end: at + a.sentence.length });
  }
  return { ok: errors.length === 0, errors, anchors };
}

/** A gold file must say how its solicitation was chosen, and only a public rule is allowed (public repo). */
export function selectionErrors(gold: Pick<GoldFile, 'selection'>): string[] {
  const s = gold.selection;
  if (!s || typeof s.source !== 'string') return ['gold has no selection provenance (selection.source); pick cases with pick-cases.mts'];
  if (!ALLOWED_SELECTION_SOURCES.includes(s.source)) return [`selection.source "${s.source}" is not a public selection rule (${ALLOWED_SELECTION_SOURCES.join(', ')}); cases must never come from customer activity`];
  if (!s.rule?.trim()) return ['selection.rule is empty: record the rule that picked this case'];
  return [];
}

// ─── deterministic candidate proposer ────────────────────────────────────────

/** Obligation language a bidder must act on. Deliberately plain: a person reviews it. */
const OBLIGATION = /\b(shall|must|is required to|are required to|required|will be evaluated|will evaluate|submit|due no later than|no later than|not exceed|maximum of)\b/i;
/** Lines that are never a bidder obligation: clause titles, TOC lines, bare references. */
const NOISE = /^(\s*(\d+(\.\d+)*|[A-Z]\.\d+|\(\w+\))\s*)?[A-Z0-9 ,.&()'/-]{0,80}$|\.{4,}|^\s*(see|reference)\b/;

export interface AnchorCandidate {
  document_id: string;
  filename: string;
  sentence: string;
  char_start: number;
  /** Position in the document, 0..1, for spreading the sample. */
  position: number;
  /** A starting guess for the reviewer, from keywords only. Never trusted as gold. */
  category_guess: GoldCategory;
}

/** Split text into sentence-sized spans with their offsets. Keeps the original bytes. */
export function sentenceSpans(text: string): Array<{ start: number; end: number }> {
  const spans: Array<{ start: number; end: number }> = [];
  // A boundary is end punctuation followed by whitespace, or a blank line.
  const re = /[.!?](?=\s)|\n\s*\n/g;
  let start = 0;
  let m: RegExpExecArray | null;
  const push = (s: number, e: number) => {
    while (s < e && /\s/.test(text[s])) s++;
    while (e > s && /\s/.test(text[e - 1])) e--;
    if (e > s) spans.push({ start: s, end: e });
  };
  while ((m = re.exec(text))) {
    const end = m[0].startsWith('\n') ? m.index : m.index + 1;
    push(start, end);
    start = m.index + m[0].length;
  }
  push(start, text.length);
  return spans;
}

const GUESS: Array<[GoldCategory, RegExp]> = [
  ['evaluation', /\bevaluat|basis (for|of) award|factor\b|best value|lowest price technically/i],
  ['past_performance', /past performance|references?\b|questionnaire/i],
  ['pricing', /\bpric|cost\b|\bclin\b|invoice|payment/i],
  ['submission', /\bsubmit|submission|quote[sd]? shall|offers? shall|proposal|page limit|pages?\b|font|email(ed)?\b|due\b|closing/i],
  ['admin', /insurance|sam\.gov|registration|certif|represent|clause|far 52|bond|wage|subcontract/i],
  ['technical', /contractor shall|install|provide|perform|maintain|equipment|deliver/i],
];

export function guessCategory(sentence: string): GoldCategory {
  for (const [cat, re] of GUESS) if (re.test(sentence)) return cat;
  return 'other';
}

/**
 * Every obligation sentence in the documents a model is asked to read, in document
 * order. Pure and deterministic: same snapshot in, same list out.
 */
export function findAnchorCandidates(docs: SnapshotDocument[], opts: { minChars?: number; maxChars?: number } = {}): AnchorCandidate[] {
  const minChars = opts.minChars ?? 40;
  const maxChars = opts.maxChars ?? 400;
  const out: AnchorCandidate[] = [];
  for (const d of docs) {
    const len = d.text.length || 1;
    for (const { start, end } of sentenceSpans(d.text)) {
      const sentence = d.text.slice(start, end);
      if (sentence.length < minChars || sentence.length > maxChars) continue;
      if (!OBLIGATION.test(sentence) || NOISE.test(sentence)) continue;
      // Unambiguous anchors only: a sentence repeated in the same document can't be located.
      if (d.text.indexOf(sentence, start + 1) >= 0 || d.text.indexOf(sentence) !== start) continue;
      out.push({
        document_id: d.document_id,
        filename: d.filename,
        sentence,
        char_start: start,
        position: start / len,
        category_guess: guessCategory(sentence),
      });
    }
  }
  return out;
}

/**
 * A spread sample of candidates for a reviewer: across documents in proportion to how
 * many candidates each holds (at least one each), and across each document's length,
 * so the key cannot be passed by reading only the first pages. Deterministic.
 */
export function sampleCandidates(candidates: AnchorCandidate[], target: number): AnchorCandidate[] {
  if (candidates.length <= target) return candidates.slice();
  const byDoc = new Map<string, AnchorCandidate[]>();
  for (const c of candidates) {
    const list = byDoc.get(c.document_id) ?? [];
    list.push(c);
    byDoc.set(c.document_id, list);
  }
  const docs = [...byDoc.entries()];
  const quota = new Map<string, number>(docs.map(([id]) => [id, 1]));
  let left = target - docs.length;
  // Hand out the rest by largest remaining share (Hamilton apportionment), stable by order.
  const share = docs.map(([id, list]) => ({ id, ideal: (list.length / candidates.length) * target - 1, cap: list.length }));
  while (left > 0) {
    share.sort((a, b) => (b.ideal - (quota.get(b.id)! - 1)) - (a.ideal - (quota.get(a.id)! - 1)));
    const next = share.find((s) => quota.get(s.id)! < s.cap);
    if (!next) break;
    quota.set(next.id, quota.get(next.id)! + 1);
    left--;
  }
  const picked: AnchorCandidate[] = [];
  for (const [id, list] of docs) {
    const k = Math.min(quota.get(id)!, list.length);
    // Evenly spaced through the document's candidates: the middle of each of k strata.
    for (let i = 0; i < k; i++) picked.push(list[Math.floor(((i + 0.5) * list.length) / k)]);
  }
  const order = new Map(candidates.map((c, i) => [c, i]));
  return picked.sort((a, b) => order.get(a)! - order.get(b)!);
}

/** Pins for every document of a snapshot: the exact package every model reads. */
export function pinDocuments(snapshot: PackageSnapshot): GoldFile['documents'] {
  return snapshot.documents.map((d) => ({ document_id: d.document_id, filename: d.filename, sha256: sha256(d.text), chars: d.text.length }));
}

/** A DRAFT gold file from a snapshot: sampled candidates, guessed categories, unreviewed. */
export function draftGold(snapshot: PackageSnapshot, docsToRead: SnapshotDocument[], target: number, built: string): GoldFile {
  const sample = sampleCandidates(findAnchorCandidates(docsToRead), target);
  return {
    notice_id: snapshot.notice_id,
    solicitation_number: snapshot.solicitation_number,
    label: (snapshot.title || snapshot.notice_id).slice(0, 120),
    notice_type: snapshot.notice_type,
    built,
    selection: snapshot.selection ?? { source: 'unknown', rule: '' },
    method:
      'Candidates are every obligation sentence found by a deterministic filter (src/lib/evals/extraction/gold.ts), ' +
      'sampled across documents and document length. NOT from any model output. A reviewer removes anything that is not ' +
      'a real bidder obligation, corrects each category, then sets reviewed_by.',
    reviewed_by: null,
    reviewed_at: null,
    documents: pinDocuments(snapshot),
    anchors: sample.map((c, i) => ({
      id: `A${String(i + 1).padStart(2, '0')}`,
      document_id: c.document_id,
      category: c.category_guess,
      sentence: c.sentence,
      region: `${c.filename} @ ${Math.round(c.position * 100)}%`,
    })),
  };
}
