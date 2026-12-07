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
    expect(read).toContain('WHERE c.name_state OR c.is_zero');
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
    expect(fix).toMatch(/SET quality_flag = 'followon_state_mismatch'\s+FROM checks c/);
    expect(fix).toMatch(/AND r\.quality_flag IS NULL/);
    expect(fix).toMatch(/AND r\.data_source = 'usaspending_followon'/);
    expect(fix).toMatch(/AND c\.name_state\s+RETURNING/);
  });

  it('does not write the zero-obligation-only rows', () => {
    const update = fix.slice(fix.indexOf('UPDATE'), fix.indexOf('RETURNING'));
    expect(update).not.toMatch(/is_zero/);
  });

  it('reports what it would change', () => {
    for (const s of ['would_flag_total', 'would_flag_row', 'not_changed_already_hidden', 'not_changed_verify_source']) {
      expect(fix).toContain(`'${s}'`);
    }
  });
});
