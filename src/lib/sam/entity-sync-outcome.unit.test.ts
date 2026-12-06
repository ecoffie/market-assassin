import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  SAM_ENTITY_JOB,
  entityPullStampsDecisionMakers,
  dedupeEntityRowsByUei,
  entitySliceCheckpoint,
  entitySyncOutcome,
} from './entity-sync-outcome';

const ROUTE = readFileSync(
  join(process.cwd(), 'src/app/api/cron/sync-gov-buyer-data/route.ts'),
  'utf8',
);
const SQL = readFileSync(
  join(process.cwd(), 'supabase/migrations/20261119_sam_entities_incremental_cron.sql'),
  'utf8',
);

describe('incremental SAM entity sync', () => {
  it('does not stamp the contacts job from an entities-only pull', () => {
    expect(entityPullStampsDecisionMakers('entities')).toBe(false);
    expect(entityPullStampsDecisionMakers('contacts')).toBe(true);
    expect(entityPullStampsDecisionMakers('both')).toBe(true);
    expect(ROUTE).toContain('entityPullStampsDecisionMakers(pull)');
    expect(ROUTE).toContain('reportCronOutcome(SAM_ENTITY_JOB');
    expect(SAM_ENTITY_JOB).toBe('sync-sam-entities');
  });

  it('a slice error with nothing written is a failure, a quiet slice is not', () => {
    expect(entitySyncOutcome({ upserted: 10, errors: [] }).success).toBe(true);
    expect(entitySyncOutcome({ upserted: 0, errors: [] }).cronOutcome).toBe('success');
    const failed = entitySyncOutcome({ upserted: 0, errors: ['SAM 429'] });
    expect(failed.success).toBe(false);
    expect(failed.cronOutcome).toBe('error');
    expect(failed.disclosure).toBe('SAM 429');
    expect(entitySyncOutcome({ upserted: 4, errors: ['page 3'] }).cronOutcome).toBe('partial');
  });

  it('records a seed or checkpoint read error instead of a green empty slice', () => {
    expect(ROUTE).toMatch(/seedErr/);
    expect(ROUTE).toMatch(/sliceErr/);
  });

  it('the schedule migration stays disabled and does not delete or reload the corpus', () => {
    const sql = SQL.replace(/--.*$/gm, '');
    expect(sql).toMatch(/job_name = 'sync-sam-entities'|'\s*sync-sam-entities\s*'/);
    expect(sql).toMatch(/pull=entities/);
    expect(sql).toMatch(/false/);
    expect(sql).not.toMatch(/\bDELETE\s+FROM\b/i);
    expect(sql).not.toMatch(/\bTRUNCATE\b/i);
    expect(sql).not.toMatch(/enabled\s*=\s*true/i);
  });
});

describe('a SAM page that lists one UEI twice still lands', () => {
  // Production 2026-11-30 01:04 UTC: every slice upsert failed with
  // "ON CONFLICT DO UPDATE command cannot affect row a second time" and
  // sam_entities.synced_at stayed at 2026-11-27 while the checkpoints looked clean.
  it('keeps one row per UEI, the later one winning', () => {
    const rows = dedupeEntityRowsByUei([
      { uei: 'AAA111', legal_business_name: 'Old' },
      { uei: 'BBB222', legal_business_name: 'Other' },
      { uei: 'AAA111', legal_business_name: 'New' },
      { uei: null, legal_business_name: 'No UEI' },
    ]);
    expect(rows.map((r) => r.uei)).toEqual(['AAA111', 'BBB222']);
    expect(rows.find((r) => r.uei === 'AAA111')?.legal_business_name).toBe('New');
  });

  it('the route dedupes before the upsert', () => {
    expect(ROUTE).toMatch(/const rows = dedupeEntityRowsByUei\(result\.entities/);
  });
});

describe('a failed slice write is not a clean checkpoint', () => {
  it('keeps the error and the last page that landed', () => {
    expect(entitySliceCheckpoint({ done: false, nextPage: 60, sliceError: 'entities 518210 p61: boom' })).toEqual({
      last_page: 60,
      status: 'error',
      last_error: 'entities 518210 p61: boom',
    });
  });

  it('a clean slice still advances or completes', () => {
    expect(entitySliceCheckpoint({ done: false, nextPage: 65, sliceError: null })).toEqual({
      last_page: 65, status: 'in_progress', last_error: null,
    });
    expect(entitySliceCheckpoint({ done: true, nextPage: 65, sliceError: null })).toEqual({
      last_page: 0, status: 'complete', last_error: null,
    });
  });

  it('the route no longer clears last_error after a failed upsert', () => {
    expect(ROUTE).toContain('entitySliceCheckpoint({ done, nextPage: page - 1, sliceError })');
    const cp = ROUTE.slice(ROUTE.indexOf('entitySliceCheckpoint({ done'));
    expect(cp.slice(0, 300)).not.toContain('last_error: null');
  });
});
