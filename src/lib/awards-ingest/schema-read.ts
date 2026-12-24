/**
 * Which optional column groups the live `awards` table carries, decided from ONE schema read, and
 * FAIL CLOSED when the read fails or comes back empty (1c, 2026-12-13).
 *
 * Before: an unreadable INFORMATION_SCHEMA (a read-only key with table-level dataViewer only, measured
 * 2026-12-13) logged a warning and fell back to the legacy 41-column MERGE. The 7 IDV identity columns
 * DO exist on `awards`, so every row that run merged got NULL IDV identity, and the run still went green.
 * An unknown schema is not a legacy schema: the ingest now stops BEFORE any download or write.
 *
 * A schema that IS readable and genuinely lacks a group still uses the narrower MERGE ('absent'); a
 * partial or mistyped group still throws (resolve*ColumnsMode).
 */
import { resolveAwardTermsColumnsMode, resolveCompetitionColumnsMode, resolveIdvIdentityColumnsMode } from './merge-sql';

export type AwardsSchemaRead =
  | { ok: true; columns: ReadonlyArray<{ name: string; dataType: string }> }
  | { ok: false; error: unknown };

export class AwardsSchemaUnreadableError extends Error {
  constructor(detail: string, cause?: unknown) {
    super(
      `awards schema UNREADABLE (${detail}). Refusing to run: without the schema the MERGE would leave the IDV identity `
      + 'and competition columns NULL on every merged row. Nothing was downloaded or written. Fix: run with a key that can '
      + 'read usaspending.INFORMATION_SCHEMA (the ingest service account / the GitHub workflow), or grant the read key '
      + 'dataset-level read on usaspending.',
      cause === undefined ? undefined : { cause },
    );
    this.name = 'AwardsSchemaUnreadableError';
  }
}

export function resolveOptionalColumnGroups(read: AwardsSchemaRead): { idv: boolean; competition: boolean; awardTerms: boolean } {
  if (!read.ok) {
    const why = read.error instanceof Error ? read.error.message : String(read.error);
    throw new AwardsSchemaUnreadableError(why.replace(/\s+/g, ' ').slice(0, 200), read.error);
  }
  if (read.columns.length === 0) {
    throw new AwardsSchemaUnreadableError('INFORMATION_SCHEMA returned no columns for awards');
  }
  return {
    idv: resolveIdvIdentityColumnsMode(read.columns) === 'present',
    competition: resolveCompetitionColumnsMode(read.columns) === 'present',
    awardTerms: resolveAwardTermsColumnsMode(read.columns) === 'present',
  };
}
