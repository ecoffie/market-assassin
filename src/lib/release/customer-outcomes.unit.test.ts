import { describe, expect, it } from 'vitest';
import { outcomeVerdict } from './customer-outcomes';

describe('customer-outcome verdict', () => {
  it('the verdict: any fail is 1; an error, an empty result or a null pass is unknown (2), never a pass', () => {
    expect(outcomeVerdict([{ fn: 'a', rows: [{ check_name: 'a', pass: true, detail: {} }] }]).code).toBe(0);
    expect(outcomeVerdict([{ fn: 'a', rows: [{ check_name: 'a', pass: false, detail: {} }] }, { fn: 'b', error: 'x' }]).code).toBe(1);
    expect(outcomeVerdict([{ fn: 'a', error: 'timeout' }]).code).toBe(2);
    expect(outcomeVerdict([{ fn: 'a', rows: [] }]).code).toBe(2);
    expect(outcomeVerdict([{ fn: 'a', rows: [{ check_name: 'a', pass: null, detail: {} }] }]).code).toBe(2);
    expect(outcomeVerdict([]).code).toBe(2);
  });

  it('reports each check as a line', () => {
    expect(outcomeVerdict([{ fn: 'a', rows: [{ check_name: 'cron_job_health', pass: false, detail: { failing: ['sync-b'] } }] }]).lines).toEqual(['FAIL cron_job_health {"failing":["sync-b"]}']);
  });
});
