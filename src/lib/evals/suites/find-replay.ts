/**
 * `db` suite: MCP FIND replay. Each fixture (src/lib/discovery/replay-fixtures.ts) runs the shipped
 * `findOpportunities` in process, is normalized like scripts/mcp-find-replay.ts, and is diffed against the same
 * fixture in a reference snapshot taken on the old tree (`--snapshot old.json`, from the replay script). A changed
 * horizon passes only when `--classification` explains it with matching before → after signatures and does not call it
 * an unexpected regression (src/lib/discovery/replay-diff.ts, the same rule as scripts/mcp-find-replay-diff.ts).
 *
 *   npx tsx --env-file=.env.local scripts/mcp-find-replay.ts /tmp/old.json        # on main
 *   npm run eval -- --suite mcp-find-replay --snapshot /tmp/old.json [--classification cls.json]
 *
 * No hosted MCP call and no credits. Without --snapshot every case is ungraded.
 */
import { withoutDemandLogging } from '@/lib/coverage/log-gap';
import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';

/** sha256 of a file's contents; null when no path or unreadable (unknown, never a made-up hash). */
function fileHash(path: string | undefined): string | null {
  if (!path) return null;
  try { return createHash('sha256').update(readFileSync(path)).digest('hex'); } catch { return null; }
}
import { MCP_FIXTURES, normalizeFindResult } from '@/lib/discovery/replay-fixtures';
import { diffReplaySnapshots, type ReplayClassification, type ReplaySnapshot } from '@/lib/discovery/replay-diff';
import type { FindOpportunitiesInput } from '@/lib/opportunities/find-opportunities';
import type { CaseOutcome, EvalCase, Suite, SuiteContext } from '../types';

type Find = (input: FindOpportunitiesInput) => Promise<unknown>;
type Normalized = { thrown?: string; horizons?: Record<string, { error?: string | null }> };

/** Diff one fixture's new snapshot against the reference. Exported for tests. */
export function outcomeFromReplay(id: string, oldSnap: ReplaySnapshot, now: unknown, cls: ReplayClassification): CaseOutcome {
  if (!(id in oldSnap)) return { id, pass: null, failures: [], error: `fixture ${id} is not in the reference snapshot` };
  const r = diffReplaySnapshots({ [id]: oldSnap[id] }, { [id]: now as ReplaySnapshot[string] }, cls);
  const failures = r.changes.filter((c) => c.verdict !== 'explained').map((c) => `${c.horizon ?? '(fixture)'} ${c.verdict}: ${c.why}`);
  return { id, pass: r.pass, failures, cost_usd: 0, axes: { unchanged: r.changes.length === 0 } };
}

export function findReplaySuite(find?: Find): Suite<EvalCase & { input: FindOpportunitiesInput }> {
  let ref: { snap: ReplaySnapshot; cls: ReplayClassification } | null = null;
  const reference = (ctx: SuiteContext) => {
    if (ref) return ref;
    const snapPath = ctx.args.snapshot;
    if (!snapPath) throw new Error('mcp-find-replay needs --snapshot <old.json> (scripts/mcp-find-replay.ts on the old tree)');
    const clsPath = ctx.args.classification;
    ref = { snap: JSON.parse(readFileSync(snapPath, 'utf8')), cls: clsPath ? JSON.parse(readFileSync(clsPath, 'utf8')) : {} };
    return ref;
  };
  const getFind = async (): Promise<Find> => find ?? (await import('@/lib/opportunities/find-opportunities')).findOpportunities;
  return {
    name: 'mcp-find-replay',
    // The snapshot and the classification decide the verdict: hash their CONTENTS (never the path's other data).
    fingerprintInputs: (ctx) => ({ settings: { snapshot_sha256: fileHash(ctx.args.snapshot), classification_sha256: fileHash(ctx.args.classification) } }),
    kind: 'db',
    description: 'MCP find_opportunities replay vs a reference snapshot; every changed horizon must be classified.',
    cases: () => MCP_FIXTURES.map((f) => ({ id: f.id, input: f.input })),
    async runCase(c, ctx) {
      const { snap, cls } = reference(ctx);
      const run = await getFind();
      // Same retry rule as the replay script: a transient failure is retried, a persistent one is kept as behaviour.
      let now: Normalized = {};
      for (let attempt = 0; attempt < 3; attempt++) {
        // An eval replay is not customer demand: keep it out of the coverage gap log (docs/PLAN-data-coverage-loop.md §5b).
        try { now = normalizeFindResult(await withoutDemandLogging(() => run(c.input))); } catch (e) { now = { thrown: (e as Error).message }; }
        const failed = now.thrown || Object.values(now.horizons ?? {}).some((h) => h.error === 'query_failed');
        if (!failed) break;
      }
      return outcomeFromReplay(c.id, snap, now, cls);
    },
  };
}
