/**
 * Run one gold case through the production compliance-matrix pipeline with a chosen
 * model, and score it. The steps after the model are the hosted MCP tool's own
 * (src/mcp/tools/compliance-matrix.ts): package plan + windows, the frozen truth gate,
 * merge by evidence. Only the model changes, so a score difference is the model's.
 */
import {
  extractComplianceMatrixFromPackage,
  PACKAGE_DEADLINE_MS,
  type ExtractionModelCall,
  type PackageDocument,
} from '@/lib/proposal/compliance-matrix';
import { verifyComplianceMatrix, type MatrixSourceDoc } from '@/lib/proposal/matrix-verification';
import { mergeVerifiedByEvidence } from '@/lib/proposal/matrix-merge';
import { validateGold, type GoldFile, type PackageSnapshot } from './gold';
import { scoreCase, type CallStat, type CaseScore } from './score';

/**
 * The files that define the extraction pipeline (Q9): the compliance-matrix prompts and steps, the truth gate, the merge,
 * and this runner + scorer + model client. Their content hashes go into each run's fingerprint, so a score change can be
 * traced to a prompt or code change even within one commit's worktree.
 */
export const EXTRACTION_PIPELINE_FILES: readonly string[] = [
  'src/lib/proposal/compliance-matrix.ts',
  'src/lib/proposal/matrix-verification.ts',
  'src/lib/proposal/matrix-merge.ts',
  'src/lib/evals/extraction/run.ts',
  'src/lib/evals/extraction/score.ts',
  'src/lib/evals/extraction/model-client.ts',
];

export interface RunCaseOptions {
  /** Extraction deadline. Default: the production value, so slow models lose windows as they would live. */
  deadlineMs?: number;
  concurrency?: number;
  now?: () => number;
}

export interface RunCaseResult {
  score: CaseScore | null;
  /** Why the case could not be scored (gold does not match the snapshot). */
  errors: string[];
  models_answered: string[];
}

export async function runGoldCase(
  gold: GoldFile,
  snapshot: PackageSnapshot,
  callModel: ExtractionModelCall,
  stats: CallStat[],
  opts: RunCaseOptions = {},
): Promise<RunCaseResult> {
  const check = validateGold(gold, snapshot);
  if (!check.ok) return { score: null, errors: check.errors, models_answered: [] };

  const now = opts.now ?? (() => Date.now());
  const sourceDocs: MatrixSourceDoc[] = snapshot.documents.map((d) => ({
    document_id: d.document_id,
    filename: d.filename,
    text: d.text,
    role: d.role,
  }));
  const packageDocs: PackageDocument[] = snapshot.documents.map((d) => ({
    document_id: d.document_id,
    filename: d.filename,
    text: d.text,
    doc_kind: d.doc_kind,
  }));

  const firstCall = stats.length;
  const t0 = now();
  const ex = await extractComplianceMatrixFromPackage(packageDocs, {
    solicitationNumber: snapshot.solicitation_number,
    deadlineMs: opts.deadlineMs ?? PACKAGE_DEADLINE_MS,
    concurrency: opts.concurrency,
    callModel,
  });
  const gated = verifyComplianceMatrix([...ex.candidates, ...ex.recovered], sourceDocs);
  const changeDocs = new Set(packageDocs.filter((d) => d.doc_kind === 'amendment' || d.doc_kind === 'qa').map((d) => d.document_id));
  const merged = mergeVerifiedByEvidence(gated, packageDocs.map((d) => d.document_id), changeDocs);
  const wallMs = now() - t0;

  const score = scoreCase({
    notice_id: gold.notice_id,
    label: gold.label,
    reviewed: !!gold.reviewed_by,
    anchors: check.anchors,
    requirements: merged.requirements,
    interpretations: merged.interpretations,
    withheld: merged.withheld,
    windows: ex.windows,
    calls: stats.slice(firstCall),
    wall_ms: wallMs,
  });
  return { score, errors: [], models_answered: ex.models };
}
