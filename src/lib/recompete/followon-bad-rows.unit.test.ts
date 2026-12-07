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

  it('counts the union once, by reason and by quality_flag, and lists rows', () => {
    expect(read).toContain("'distinct_bad_rows'");
    expect(read).toContain('GROUP BY reason');
    expect(read).toContain('GROUP BY flag');
    expect(read).toContain("'name_state_only'");
    expect(read).toContain("'zero_only'");
    expect(read).toContain("'both'");
    expect(read).toContain('WHERE m.name_state OR m.is_zero');
  });

  it('identifies the parent by PIID plus awarding agency, and sends an unconfirmed parent to verify_parent', () => {
    expect(read.match(/p\.awarding_agency IS NOT DISTINCT FROM f\.awarding_agency/g)).toHaveLength(2);
    expect(read).toContain("WHEN m.parent_match = 'same_agency' THEN 'flag'");
    expect(read).toContain("WHEN m.name_state THEN 'verify_parent'");
    expect(read).toContain("'cross_agency_only'");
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

  it('writes one thing: quality_flag on unflagged follow-on rows, never a delete', () => {
    expect(fix.match(/\bUPDATE\b/g)).toHaveLength(1);
    expect(fix).not.toMatch(/\b(insert|upsert|delete|merge|alter|drop|create|truncate|copy|call|rpc)\b/i);
    expect(fix).toMatch(/SET quality_flag = 'followon_state_mismatch'\s+FROM verdict v/);
    expect(fix).toMatch(/AND r\.quality_flag IS NULL/);
    expect(fix).toMatch(/AND r\.data_source = 'usaspending_followon'/);
    expect(fix).toMatch(/AND v\.name_state\s+AND v\.parent_confirmed\s+RETURNING/);
  });

  it('flags only on a parent at the same awarding agency', () => {
    expect(fix).toContain('(c.same_agency_differs AND NOT c.same_agency_matches) AS parent_confirmed');
    expect(fix.match(/p\.awarding_agency IS NOT DISTINCT FROM f\.awarding_agency/g)).toHaveLength(2);
  });

  it('does not write the zero-obligation-only rows', () => {
    const update = fix.slice(fix.indexOf('UPDATE'), fix.indexOf('RETURNING'));
    expect(update).not.toMatch(/is_zero/);
  });

  it('reports what it would change', () => {
    for (const s of ['would_flag_total', 'would_flag_row', 'null_flag_name_state_candidates', 'not_changed_already_hidden', 'not_changed_verify_parent', 'not_changed_verify_source']) {
      expect(fix).toContain(`'${s}'`);
    }
  });
});
