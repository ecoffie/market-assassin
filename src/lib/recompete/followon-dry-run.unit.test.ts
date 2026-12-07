import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

const sql = readFileSync('scripts/recompete-followon-dry-run.sql', 'utf8').replace(/^--.*$/gm, '').trim();

describe('follow-on dry-run SQL', () => {
  it('is one read-only statement whose output is grouped aggregate counts', () => {
    expect(sql).toMatch(/^WITH followons AS/i);
    expect(sql).not.toMatch(/\b(insert|update|upsert|delete|merge|alter|drop|create|truncate|copy|call|rpc)\b/i);
    expect(sql.split(';')).toHaveLength(2);
    expect(sql).toContain('GROUP BY quality_flag');
  });
});
