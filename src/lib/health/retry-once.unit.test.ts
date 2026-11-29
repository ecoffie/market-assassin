import { describe, expect, it } from 'vitest';
import { runWithOneRetry } from './retry-once';

const sleep = async () => {};
const seq = (...outs: Array<{ passed: boolean; message: string } | Error>) => {
  let i = 0;
  return async () => { const o = outs[i++]; if (o instanceof Error) throw o; return o; };
};

describe('runWithOneRetry', () => {
  it('a pass is not retried', async () => {
    expect(await runWithOneRetry(seq({ passed: true, message: 'ok' }), { retry: true, sleep })).toEqual({ passed: true, message: 'ok', retried: false });
  });
  it('one transient failure then a pass = passed, first failure kept in the message', async () => {
    const r = await runWithOneRetry(seq(new Error('HTTP 503'), { passed: true, message: 'ok' }), { retry: true, sleep });
    expect(r).toMatchObject({ passed: true, retried: true });
    expect(r.message).toContain('first attempt: Error: HTTP 503');
  });
  it('two failures = failed (pages)', async () => {
    const r = await runWithOneRetry(seq({ passed: false, message: 'a' }, { passed: false, message: 'b' }), { retry: true, sleep });
    expect(r).toMatchObject({ passed: false, retried: true });
    expect(r.message).toBe('b (failed twice; first attempt: a)');
  });
  it('retry=false (a check that sends email) runs exactly once', async () => {
    let calls = 0;
    const r = await runWithOneRetry(async () => { calls++; return { passed: false, message: 'x' }; }, { retry: false, sleep });
    expect(calls).toBe(1);
    expect(r).toEqual({ passed: false, message: 'x', retried: false });
  });
});
