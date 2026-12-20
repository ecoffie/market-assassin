import { describe, expect, it } from 'vitest';
import { runDistrictFactsMerge } from './facts-ingest';

const base = { project: 'p', dataset: 'd', stagingTable: 'awards_ingest_staging' };

describe('weekly district facts MERGE', () => {
  it('skips, runs no query, when the table does not exist', () => {
    const calls: string[][] = [];
    const logs: string[] = [];
    const out = runDistrictFactsMerge({ ...base, log: (m) => logs.push(m), run: (a) => { calls.push(a); throw new Error('Not found'); } });
    expect(out.status).toBe('skipped_table_absent');
    expect(calls).toHaveLength(1);
    expect(calls[0]).toContain('show');
  });

  it('MERGEs staging into the facts table when it exists', () => {
    let sql = '';
    const out = runDistrictFactsMerge({ ...base, log: () => {}, run: (a, input) => { if (a.includes('query')) sql = input ?? ''; return '{}'; } });
    expect(out.status).toBe('merged');
    expect(sql).toContain('MERGE `p.d.award_district_facts` T');
    expect(sql).toContain('FROM `p.d.awards_ingest_staging`');
  });

  it('a failed MERGE is reported, never thrown (the awards MERGE stands)', () => {
    const logs: string[] = [];
    const out = runDistrictFactsMerge({ ...base, log: (m) => logs.push(m), run: (a) => { if (a.includes('query')) throw new Error('Unrecognized name: x\nmore'); return '{}'; } });
    expect(out).toEqual({ status: 'failed', error: 'Unrecognized name: x' });
    expect(logs.join('\n')).toMatch(/ERROR: district facts MERGE failed/);
  });
});
