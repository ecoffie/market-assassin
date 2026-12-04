/**
 * RES-003 frozen editions (Release Bay / Eric, 2026-11-30). The public benchmark page renders a FROZEN snapshot, not
 * live numbers, once Eric (the RS-20 research checker) has approved one:
 *   1. the executor runs scripts/generate-res003-edition.ts → one JSON snapshot (counts, as-of, methodology version,
 *      the query definition) under src/lib/analytics/editions/;
 *   2. it lands in a PR; Eric checks the exact figures;
 *   3. only then is it registered below with `approvedBy` + `approvedOn`, and the page switches to it.
 * Until a snapshot is approved, the page keeps rendering v1.0 live, exactly as before.
 */
import type { Benchmark } from '../sb-participation-benchmark';

export interface SbBenchmarkSnapshot {
  publication: 'RES-003';
  edition: string;
  methodologyVersion: 'v1.1';
  citesMetrics: string[];
  /** When the counts were read (ISO). The page's "generated" date. */
  asOf: string;
  queryDefinition: { noticeTypes: string[]; staleRule: string; minActive: number; topN: number };
  benchmark: Benchmark;
  /** Set only in the commit that records Eric's check. Null = generated, not approved: never rendered. */
  approvedBy: string | null;
  approvedOn: string | null;
}

/** Register an approved snapshot here (import its JSON). Empty until Eric approves the first v1.1 edition. */
export const RES003_EDITIONS: SbBenchmarkSnapshot[] = [];

/** A snapshot is renderable only when approved AND internally complete; anything else is ignored, never half-shown. */
export function isRenderableSnapshot(s: SbBenchmarkSnapshot): boolean {
  return !!s.approvedBy && !!s.approvedOn && !s.benchmark.error && s.benchmark.rows.length > 0
    && s.publication === 'RES-003' && s.methodologyVersion === 'v1.1' && !Number.isNaN(Date.parse(s.asOf));
}

/** The newest approved, renderable edition, or null (→ the page stays on live v1.0). */
export function approvedRes003Snapshot(editions: SbBenchmarkSnapshot[] = RES003_EDITIONS): SbBenchmarkSnapshot | null {
  const ok = editions.filter(isRenderableSnapshot).sort((a, b) => b.asOf.localeCompare(a.asOf));
  return ok[0] ?? null;
}
