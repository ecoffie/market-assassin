/**
 * Customer Coverage arithmetic (admin data inventory): owned source RECORDS by customer surface. An unmeasured
 * dataset (headlineContribution null: its table is missing or its count failed) is UNKNOWN, never summed as 0. Every
 * total that includes an unknown is reported as a lower bound with the unmeasured datasets named.
 */
export type CoverageSurface = 'customer_readable' | 'internal_only' | 'withheld';

export interface CoverageDataset {
  key: string;
  label: string;
  kind: string;
  grain?: string;
  surface: { state: string };
  headlineContribution: number | null;
}

export interface CoverageTotals {
  bySurface: Array<{ s: CoverageSurface; measured: number; unmeasured: string[] }>;
  /** Sum of measured records; a LOWER BOUND whenever `unmeasured` is non-empty. */
  measuredTotal: number;
  readableMeasured: number;
  readableIsLowerBound: boolean;
  /** Labels of record sources whose count is unknown (excluded, never counted as 0). */
  unmeasured: string[];
}

const SURFACES: CoverageSurface[] = ['customer_readable', 'internal_only', 'withheld'];

export function coverageTotals(datasets: CoverageDataset[]): CoverageTotals {
  const sources = datasets.filter((d) => d.kind === 'source_corpus' && d.grain !== 'transaction');
  const bySurface = SURFACES.map((s) => {
    const inS = sources.filter((d) => d.surface.state === s);
    return {
      s,
      measured: inS.reduce((t, d) => t + (d.headlineContribution === null ? 0 : d.headlineContribution), 0),
      unmeasured: inS.filter((d) => d.headlineContribution === null).map((d) => d.label),
    };
  });
  const readable = bySurface.find((r) => r.s === 'customer_readable')!;
  return {
    bySurface,
    measuredTotal: bySurface.reduce((t, r) => t + r.measured, 0),
    readableMeasured: readable.measured,
    readableIsLowerBound: readable.unmeasured.length > 0,
    unmeasured: bySurface.flatMap((r) => r.unmeasured),
  };
}
