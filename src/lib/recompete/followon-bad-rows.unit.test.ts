import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

const strip = (path: string) => readFileSync(path, 'utf8').replace(/^--.*$/gm, '').trim();
const read = strip('scripts/recompete-followon-bad-rows.sql');
const fix = strip('scripts/recompete-followon-quarantine-dry-run.sql');
const WRITE_WORDS = /\b(insert|update|upsert|delete|merge|alter|drop|create|truncate|copy|call|rpc|grant|revoke|vacuum|commit)\b/i;

describe('follow-on bad-rows read script', () => {
  it('is one read-only SELECT', () => {
    expect(read).toMatch(/^SELECT /i);
    expect(read).not.toMatch(WRITE_WORDS);
    expect(read).not.toMatch(/\b(begin|rollback|set)\b/i);
    expect(read.split(';')).toHaveLength(2);
  });

  it('keeps only is_zero in the actionable bad union after demoting name_state to informational-only', () => {
    expect(read).toContain("'distinct_bad_rows'");
    expect(read).toContain('GROUP BY src, reason');
    expect(read).toContain('GROUP BY src, flag');
    expect(read).toContain("'zero_only'");
    const badBlock = read.slice(read.indexOf('bad AS ('), read.indexOf("SELECT 'population'"));
    expect(badBlock).toContain('WHERE c.is_zero');
    expect(badBlock).not.toContain('WHERE c.name_state');
    expect(badBlock).not.toContain("THEN 'flag'");
    expect(badBlock).not.toContain("THEN 'verify_parent'");
  });

  it('keeps name_state, parent_match, and early_start_90d informational-only across the full population', () => {
    expect(read).toContain('p.awarding_agency IS NOT DISTINCT FROM f.awarding_agency');
    expect(read).toContain("'name_state_population'");
    expect(read).toContain("'name_state_by_parent_match'");
    expect(read).toContain("'cross_agency_only'");
    expect(read).toContain("'early_start_90d_population'");
    expect(read).toContain("'early_start_90d_in_union'");
    expect(read).toContain('> 90');
    const badBlock = read.slice(read.indexOf('bad AS ('), read.indexOf("SELECT 'population'"));
    expect(badBlock.slice(badBlock.indexOf('CASE WHEN c.quality_flag IS NOT NULL'), badBlock.indexOf('c.followon_captured_at'))).not.toMatch(/name_state|parent_match|early/);
    expect(badBlock.slice(badBlock.indexOf('FROM pop c'))).not.toMatch(/name_state|parent_match|early/);
  });

  it('covers both sources, reports each, and uses one join rather than a correlated EXISTS per row', () => {
    expect(read).toContain("WHERE data_source IN ('usaspending_followon', 'usaspending-sync')");
    expect(read).toContain('AND predecessor_piid IS NOT NULL');
    expect(read).toContain("'ALL' AS src");
    expect(read).toMatch(/SELECT section, data_source,/);
    expect(read).not.toMatch(/\bEXISTS\b/i);
    expect(read.match(/LEFT JOIN recompete_opportunities p\b/g)).toHaveLength(1);
  });

  it('never outputs a name or a contact column', () => {
    const finalSelect = read.slice(0, read.indexOf('FROM ('));
    expect(finalSelect).not.toMatch(/incumbent_name|email|phone|contact|uei/i);
  });
});

describe('follow-on quarantine fix script', () => {
  it('is a dry run: one transaction that ends in ROLLBACK and never commits', () => {
    expect(fix).toMatch(/^BEGIN;/);
    expect(fix).toMatch(/ROLLBACK;$/);
    expect(fix.match(/\bBEGIN\b/gi)).toHaveLength(1);
    expect(fix.match(/\bROLLBACK\b/gi)).toHaveLength(1);
    expect(fix).not.toMatch(/\b(commit|savepoint|release)\b/i);
    expect(fix).not.toMatch(/^\s*END\s*;/im);
    expect(fix).not.toMatch(/\\if|\\set|\\gset|apply/i);
  });

  it('writes one thing: quality_flag on unflagged follow-on rows gated by should_flag (false for both writers), never a delete', () => {
    expect(fix.match(/\bUPDATE\b/g)).toHaveLength(1);
    expect(fix).not.toMatch(/\b(insert|upsert|delete|merge|alter|drop|create|truncate|copy|call|rpc)\b/i);
    expect(fix).toMatch(/SET quality_flag = 'followon_state_mismatch'\s+FROM verdict v/);
    expect(fix).toMatch(/AND r\.quality_flag IS NULL/);
    expect(fix).toMatch(/AND r\.data_source IN \('usaspending_followon', 'usaspending-sync'\)\s+AND r\.predecessor_piid IS NOT NULL/);
    expect(fix).toMatch(/AND v\.should_flag\s+RETURNING/);
    expect(fix).toContain('false AS should_flag');
  });

  it('uses one hash-join with parent_confirmed informational tracking and no EXISTS or early_start', () => {
    expect(fix).toContain('(j.same_agency_differs AND NOT j.same_agency_matches) AS parent_confirmed');
    expect(fix).toContain('p.awarding_agency IS NOT DISTINCT FROM f.awarding_agency');
    expect(fix).not.toMatch(/\bEXISTS\b/i);
    expect(fix).not.toMatch(/early_start/);
  });

  it('does not write zero-obligation rows or informational name_state rows', () => {
    const update = fix.slice(fix.indexOf('UPDATE'), fix.indexOf('RETURNING'));
    expect(update).not.toMatch(/is_zero/);
    expect(update).not.toMatch(/name_state/);
    expect(update).not.toMatch(/parent_confirmed/);
  });

  it('reports zero flagged rows alongside informational name_state and verify_source counts', () => {
    for (const s of [
      'would_flag_total',
      'would_flag_row',
      'informational_name_state_live',
      'informational_name_state_same_agency_live',
      'informational_name_state_unconfirmed_parent_live',
      'not_changed_already_hidden',
      'not_changed_verify_source',
    ]) {
      expect(fix).toContain(`'${s}'`);
    }
  });
});
