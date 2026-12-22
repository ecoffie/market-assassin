/** Types for the parts of scripts/self-check.mjs that src/lib/release/self-review-gate.ts reads (one trap list, T8). */
export interface Trap { id: string; ask: string }
export function addedLines(diff: string): Record<string, string[]>;
export function scanTraps(files: Record<string, string[]>): { touched: Trap[]; findings: Array<{ trap: string; file: string; line: string; why: string }> };
export function branchAudit(
  files: Record<string, string[]>,
  readTests?: ((file: string) => string[]) | null,
): { branches: Array<{ file: string; count: number; samples: string[] }>; untested: Array<{ file: string; count: number }> };
export function selfReviewBlock(touched: Trap[], branches?: Array<{ file: string; count: number; samples: string[] }>, head?: string): string;
export const TRAPS: Trap[];
export const HUNK_BREAK: string;
