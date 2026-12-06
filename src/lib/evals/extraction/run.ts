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
import { buildRunFingerprint, canonicalJson } from '../fingerprint';
import { sha256, validateGold, type GoldFile, type PackageSnapshot } from './gold';
import { scoreCase, type CallStat, type CaseScore } from './score';

// Prompt text is embedded in the extraction implementation, so these hashes cover both.
export const EXTRACTION_PIPELINE_FILES = [
  'src/lib/proposal/compliance-matrix.ts',
  'src/lib/proposal/matrix-source-coverage.ts',
  'src/lib/proposal/section-alignment.ts',
  'src/lib/proposal/matrix-verification.ts',
  'src/lib/proposal/matrix-merge.ts',
  'src/lib/evals/extraction/gold.ts',
  'src/lib/evals/extraction/run.ts',
  'src/lib/evals/extraction/score.ts',
  'src/lib/evals/extraction/model-client.ts',
] as const;

export function extractionPipelineVersion(sources: Record<string, string>): string {
  return sha256(canonicalJson(sources));
}

export interface RunCaseOptions {
  /** Extraction deadline. Default: the production value, so slow models lose windows as they would live. */
  deadlineMs?: number;
  concurrency?: number;
  now?: () => number;
  /**
   * Waits for calls still in flight (e.g. the caller's settle()). Awaited after
   * extraction returns, before this case's calls are read, so a call that outlived the
   * deadline is counted and priced in this case, not lost or charged to the next one.
   * Its rows are not scored: production would have stopped waiting for them too.
   */
  settle?: () => Promise<void>;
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
  if (opts.settle) await opts.settle();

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

export interface FingerprintInput {
  gold: GoldFile[];
  /** The snapshot loaded for each gold file; null when missing. */
  snapshots: Array<PackageSnapshot | null>;
  limit: number | null;
  deadline: 'production' | 'none';
  pipelineVersion: string;
}

/**
 * Everything a score depends on except the model: the gold files, the text of every
 * snapshot document, the case limit and the deadline mode. Two runs are comparable only
 * when their fingerprints match. Order-independent over cases.
 */
export function runFingerprint(f: FingerprintInput): string {
  const cases = f.gold
    .map((g, i) => {
      const snap = f.snapshots[i];
      return {
        notice_id: g.notice_id,
        gold: sha256(JSON.stringify(g)),
        documents: snap
          ? snap.documents.map((d) => `${d.document_id}:${sha256(d.text)}`).sort()
          : null,
      };
    })
    .sort((a, b) => (a.notice_id < b.notice_id ? -1 : a.notice_id > b.notice_id ? 1 : 0));
  return buildRunFingerprint({
    // Comparing different models remains valid across unrelated commits.
    git: { sha: null, dirty: null },
    suite: 'extraction',
    config: null,
    staging: null,
    models: null,
    tools: null,
    prompts: {},
    cases: cases.map((entry) => entry.notice_id),
    settings: {
      corpus: sha256(canonicalJson(cases)),
      limit: f.limit,
      deadline: f.deadline,
      extraction_pipeline_version: f.pipelineVersion,
    },
  }).id;
}
