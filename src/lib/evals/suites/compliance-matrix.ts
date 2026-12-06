/**
 * Deterministic suite: the compliance matrix's two model-free decisions (docs/agents/evals-first.md, planned suite
 * "compliance matrix", deterministic first). No DB, no model, $0.
 *   plan   — which package documents are read (src/lib/proposal/compliance-matrix.ts planPackageExtraction): every
 *            document gets a stated disposition; a misfiled or reference-only document is never silently extracted.
 *   verify — whether an extracted requirement is grounded (src/lib/proposal/matrix-verification.ts
 *            verifyComplianceMatrix): a fabricated quote is withheld, a paraphrase is never shown as verbatim, a
 *            figure the source does not state is never verified, an unproven section label is withheld.
 * Gold: evals/cases/compliance-matrix.json. Short public-style solicitation language (FAR-style Sections L/M, SOW,
 * wage determination headers); no real customer package.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { planPackageExtraction, type DocumentDisposition, type PackageDocument } from '@/lib/proposal/compliance-matrix';
import { verifyComplianceMatrix, type CandidateRow, type MatrixSourceDoc, type QuoteStatus, type WithheldReason } from '@/lib/proposal/matrix-verification';
import type { CaseOutcome, EvalCase, Suite } from '../types';

export type RowBucket = 'verified' | 'interpreted' | 'withheld';

export interface RowExpect {
  bucket: RowBucket;
  quote_status?: QuoteStatus;
  withheld_reason?: WithheldReason;
  section_status?: 'verified' | 'withheld_unverified' | 'not_claimed';
  /** Expected document_id(s) in verification.found_in (order-insensitive). */
  found_in?: string[];
  /** Expected primary source_doc filename on a verified or interpreted row. */
  source_doc?: string;
  /** Expected verbatim substring inside an interpreted row's source_evidence. */
  source_evidence_contains?: string;
  /** Expected figures in verification.unsupported_figures (order-insensitive). */
  unsupported_figures?: string[];
}

export interface ComplianceCase extends EvalCase {
  kind: 'plan' | 'verify';
  /** plan: the package, in upload order. */
  documents?: Array<PackageDocument>;
  solicitation_number?: string;
  /** verify: source ids from the gold file's `sources`, and candidate rows (each with an id). */
  sources?: string[];
  rows?: Array<CandidateRow & { id: string }>;
  /** verify: some package documents were unreadable, so a quote that is not found may live there. */
  source_incomplete?: boolean;
  expect: { dispositions?: Record<string, DocumentDisposition>; rows?: Record<string, RowExpect> };
}

interface Gold { sources: Record<string, MatrixSourceDoc>; cases: ComplianceCase[] }

export function gradeCompliance(c: ComplianceCase, sources: Record<string, MatrixSourceDoc>): CaseOutcome {
  const axes: Record<string, boolean> = {};
  const failures: string[] = [];
  const check = (axis: string, ok: boolean, why: string) => { axes[axis] = (axes[axis] ?? true) && ok; if (!ok) failures.push(`${axis}: ${why}`); };

  if (c.kind === 'plan') {
    const plan = planPackageExtraction(c.documents ?? [], { solicitationNumber: c.solicitation_number ?? null });
    const got = new Map(plan.documents.map((d) => [d.document_id, d]));
    for (const [id, want] of Object.entries(c.expect.dispositions ?? {})) {
      const d = got.get(id);
      check('disposition', d?.disposition === want, `${id}: expected ${want}, got ${d?.disposition ?? 'missing'}${d?.reason ? ` (${d.reason})` : ''}`);
    }
    // Every readable document has exactly one stated disposition (never a silent drop).
    check('accounted', plan.documents.length === (c.documents ?? []).length, `${plan.documents.length} dispositions for ${(c.documents ?? []).length} documents`);
    return { id: c.id, pass: failures.length === 0, axes, failures, cost_usd: 0 };
  }

  const docs = (c.sources ?? []).map((s) => sources[s]).filter(Boolean);
  if (docs.length !== (c.sources ?? []).length) return { id: c.id, pass: null, failures: [], error: `unknown source id in ${c.sources?.join(', ')}`, cost_usd: 0 };
  const r = verifyComplianceMatrix(c.rows ?? [], docs, { sourceIncomplete: c.source_incomplete === true });
  const uniqSorted = (xs: readonly string[]) => [...new Set(xs)].sort();
  const where = new Map<string, {
    bucket: RowBucket;
    v: { quote_status: QuoteStatus; section_status: string };
    found_in: string[];
    section?: string;
    has_source_quote: boolean;
    source_doc?: string;
    source_evidence?: string;
    unsupported_figures: string[];
    reason?: WithheldReason;
  }>();
  const bucketCounts = new Map<string, number>();
  const record = (id: string, entry: {
    bucket: RowBucket;
    v: { quote_status: QuoteStatus; section_status: string };
    found_in: string[];
    section?: string;
    has_source_quote: boolean;
    source_doc?: string;
    source_evidence?: string;
    unsupported_figures: string[];
    reason?: WithheldReason;
  }) => {
    bucketCounts.set(id, (bucketCounts.get(id) ?? 0) + 1);
    if (!where.has(id)) where.set(id, entry);
  };
  for (const x of r.requirements) {
    record(String(x.id), {
      bucket: 'verified',
      v: x.verification,
      found_in: uniqSorted(x.verification.found_in.map((h) => h.document_id)),
      section: x.section,
      has_source_quote: 'source_quote' in x,
      source_doc: x.source_doc,
      unsupported_figures: uniqSorted(x.verification.unsupported_figures ?? []),
    });
  }
  for (const x of r.interpretations) {
    record(String(x.id), {
      bucket: 'interpreted',
      v: x.verification,
      found_in: uniqSorted(x.verification.found_in.map((h) => h.document_id)),
      section: x.section,
      has_source_quote: 'source_quote' in x,
      source_doc: x.source_doc,
      source_evidence: x.source_evidence,
      unsupported_figures: uniqSorted(x.verification.unsupported_figures ?? []),
    });
  }
  for (const x of r.withheld) {
    record(String(x.id), {
      bucket: 'withheld',
      v: x.verification,
      found_in: uniqSorted(x.verification.found_in.map((h) => h.document_id)),
      section: x.section,
      has_source_quote: 'source_quote' in x,
      source_doc: x.source_doc,
      unsupported_figures: uniqSorted(x.verification.unsupported_figures ?? []),
      reason: x.withheld_reason,
    });
  }
  for (const [id, e] of Object.entries(c.expect.rows ?? {})) {
    const g = where.get(id);
    if (!g) { check('bucket', false, `${id}: row missing from the result`); continue; }
    const count = bucketCounts.get(id) ?? 0;
    check('bucket', count === 1 && g.bucket === e.bucket, count !== 1
      ? `${id}: row appeared in ${count} buckets (must be exactly 1)`
      : `${id}: expected ${e.bucket}, got ${g.bucket}${g.reason ? ` (${g.reason})` : ''} [${g.v.quote_status}]`);
    if (e.quote_status) check('quote_status', g.v.quote_status === e.quote_status, `${id}: expected ${e.quote_status}, got ${g.v.quote_status}`);
    if (e.withheld_reason) check('withheld_reason', g.reason === e.withheld_reason, `${id}: expected ${e.withheld_reason}, got ${g.reason ?? 'not withheld'}`);
    if (e.section_status) {
      const sectionRemovedOk = g.bucket === 'withheld' || e.section_status === 'verified' || g.section === undefined;
      check(
        'section',
        g.v.section_status === e.section_status && sectionRemovedOk,
        !sectionRemovedOk
          ? `${id}: expected unverified section label to be stripped, got "${g.section}"`
          : `${id}: expected section ${e.section_status}, got ${g.v.section_status}`,
      );
    }
    if (e.found_in !== undefined) {
      const want = uniqSorted(e.found_in);
      check('found_in', JSON.stringify(g.found_in) === JSON.stringify(want), `${id}: expected found_in ${JSON.stringify(want)}, got ${JSON.stringify(g.found_in)}`);
    }
    if (e.source_doc !== undefined) {
      check('source_doc', g.source_doc === e.source_doc, `${id}: expected source_doc ${e.source_doc}, got ${g.source_doc ?? 'none'}`);
    }
    if (e.source_evidence_contains !== undefined) {
      check(
        'source_evidence',
        (g.source_evidence ?? '').includes(e.source_evidence_contains) && (g.bucket !== 'interpreted' || !g.has_source_quote),
        g.bucket === 'interpreted' && g.has_source_quote
          ? `${id}: interpreted row must omit source_quote`
          : `${id}: expected source_evidence to contain "${e.source_evidence_contains}", got "${g.source_evidence ?? ''}"`,
      );
    }
    if (e.unsupported_figures !== undefined) {
      const want = uniqSorted(e.unsupported_figures);
      check('unsupported_figures', JSON.stringify(g.unsupported_figures) === JSON.stringify(want), `${id}: expected unsupported_figures ${JSON.stringify(want)}, got ${JSON.stringify(g.unsupported_figures)}`);
    }
  }
  return { id: c.id, pass: failures.length === 0, axes, failures, cost_usd: 0 };
}

export function complianceMatrixSuite(root = process.cwd()): Suite<ComplianceCase> {
  let gold: Gold | null = null;
  const g = () => (gold ??= JSON.parse(readFileSync(join(root, 'evals/cases/compliance-matrix.json'), 'utf8')) as Gold);
  return {
    name: 'compliance-matrix',
    kind: 'deterministic',
    description: 'Compliance matrix model-free decisions: package document dispositions and requirement grounding (verified / interpreted / withheld).',
    cases: () => g().cases,
    runCase: async (c) => gradeCompliance(c, g().sources),
    fingerprintInputs: () => ({ prompts: {}, tools: null, models: [] }),
  };
}
