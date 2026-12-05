/**
 * Every eval suite, by name. Add a suite here (see docs/agents/evals-first.md); its gold cases live under evals/cases/
 * (or an existing committed fixture) and its main baseline at evals/baselines/<name>.json.
 */
import type { EvalCase, Suite } from './types';
import { askMindyRoutingSuite } from './suites/ask-mindy-routing';
import { askMindySuite } from './suites/ask-mindy';

export function suiteRegistry(root = process.cwd()): Record<string, () => Suite<EvalCase>> {
  return {
    'ask-mindy-routing': () => askMindyRoutingSuite(root) as unknown as Suite<EvalCase>,
    'ask-mindy': () => askMindySuite(root) as unknown as Suite<EvalCase>,
  };
}
