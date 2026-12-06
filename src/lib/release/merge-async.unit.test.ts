import { describe, it, expect, vi } from 'vitest';
import { commitParentsVia, mainTipVia, mainTipWithDateVia, mergeAsync, parseGhInclude, trunkDriftFiles, pollDelayMs, POLL_TIMEOUT_MS, type AsyncMergeHttpResult, type MergeAsyncDeps } from './merge-async';

const SHA = 'a'.repeat(40);
const MERGE = 'b'.repeat(40);

function deps(put: AsyncMergeHttpResult, gets: AsyncMergeHttpResult[] = [], readBack = { merged: false, mergeCommitSha: null as string | null }) {
  let t = 0;
  const calls = { put: [] as Array<Record<string, string>>, get: [] as string[], sleeps: 0 };
  const d: MergeAsyncDeps = {
    put: vi.fn(async (_n, fields) => { calls.put.push(fields); return put; }),
    get: vi.fn(async (_n, uuid) => { calls.get.push(uuid); return gets.length > 1 ? gets.shift()! : gets[0] ?? { status: 404, body: {} }; }),
    readMerge: vi.fn(async () => readBack),
    sleep: vi.fn(async (ms) => { calls.sleeps++; t += ms; }),
    now: () => t,
  };
  return { d, calls };
}

describe('mergeAsync (GitHub async merge API, pinned to a head SHA)', () => {
  it('sends sha + merge_method=merge + merge_action=direct_merge (never the queue)', async () => {
    const { d, calls } = deps({ status: 202, body: { status: 'pending', details: { uuid: 'u1' } } }, [{ status: 200, body: { status: 'merged', details: { message: 'ok', sha: MERGE } } }]);
    await mergeAsync(7, SHA, d);
    expect(calls.put[0]).toEqual({ sha: SHA, merge_method: 'merge', merge_action: 'direct_merge' });
  });

  it('202 → polls the uuid until merged, returning the merge commit', async () => {
    const { d, calls } = deps({ status: 202, body: { status: 'pending', details: { uuid: 'u1' } } }, [
      { status: 200, body: { status: 'pending', details: { uuid: 'u1' } } },
      { status: 200, body: { status: 'merged', details: { message: 'merged', sha: MERGE } } },
    ]);
    expect(await mergeAsync(7, SHA, d)).toEqual({ ok: true, mergeSha: MERGE });
    expect(calls.get).toEqual(['u1', 'u1']);
  });

  it('a merged result without details.sha reads the merge commit back from the PR', async () => {
    const { d } = deps({ status: 202, body: { status: 'pending', details: { uuid: 'u1' } } }, [{ status: 200, body: { status: 'merged', details: { message: 'merged' } } }], { merged: true, mergeCommitSha: MERGE });
    expect(await mergeAsync(7, SHA, d)).toEqual({ ok: true, mergeSha: MERGE });
  });

  it('merged but no merge commit readable → not ok (unknown), never a guessed SHA', async () => {
    const { d } = deps({ status: 202, body: { status: 'pending', details: { uuid: 'u1' } } }, [{ status: 200, body: { status: 'merged', details: { message: 'merged' } } }]);
    const r = await mergeAsync(7, SHA, d);
    expect(r.ok).toBe(false);
  });

  it('failed → not ok, with GitHub’s message', async () => {
    const { d } = deps({ status: 202, body: { status: 'pending', details: { uuid: 'u1' } } }, [{ status: 200, body: { status: 'failed', details: { message: 'Required status check "verify" is expected.' } } }]);
    expect(await mergeAsync(7, SHA, d)).toEqual({ ok: false, reason: 'merge failed: Required status check "verify" is expected.' });
  });

  it('enqueued is NOT a merge (final for queue requests; it may still land) → unknown, never success', async () => {
    const { d } = deps({ status: 202, body: { status: 'pending', details: { uuid: 'u1' } } }, [{ status: 200, body: { status: 'enqueued', details: { message: 'queued' } } }]);
    const r = await mergeAsync(7, SHA, d);
    expect(r).toMatchObject({ ok: false, unknown: true });
    expect((r as { reason: string }).reason).toMatch(/enqueued.*not merged/);
  });

  it('200 already merged → ok with the merge commit; 200 already queued → refused', async () => {
    expect(await mergeAsync(7, SHA, deps({ status: 200, body: { status: 'merged', details: { message: 'already', sha: MERGE } } }).d)).toEqual({ ok: true, mergeSha: MERGE });
    expect((await mergeAsync(7, SHA, deps({ status: 200, body: { status: 'enqueued', details: { message: 'queued' } } }).d)).ok).toBe(false);
  });

  it('409 reuses the pending request ONLY when it targets the same head SHA', async () => {
    const same = deps({ status: 409, body: { details: { uuid: 'u9', expected_head_sha: SHA, merge_method: 'merge', merge_action: 'direct_merge', bypass_rules: false } } }, [{ status: 200, body: { status: 'merged', details: { message: 'ok', sha: MERGE } } }]);
    expect(await mergeAsync(7, SHA, same.d)).toEqual({ ok: true, mergeSha: MERGE });
    const other = deps({ status: 409, body: { details: { uuid: 'u9', expected_head_sha: 'c'.repeat(40) } } });
    const r = await mergeAsync(7, SHA, other.d);
    expect(r.ok).toBe(false);
    expect(other.calls.get).toEqual([]); // never polls a stranger's request
  });

  it('400 / 403 / 422 → refused with the status, nothing polled', async () => {
    for (const status of [400, 403, 422]) {
      const { d, calls } = deps({ status, body: { message: 'nope' } });
      expect(await mergeAsync(7, SHA, d)).toEqual({ ok: false, reason: `merge-async refused: HTTP ${status} nope` });
      expect(calls.get).toEqual([]);
    }
  });

  it('a request that never settles times out as UNKNOWN, never success', async () => {
    const { d, calls } = deps({ status: 202, body: { status: 'pending', details: { uuid: 'u1' } } }, [{ status: 200, body: { status: 'pending', details: { uuid: 'u1' } } }]);
    const r = await mergeAsync(7, SHA, d);
    expect(r).toMatchObject({ ok: false });
    expect((r as { reason: string }).reason).toMatch(/still pending.*unknown/);
    expect(calls.sleeps).toBeGreaterThan(0);
    expect(calls.sleeps).toBeLessThanOrEqual(30);
  });

  it('a 404 on the status read (expired/unknown uuid) is not ok', async () => {
    const { d } = deps({ status: 202, body: { status: 'pending', details: { uuid: 'u1' } } }, [{ status: 404, body: {} }]);
    expect((await mergeAsync(7, SHA, d)).ok).toBe(false);
  });
});

describe('parseGhInclude (gh api -i output, including 4xx that gh exits non-zero on)', () => {
  it('reads the status line and the JSON body after the blank line', () => {
    expect(parseGhInclude('HTTP/2.0 202 Accepted\r\nContent-Type: application/json\r\n\r\n{"status":"pending","details":{"uuid":"u1"}}'))
      .toEqual({ status: 202, body: { status: 'pending', details: { uuid: 'u1' } } });
    expect(parseGhInclude('HTTP/2.0 409 Conflict\nX: y\n\n{"details":{"uuid":"u9","expected_head_sha":"abc"}}').status).toBe(409);
  });
  it('a non-JSON body is kept as a message; a missing status line is 0 (never a guessed 2xx)', () => {
    expect(parseGhInclude('HTTP/1.1 502 Bad Gateway\n\n<html>oops</html>')).toEqual({ status: 502, body: { message: '<html>oops</html>' } });
    expect(parseGhInclude('garbage').status).toBe(0);
  });
});

describe('Codex on the HIGH release-tooling change', () => {
  it('a 409 for the same head but different options (method / bypass_rules) is NOT adopted', async () => {
    for (const details of [
      { uuid: 'u9', expected_head_sha: SHA, merge_method: 'squash', merge_action: 'direct_merge' },
      { uuid: 'u9', expected_head_sha: SHA, merge_method: 'merge', merge_action: 'direct_merge', bypass_rules: true },
      { uuid: 'u9', expected_head_sha: SHA, merge_method: 'merge', merge_action: 'merge_queue' },
    ]) {
      const { d, calls } = deps({ status: 409, body: { details } });
      expect((await mergeAsync(7, SHA, d)).ok).toBe(false);
      expect(calls.get).toEqual([]);
    }
  });

  it('after GitHub ACCEPTED the write, a failed poll / timeout / 404 is UNKNOWN (the merge may still land)', async () => {
    const t = deps({ status: 202, body: { status: 'pending', details: { uuid: 'u1' } } }, [{ status: 200, body: { status: 'pending' } }]);
    expect(await mergeAsync(7, SHA, t.d)).toMatchObject({ ok: false, unknown: true });
    const g = deps({ status: 202, body: { status: 'pending', details: { uuid: 'u1' } } }, [{ status: 404, body: {} }]);
    expect(await mergeAsync(7, SHA, g.d)).toMatchObject({ ok: false, unknown: true });
    const e = deps({ status: 202, body: { status: 'pending', details: { uuid: 'u1' } } }, [{ status: 502, body: {} }]);
    expect(await mergeAsync(7, SHA, e.d)).toMatchObject({ ok: false, unknown: true });
    // a refusal BEFORE acceptance is not unknown
    const r = await mergeAsync(7, SHA, deps({ status: 422, body: { message: 'no' } }).d);
    expect(r).toEqual({ ok: false, reason: 'merge-async refused: HTTP 422 no' });
  });
});

describe('trunkDriftFiles (git, canonical repo, renames split)', () => {
  it('fetches main from the CANONICAL repo URL (never origin) and diffs with --no-renames', () => {
    const calls: string[][] = [];
    const run = (a: string[]) => {
      calls.push(a);
      if (a[0] === 'cat-file') throw new Error('missing');
      if (a[0] === 'merge-base') return 'c'.repeat(40) + '\n';
      if (a.includes('diff')) return 'src/old.ts\0src/new.ts\0src/café.ts\0';
      return '';
    };
    expect(trunkDriftFiles(run, 'ecoffie/market-assassin', SHA)).toEqual(['src/old.ts', 'src/new.ts', 'src/café.ts']);
    expect(calls[0]).toEqual(['fetch', '-q', '--no-tags', 'https://github.com/ecoffie/market-assassin.git', '+refs/heads/main:refs/release-train/upstream-main']);
    expect(calls.some((a) => a[0] === 'fetch' && a.includes(SHA) && a.includes('https://github.com/ecoffie/market-assassin.git'))).toBe(true);
    // literal (unquoted, NUL-separated) paths so a non-ASCII name matches GitHub's filename
    expect(calls.find((a) => a.includes('diff'))).toEqual(['-c', 'core.quotePath=false', 'diff', '--name-only', '--no-renames', '-z', 'c'.repeat(40), 'refs/release-train/upstream-main']);
    expect(calls.flat()).not.toContain('origin/main');
  });
  it('no merge-base -> throws (drift unknown), never an empty "no drift" list', () => {
    const run = (a: string[]) => (a[0] === 'merge-base' ? '' : '');
    expect(() => trunkDriftFiles(run, 'o/r', SHA)).toThrow(/no merge-base/);
  });
});

describe('once GitHub MAY have accepted the write, anything short of a confirmed merge is UNKNOWN', () => {
  const unknownCases: Array<[string, Parameters<typeof deps>]> = [
    ['200 already queued', [{ status: 200, body: { status: 'enqueued', details: { message: 'queued' } } }]],
    ['202 without a uuid', [{ status: 202, body: { status: 'pending', details: {} } }]],
    ['409 for a different head', [{ status: 409, body: { details: { uuid: 'u9', expected_head_sha: 'c'.repeat(40) } } }]],
    ['409 same head, other options', [{ status: 409, body: { details: { uuid: 'u9', expected_head_sha: SHA, merge_method: 'squash', merge_action: 'direct_merge' } } }]],
    ['5xx on the PUT', [{ status: 502, body: {} }]],
    ['unparseable PUT (status 0)', [{ status: 0, body: {} }]],
    ['merged but no merge commit', [{ status: 200, body: { status: 'merged', details: { message: 'x' } } }]],
  ];
  for (const [name, args] of unknownCases) {
    it(name, async () => { expect(await mergeAsync(7, SHA, deps(...args).d)).toMatchObject({ ok: false, unknown: true }); });
  }
  it('a PUT that throws (timeout) is unknown; a poll that throws is unknown', async () => {
    const t = deps({ status: 202, body: {} }); t.d.put = async () => { throw new Error('ETIMEDOUT'); };
    expect(await mergeAsync(7, SHA, t.d)).toMatchObject({ ok: false, unknown: true });
    const g = deps({ status: 202, body: { status: 'pending', details: { uuid: 'u1' } } }); g.d.get = async () => { throw new Error('socket hang up'); };
    expect(await mergeAsync(7, SHA, g.d)).toMatchObject({ ok: false, unknown: true });
  });
  it('an explicit pre-acceptance refusal (400/403/404/422) stays a plain refusal', async () => {
    for (const status of [400, 403, 404, 422]) expect(await mergeAsync(7, SHA, deps({ status, body: { message: 'x' } }).d)).toEqual({ ok: false, reason: `merge-async refused: HTTP ${status} x` });
  });
});

describe('poll backoff (Reviewer B on #3061: the fixed 3s poll was ~200 REST calls per merge)', () => {
  it('schedule is 5s, 10s, 20s, then 30s steady', () => {
    expect([0, 1, 2, 3, 4, 10].map(pollDelayMs)).toEqual([5_000, 10_000, 20_000, 30_000, 30_000, 30_000]);
  });
  it('a request pending for the WHOLE window makes at most 30 status calls, waits the full window, then is UNKNOWN', async () => {
    const { d, calls } = deps({ status: 202, body: { status: 'pending', details: { uuid: 'u1' } } }, [{ status: 200, body: { status: 'pending', details: { uuid: 'u1' } } }]);
    let waited = 0;
    const sleep = d.sleep; d.sleep = async (ms) => { waited += ms; await sleep(ms); };
    const r = await mergeAsync(7, SHA, d);
    expect(r).toMatchObject({ ok: false, unknown: true });
    expect(calls.get.length).toBeLessThanOrEqual(30);
    expect(calls.get.length).toBeGreaterThanOrEqual(20);
    expect(waited).toBe(POLL_TIMEOUT_MS); // the window is still honoured in full (never a shorter give-up)
  });
});

describe('commitParentsVia (projects only the parents, so a huge merge commit cannot overflow the buffer)', () => {
  const A = 'a'.repeat(40); const B = 'b'.repeat(40);
  it('asks gh for [.parents[].sha] only and returns full SHAs', () => {
    const calls: string[][] = [];
    const out = commitParentsVia((a) => { calls.push(a); return `["${A}","${B}"]\n`; }, 'ecoffie/market-assassin', 'c'.repeat(40));
    expect(out).toEqual([A, B]);
    expect(calls[0]).toEqual(['api', `repos/ecoffie/market-assassin/commits/${'c'.repeat(40)}`, '--jq', '[.parents[].sha]']);
  });
  it('anything but an array of full SHAs throws (never a guessed parent list)', () => {
    expect(() => commitParentsVia(() => '{"message":"Not Found"}', 'o/r', 'c'.repeat(40))).toThrow(/unexpected parents/);
    expect(() => commitParentsVia(() => '["abc"]', 'o/r', 'c'.repeat(40))).toThrow(/unexpected parents/);
    expect(() => commitParentsVia(() => '', 'o/r', 'c'.repeat(40))).toThrow(/unexpected parents/);
  });
});

describe('mainTipVia (only the SHA, so a large merge at main\'s tip cannot overflow the buffer)', () => {
  it('asks gh for .sha only and returns it', () => {
    const calls: string[][] = [];
    expect(mainTipVia((a) => { calls.push(a); return `${'d'.repeat(40)}\n`; }, 'ecoffie/market-assassin')).toBe('d'.repeat(40));
    expect(calls[0]).toEqual(['api', 'repos/ecoffie/market-assassin/commits/main', '--jq', '.sha']);
  });
  it('anything but a full SHA throws (never a guessed tip)', () => {
    expect(() => mainTipVia(() => '{"sha":"' + 'd'.repeat(40) + '","files":[]}', 'o/r')).toThrow(/unexpected main tip/);
    expect(() => mainTipVia(() => '', 'o/r')).toThrow(/unexpected main tip/);
  });
  it('the real train script reads main\'s tip through mainTipVia, never the full commit object', async () => {
    const { readFileSync } = await import('node:fs');
    const src = readFileSync(`${process.cwd()}/scripts/release/train.ts`, 'utf8');
    expect(src).toMatch(/mainTip: async \(\) => mainTipVia\(/);
    expect(src).not.toMatch(/gh<\{ sha: string \}>\(`repos\/\$\{REPO\}\/commits\/main`\)/);
  });
});

describe('mainTipWithDateVia (prod-check reads only the SHA and committer date)', () => {
  const D = 'd'.repeat(40);
  it('asks gh for the two fields only and returns the commit-object shape', () => {
    const calls: string[][] = [];
    const t = mainTipWithDateVia((a) => { calls.push(a); return JSON.stringify({ sha: D, date: '2015-12-01T10:00:00Z' }); }, 'ecoffie/market-assassin');
    expect(t).toEqual({ sha: D, commit: { committer: { date: '2015-12-01T10:00:00Z' } } });
    expect(calls[0]).toEqual(['api', 'repos/ecoffie/market-assassin/commits/main', '--jq', '{sha: .sha, date: .commit.committer.date}']);
  });
  it('a missing date is null (never invented); a bad SHA throws', () => {
    expect(mainTipWithDateVia(() => JSON.stringify({ sha: D, date: null }), 'o/r').commit.committer).toBeNull();
    expect(() => mainTipWithDateVia(() => JSON.stringify({ sha: 'abc', date: 'x' }), 'o/r')).toThrow(/unexpected main tip/);
    expect(() => mainTipWithDateVia(() => '', 'o/r')).toThrow(/unexpected main tip/);
  });
  it('the real prod-check script reads main through it, never the full commit object', async () => {
    const { readFileSync } = await import('node:fs');
    const src = readFileSync(`${process.cwd()}/scripts/release/prod-check.ts`, 'utf8');
    expect(src).toMatch(/tip = mainTipWithDateVia\(/);
    // the full-object read survives ONLY as the no-CLI REST fallback (fetch has no child-process buffer)
    expect(src).toMatch(/code !== 'ENOENT'\) throw e;\s*tip = await gh</);
  });
});

