import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { classifyCompetition } from '@/lib/opportunities/competition-facts';
import {
  buildWarehouseCompetitionSql, competitionUpdateFor, missingWarehouseColumns, REQUIRED_WAREHOUSE_COLUMNS, tallyUpdates,
  warehouseToAwardFields, type WarehouseCompetitionRow,
} from './competition-backfill';

const NOW = '2020-01-15T00:00:00.000Z';
const row = (o: Partial<WarehouseCompetitionRow>): WarehouseCompetitionRow => ({
  award_id: 'CONT_AWD_X', extent_competed_code: null, extent_competed: null, set_aside: null,
  number_of_offers_received: null, fair_opportunity_limited_sources: null, ...o,
});

describe('competitionUpdateFor — same meaning as the live competition object', () => {
  it('competed with offers and a set-aside: class, offers and label come from classifyCompetition itself', () => {
    const r = row({ extent_competed_code: 'A', extent_competed: 'FULL AND OPEN COMPETITION', set_aside: '8(A) COMPETED', number_of_offers_received: '2' });
    const u = competitionUpdateFor('CONT_AWD_X', r, NOW);
    const live = classifyCompetition(warehouseToAwardFields(r));
    expect(u).toMatchObject({ competition_class: 'competed', number_of_offers: 2, competition_type: live.label, competition_fields_source: 'bq_awards_competition', competition_checked_at: NOW });
    expect(live.class).toBe('competed');
  });

  it('not competed is its own class (never "1 bidder"); unknown offers stay NULL, never 0', () => {
    const u = competitionUpdateFor('C', row({ extent_competed_code: 'C', extent_competed: 'NOT COMPETED' }), NOW);
    expect(u.competition_class).toBe('not_competed');
    expect(u.number_of_offers).toBeNull();
  });

  it('an order: the fair-opportunity text decides, and order_competed_among_holders carries it', () => {
    const given = competitionUpdateFor('C', row({ fair_opportunity_limited_sources: 'FAIR OPPORTUNITY GIVEN', number_of_offers_received: 3 }), NOW);
    expect(given).toMatchObject({ competition_class: 'competed', order_competed_among_holders: true, order_fair_opportunity: 'FAIR OPPORTUNITY GIVEN', number_of_offers: 3 });
    const exception = competitionUpdateFor('C', row({ fair_opportunity_limited_sources: 'ONLY ONE SOURCE - OTHER' }), NOW);
    expect(exception).toMatchObject({ competition_class: 'not_competed', order_competed_among_holders: false });
  });

  it('matched but no competition fields on any transaction: class unknown, no label, source still recorded', () => {
    expect(competitionUpdateFor('C', row({}), NOW)).toMatchObject({ competition_class: 'unknown', competition_type: null, number_of_offers: null, competition_fields_source: 'bq_awards_competition' });
  });

  it('unmatched award: unknown with NO source (the RPC keeps the row\'s existing offers/type)', () => {
    expect(competitionUpdateFor('C', undefined, NOW)).toEqual({
      contract_id: 'C', competition_class: 'unknown', number_of_offers: null, competition_type: null,
      order_fair_opportunity: null, order_competed_among_holders: null, competition_fields_source: null, competition_checked_at: NOW,
    });
  });

  it('the stated sole-source reason is never invented: the warehouse holds only its code', () => {
    expect(warehouseToAwardFields(row({ extent_competed_code: 'C' })).other_than_full_and_open_description).toBeNull();
  });
});

describe('warehouse query and guards', () => {
  it('exact award_id join, earliest non-null value per field, bind parameter only', () => {
    const sql = buildWarehouseCompetitionSql('`market-assasin.usaspending.awards`');
    expect(sql).toMatch(/WHERE award_id IN UNNEST\(@ids\)/);
    expect(sql).not.toMatch(/piid/i);
    for (const c of ['extent_competed_code', 'extent_competed', 'set_aside', 'number_of_offers_received', 'fair_opportunity_limited_sources']) {
      expect(sql).toContain(`ARRAY_AGG(${c} IGNORE NULLS ORDER BY action_date, mod_number LIMIT 1)[SAFE_OFFSET(0)] AS ${c}`);
    }
  });

  it('refuses while the #2643 columns are absent', () => {
    expect(missingWarehouseColumns(['award_id', 'action_date', 'mod_number', 'set_aside'])).toEqual(['extent_competed_code', 'extent_competed', 'number_of_offers_received', 'fair_opportunity_limited_sources']);
    expect(missingWarehouseColumns([...REQUIRED_WAREHOUSE_COLUMNS].map((c) => c.toUpperCase()))).toEqual([]);
  });

  it('tally separates unmatched from matched-unknown and counts 1–2 offers', () => {
    const t = tallyUpdates([
      competitionUpdateFor('a', row({ extent_competed_code: 'A', number_of_offers_received: 1 }), NOW),
      competitionUpdateFor('b', row({ extent_competed_code: 'C' }), NOW),
      competitionUpdateFor('c', row({}), NOW),
      competitionUpdateFor('d', undefined, NOW),
    ]);
    expect(t).toMatchObject({ checked: 4, matched: 3, unmatched: 1, competed: 1, not_competed: 1, unknown_matched: 1, with_offers: 1, one_or_two_offers: 1 });
  });
});

describe('migration', () => {
  const sql = readFileSync(join(process.cwd(), 'supabase/migrations/20261206_recompete_competition_fields.sql'), 'utf8');
  it('additive: the five columns, the class check, the RPC; no DML outside the RPC body', () => {
    for (const c of ['competition_class', 'order_fair_opportunity', 'order_competed_among_holders', 'competition_fields_source', 'competition_checked_at']) {
      expect(sql).toMatch(new RegExp(`ADD COLUMN IF NOT EXISTS ${c}\\b`));
    }
    expect(sql).toMatch(/competition_class IN \('competed', 'not_competed', 'unknown'\)/);
    expect(sql).not.toMatch(/set_aside_type\s*=/);
    expect(sql).not.toMatch(/^\s*(DELETE|TRUNCATE|DROP|INSERT)\b/im);
    expect(sql).toMatch(/REVOKE ALL ON FUNCTION bulk_update_recompete_competition\(jsonb\) FROM PUBLIC, anon, authenticated;/);
    expect(sql).toMatch(/GRANT EXECUTE ON FUNCTION bulk_update_recompete_competition\(jsonb\) TO service_role;/);
  });
  it('provides a separate idempotent rollback for every added object and the exact ledger version', () => {
    const rollback = readFileSync(join(process.cwd(), 'supabase/rollbacks/20261206_recompete_competition_fields.down.sql'), 'utf8');
    const addedColumns = [...sql.matchAll(/ADD COLUMN IF NOT EXISTS (\w+)/g)].map((match) => match[1]);
    const droppedColumns = [...rollback.matchAll(/DROP COLUMN IF EXISTS (\w+)/g)].map((match) => match[1]);
    expect(droppedColumns).toEqual(addedColumns);
    expect(rollback).toMatch(/DROP FUNCTION IF EXISTS public\.bulk_update_recompete_competition\(jsonb\)/);
    expect(rollback).toMatch(/DROP INDEX IF EXISTS public\.idx_recompete_competition_unchecked/);
    expect(rollback).toMatch(/DROP CONSTRAINT IF EXISTS recompete_competition_class_check/);
    expect(rollback).toContain("WHERE version = '20261206_recompete_competition_fields.sql'");
  });
  it('the RPC only overwrites offers/type on a warehouse match', () => {
    expect(sql).toMatch(/number_of_offers\s+= CASE WHEN r\.competition_fields_source IS NOT NULL THEN r\.number_of_offers ELSE t\.number_of_offers END/);
    expect(sql).toMatch(/competition_type\s+= CASE WHEN r\.competition_fields_source IS NOT NULL THEN r\.competition_type ELSE t\.competition_type END/);
  });
});
