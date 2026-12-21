/**
 * Merge-gate tiers. The path rules are the existing classifier in ./risk-tier.ts (docs/agents/release-trains.md).
 * This module does not invent a second list of payment/auth/migration patterns. It adds only what that classifier
 * does not already say:
 *   - lockfiles, the rest of .github/, the tier map, the main ruleset, and core intelligence paths are HIGH;
 *   - UI outside admin surfaces is LOW (admin UI is already HIGH);
 *   - a path the classifier only calls "product code" is unknown, and unknown defaults to HIGH;
 *   - Eric-only is the label `eric-only` or ERIC_ONLY_PATHS (product direction). Destructive prod-data work uses the
 *     same label, or a path Eric adds to ERIC_ONLY_PATHS.
 *
 * A PR is HIGH when any file is HIGH. The merge-gate check (merge-gate.ts) then needs PASS verdicts from two model
 * families; Eric's approval is his "merge N" in chat, not a GitHub check. Eric-only has no review requirement in the
 * gate. A HIGH file plus the eric-only label stays HIGH, so the family review is not dropped.
 *
 * `needsOwner` / `needsCodex` are kept for Orbital (a dashboard): needsOwner means Eric decides, needsCodex means the
 * HIGH review applies. The gate itself no longer reads either as a GitHub check.
 */

import { classifyFile, type ChangedFile, type RiskTier } from './risk-tier';

export type MergeTier = RiskTier | 'ERIC_ONLY';

/**
 * GitHub label Eric applies to mark a PR Eric-only (destructive prod data or a product-direction call).
 * Known limit: anyone who can edit labels can remove it, and a non-HIGH PR then drops the owner requirement.
 * The label is not a lock. Paths in ERIC_ONLY_PATHS are.
 */
export const ERIC_ONLY_LABEL = 'eric-only';

/**
 * Paths Eric has marked Eric-only. Product direction lives under docs/strategy/. Add a path here to mark it;
 * the label ERIC_ONLY_LABEL marks one PR the same way.
 */
export const ERIC_ONLY_PATHS: RegExp[] = [/^docs\/strategy\//];

/** HIGH categories the existing classifier does not already name. */
const EXTRA_HIGH: Array<{ label: string; re: RegExp }> = [
  { label: 'dependency lockfile', re: /(^|\/)(package-lock\.json|pnpm-lock\.yaml|yarn\.lock|bun\.lockb?)$/i },
  { label: '.github', re: /^\.github\// },
  { label: 'agent instructions', re: /(^|\/)AGENTS\.md$|^\.(claude|cursor)\// },
  { label: 'tier map', re: /^src\/lib\/release\/merge-tier\.ts$/ },
  { label: 'main ruleset', re: /^docs\/ops\/main-ruleset\.json$/ },
  { label: 'core intelligence', re: /^src\/lib\/(discovery|intelligence)\// },
];

/** UI that is not an admin surface. Admin pages are already HIGH via classifyFile. */
function isLowUi(filename: string): boolean {
  if (filename.startsWith('src/components/')) return true;
  if (filename.startsWith('src/app/admin/') || filename.startsWith('src/app/api/')) return false;
  return /^src\/app\/.+\.(tsx|css)$/.test(filename);
}

/**
 * The classifier's catch-all reason is "product code:". These paths are not that catch-all: the release policy
 * already names them MEDIUM (docs that are not LOW, fixtures, a removed test). Anything else with that reason is
 * an unknown path and defaults to HIGH.
 */
function isNamedMedium(file: ChangedFile): boolean {
  const name = file.filename;
  if (name.startsWith('docs/')) return true;
  if (/(^|\/)(__fixtures__|fixtures)\//i.test(name)) return true;
  return file.status === 'removed' && /\.(unit\.)?(test|spec)\.[cm]?[jt]sx?$/.test(name);
}

export interface MergeFile { filename: string; tier: MergeTier; reason: string }

const TIER_RANK: Record<MergeTier, number> = { LOW: 0, MEDIUM: 1, ERIC_ONLY: 2, HIGH: 3 };

function mergeTierForPath(file: ChangedFile): MergeFile {
  const base = classifyFile(file);
  const name = base.filename;
  if (base.tier === 'HIGH') return base;
  const extra = EXTRA_HIGH.find((p) => p.re.test(name));
  if (extra) return { filename: name, tier: 'HIGH', reason: `${extra.label}: ${name}` };
  if (ERIC_ONLY_PATHS.some((re) => re.test(name))) return { filename: name, tier: 'ERIC_ONLY', reason: `eric-only path: ${name}` };
  if (base.reason.startsWith('product code:')) {
    if (isLowUi(name)) return { filename: name, tier: 'LOW', reason: `ui: ${name}` };
    if (isNamedMedium(file)) return base;
    return { filename: name, tier: 'HIGH', reason: `unknown path (defaults to HIGH): ${name}` };
  }
  return base;
}

/**
 * A rename is classified on both paths, the old one as a removal, and the stricter tier wins. Otherwise moving a
 * HIGH or Eric-only file to a LOW path (docs/x.md) would downgrade the PR.
 */
export function mergeTierForFile(f: ChangedFile | string): MergeFile {
  const file: ChangedFile = typeof f === 'string' ? { filename: f } : f;
  const current = mergeTierForPath(file);
  if (!file.previous_filename) return current;
  const previous = mergeTierForPath({ filename: file.previous_filename, status: 'removed' });
  if (TIER_RANK[previous.tier] <= TIER_RANK[current.tier]) return current;
  return { filename: current.filename, tier: previous.tier, reason: `renamed from ${previous.reason}` };
}

export interface MergeClassification {
  tier: MergeTier;
  reasons: string[];
  files: MergeFile[];
  /** True when the PR carries the eric-only label or an Eric-only path. A HIGH file still keeps tier HIGH. */
  ericOnly: boolean;
  needsOwner: boolean;
  needsCodex: boolean;
}

function worst(files: MergeFile[]): MergeTier {
  if (files.some((f) => f.tier === 'HIGH')) return 'HIGH';
  if (files.some((f) => f.tier === 'ERIC_ONLY')) return 'ERIC_ONLY';
  if (files.some((f) => f.tier === 'MEDIUM')) return 'MEDIUM';
  return 'LOW';
}

export function classifyMerge(files: Array<ChangedFile | string>, labels: string[] = []): MergeClassification {
  const per = files.map(mergeTierForFile);
  const labelled = labels.some((l) => l.toLowerCase() === ERIC_ONLY_LABEL);
  const pathEric = per.some((f) => f.tier === 'ERIC_ONLY');
  let tier: MergeTier = per.length === 0 ? 'HIGH' : worst(per);
  if (labelled && tier !== 'HIGH') tier = 'ERIC_ONLY';
  const reasons = per.length === 0
    ? ['no changed files reported (defaults to HIGH)']
    : per.filter((f) => f.tier === tier).map((f) => f.reason);
  if (labelled && tier === 'ERIC_ONLY') reasons.unshift(`label ${ERIC_ONLY_LABEL}`);
  return {
    tier,
    reasons,
    files: per,
    ericOnly: labelled || pathEric,
    needsOwner: tier === 'HIGH' || tier === 'ERIC_ONLY',
    needsCodex: tier === 'HIGH',
  };
}
