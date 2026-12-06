/**
 * Every eval suite, by name. Add a suite here (see docs/agents/evals-first.md); its gold cases live under evals/cases/
 * (or an existing committed fixture) and its main baseline at evals/baselines/<name>.json.
 */
import type { EvalCase, Suite } from './types';
import { askMindyRoutingSuite } from './suites/ask-mindy-routing';
import { askMindySuite } from './suites/ask-mindy';
import { findReplaySuite } from './suites/find-replay';
import { recompeteParitySuite } from './suites/recompete-parity';
import { verifyOraclesSuite } from './suites/verify-oracles';
import { liveSurfacesSuite } from './suites/live-surfaces';
import { searchPlanSuite } from './suites/search-plan';
import { extractionSuite } from './suites/extraction';
import { complianceMatrixSuite } from './suites/compliance-matrix';

export function suiteRegistry(root = process.cwd()): Record<string, () => Suite<EvalCase>> {
  return {
    'ask-mindy-routing': () => askMindyRoutingSuite(root) as unknown as Suite<EvalCase>,
    'ask-mindy': () => askMindySuite(root) as unknown as Suite<EvalCase>,
    'mcp-find-replay': () => findReplaySuite() as unknown as Suite<EvalCase>,
    'recompete-parity': () => recompeteParitySuite(),
    'verify-oracles': () => verifyOraclesSuite(),
    'live-surfaces': () => liveSurfacesSuite(root) as unknown as Suite<EvalCase>,
    'search-plan': () => searchPlanSuite(root) as unknown as Suite<EvalCase>,
    extraction: () => extractionSuite({ root }) as unknown as Suite<EvalCase>,
    'compliance-matrix': () => complianceMatrixSuite(root) as unknown as Suite<EvalCase>,
  };
}
