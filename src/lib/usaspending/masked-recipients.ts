/**
 * USAspending masked-recipient placeholders ("FOREIGN AWARDEES (UNDISCLOSED)", "MULTIPLE RECIPIENTS", …) are reporting
 * artefacts, not companies: never a competitor, incumbent or contractor (#3518). Every surface that lists recipients
 * splits them out here and DISCLOSES their dollars beside the list, never drops them silently.
 */
import { isMaskedRecipient } from './record-checks';

export interface MaskedRecipients {
  /** Placeholder rows removed from the contractor list. */
  count: number;
  /** Their obligated dollars, summed; null when no row carried a number (unknown, never 0). */
  total_obligated: number | null;
  names: string[];
}

/** Split USAspending recipient rows into real vendors and masked reporting placeholders. Pure; exported for tests. */
export function splitMaskedRecipients<T extends { recipient_name?: unknown; total_obligated?: unknown }>(rows: readonly T[]): { contractors: T[]; masked: MaskedRecipients | null } {
  const contractors: T[] = [];
  const masked: T[] = [];
  for (const r of rows) (isMaskedRecipient(String(r.recipient_name ?? '')) ? masked : contractors).push(r);
  if (!masked.length) return { contractors, masked: null };
  // Only a real number counts: Number(null) is 0, and an unknown amount must stay unknown, never $0.
  const amounts = masked.map((r) => r.total_obligated).filter((n): n is number => typeof n === 'number' && Number.isFinite(n));
  return {
    contractors,
    masked: {
      count: masked.length,
      total_obligated: amounts.length ? amounts.reduce((a, b) => a + b, 0) : null,
      names: [...new Set(masked.map((r) => String(r.recipient_name)))],
    },
  };
}

/** Combine the masked-recipient disclosures of several reports (e.g. one per state). Unknown stays unknown, never 0. */
export function mergeMaskedRecipients(list: ReadonlyArray<MaskedRecipients | null | undefined>): MaskedRecipients | null {
  const present = list.filter((m): m is MaskedRecipients => !!m && m.count > 0);
  if (!present.length) return null;
  const known = present.map((m) => m.total_obligated).filter((n): n is number => typeof n === 'number');
  return {
    count: present.reduce((a, m) => a + m.count, 0),
    // A disclosure whose amount is unknown makes the combined amount unknown.
    total_obligated: known.length === present.length ? known.reduce((a, b) => a + b, 0) : null,
    names: [...new Set(present.flatMap((m) => m.names))],
  };
}
