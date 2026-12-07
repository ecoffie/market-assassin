import { EventEmitter } from 'node:events';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { resolve } from 'node:path';
import vm from 'node:vm';
import { createClient } from '@supabase/supabase-js';
import { describe, expect, it } from 'vitest';

const worker = 'scripts/transcribe-govcon-podcast.js';
const queue = 'scripts/queue-podcast-transcriptions.js';
const require = createRequire(import.meta.url);

type RestCall = { url: URL; method: string; body: Record<string, unknown>; headers: Headers };
type RestResponder = (request: RestCall) => Response;
const receipt = (count: number, status = 204) => new Response(null, {
  status, headers: { 'Content-Range': '*/' + count },
});
const dbError = (message: string, code = 'XX000') => Response.json({ code, message }, { status: 400 });
const forbidFetch: typeof fetch = async () => { throw new Error('Unexpected external fetch'); };

async function run(
  script: string,
  args: string[],
  rest: RestResponder,
  externalFetch: typeof fetch = forbidFetch,
  clock?: { now: () => number; timeout: typeof AbortSignal.timeout },
) {
  const logs: string[] = [];
  const requests: RestCall[] = [];
  const processShim: { argv: string[]; env: { PROVIDER: string }; exit: (code: number) => void; exitCode?: number } = {
    argv: ['node', script, ...args],
    env: { PROVIDER: 'groq' },
    exit: (code) => { processShim.exitCode = code; },
  };
  const supabase = createClient('http://127.0.0.1:1', 'fixture-key', {
    auth: { persistSession: false, autoRefreshToken: false },
    global: {
      fetch: async (input, init) => {
        const request = {
          url: new URL(String(input)),
          method: init?.method ?? 'GET',
          body: init?.body ? JSON.parse(String(init.body)) : {},
          headers: new Headers(init?.headers),
        };
        requests.push(request);
        return rest(request);
      },
    },
  });
  class FixtureDate extends Date {
    constructor(value?: number) { super(value ?? clock!.now()); }
    static now() { return clock!.now(); }
  }
  const ctx = vm.createContext({
    __dirname: resolve('scripts'),
    process: processShim, Date: clock ? FixtureDate : Date, FormData, Blob, AbortController,
    AbortSignal: clock ? { timeout: clock.timeout, any: AbortSignal.any } : AbortSignal,
    setTimeout, clearTimeout,
    console: {
      log: (...args: unknown[]) => logs.push(args.join(' ')),
      error: (...args: unknown[]) => logs.push(args.join(' ')),
    },
    fetch: externalFetch,
    require: (name: string) => {
      if (name === 'fs') return {
        readFileSync: (file: string) => file.endsWith('.env.local') ? 'GROQ_API_KEY=fixture-key' : Buffer.from('synthetic audio'),
        statSync: () => ({ size: 10 }),
        unlinkSync: () => {},
      };
      if (name === 'child_process') return {
        spawn: () => {
          const child = Object.assign(new EventEmitter(), { stderr: new EventEmitter() });
          queueMicrotask(() => child.emit('exit', 0));
          return child;
        },
      };
      if (name === '@supabase/supabase-js') return { createClient: () => supabase };
      return require(name);
    },
  });
  const source = readFileSync(script, 'utf8').replace('\nmain().catch(', '\nglobalThis.finished = main().catch(');
  vm.runInContext(source, ctx, { filename: script });
  await ctx.finished;
  return { logs: logs.join('\n'), requests, exitCode: processShim.exitCode ?? 0 };
}

function expectExactMutation({ url, headers }: RestCall) {
  expect(url.searchParams.has('limit')).toBe(false);
  expect(url.searchParams.has('select')).toBe(false);
  expect(headers.get('prefer')).toContain('count=exact');
}

function workerFixture(segmentsOnly: boolean, options: {
  empty?: boolean; lost?: boolean; wrongCount?: boolean; badTimestamp?: boolean;
} = {}) {
  const attempt = segmentsOnly ? 'segment_attempts' : 'attempts';
  const state = segmentsOnly ? 'segment_status' : 'status';
  let listReads = 0;
  let providerCalls = 0;
  const fixture = {
    rest: (request: RestCall) => {
      const { method, url, body } = request;
      if (url.pathname.endsWith('/rpc/replace_podcast_segments')) {
        expect(body.p_expected_attempts).toBe(2);
        expect(body.p_transcript_text).toBe(segmentsOnly ? undefined : 'Hi.');
        expect(Object.keys(body).some(key => key.startsWith('p_rag_'))).toBe(false);
        return options.lost ? dbError('expected claim not visible', 'PPC01')
          : Response.json({ segment_count: options.wrongCount ? 0 : 1 });
      }
      const params = url.searchParams;
      if (method === 'HEAD') return receipt(1, 200);
      if (method === 'GET' && params.get('limit') === '10') {
        listReads++;
        expect(params.get('or')).toContain('claim_started_at.lt.');
        expect(params.get('or')).toContain('updated_at.lt.');
        return Response.json(options.empty || listReads > 1 ? [] : [
          { id: 'contested', [attempt]: 1 }, { id: 'episode', [attempt]: 1 },
        ]);
      }
      if (method === 'PATCH') {
        expectExactMutation(request);
        if (segmentsOnly) expect(params.get('status')).toBe('eq.completed');
        if (body[state] === 'failed') {
          expect(params.get(attempt)).toBe('eq.2');
          return receipt(1);
        }
        expect(params.get(attempt)).toBe('eq.1');
        expect(body[state]).toBe('in_progress');
        expect(body[attempt]).toBe(2);
        return receipt(params.get('id') === 'eq.contested' ? 0 : 1);
      }
      expect(method).toBe('GET');
      expect(params.get('limit')).toBe('1');
      expect(params.get('id')).toBe('eq.episode');
      expect(params.get(attempt)).toBe('eq.2');
      expect(params.get('claim_started_at')).toMatch(/^eq\./);
      return Response.json([{
        id: 'episode', [attempt]: 2, episode_title: 'Synthetic episode',
        duration_seconds: 60, audio_url: 'https://example.test/audio', audio_bytes: 10,
      }]);
    },
    fetch: async (_input, init) => {
      if (init?.method === 'HEAD') return new Response(null);
      providerCalls++;
      return Response.json({ text: 'Hi.', segments: [{ start: options.badTimestamp ? '0' : 0, end: 0.25, text: 'Hi.' }] });
    },
    calls: () => ({ listReads, providerCalls }),
  } satisfies { rest: RestResponder; fetch: typeof fetch; calls: () => object };
  return fixture;
}

describe('podcast backfill worker', () => {
  it.each([false, true])('stops on the first PPC01 even with more jobs queued (segments-only %s)', async (segmentsOnly) => {
    const fixture = workerFixture(segmentsOnly, { lost: true });
    const result = await run(worker, segmentsOnly ? ['--segments-only'] : [], fixture.rest, fixture.fetch);
    expect(result.exitCode).toBe(1);
    expect(result.logs).toContain('Claims lost: 1');
    expect(fixture.calls()).toEqual({ listReads: 1, providerCalls: 1 });
  });

  it('ends a stalled paid request and marks the claim failed before a sibling can recover it', async () => {
    const fixture = workerFixture(true);
    const minute = 60_000;
    const started = Date.parse('2024-02-01T10:00:00.000Z');
    let now = started;
    let budget = 0;
    const controller = new AbortController();
    const clock = {
      now: () => now,
      timeout: (ms: number) => {
        if (ms > 20 * minute) {
          budget = ms;
          return controller.signal;
        }
        return AbortSignal.timeout(ms);
      },
    };
    let providerCalls = 0;
    let failedAt: number | undefined;
    const result = await run(worker, ['--segments-only'], (request) => {
      if (request.body.segment_status === 'failed') failedAt = now;
      return fixture.rest(request);
    }, async (_url, init) => {
      if (init?.method === 'HEAD') return new Response(null);
      providerCalls++;
      now = started + 24 * minute;
      const sibling = await run(worker, ['--segments-only', '--dry-run'], (request) => {
        const cutoff = new Date(now - 30 * minute).toISOString();
        expect(request.url.searchParams.get('or')).toContain(`claim_started_at.lt.${cutoff}`);
        expect(Date.parse(cutoff)).toBeLessThan(started);
        return receipt(0, 200);
      }, forbidFetch, clock);
      expect(sibling.logs).toContain('0 jobs would be processed');
      expect(budget).toBe(25 * minute);
      now = started + budget;
      controller.abort();
      init?.signal?.throwIfAborted();
      throw new Error('The paid request must be cancelled by the job deadline');
    }, clock);
    expect(providerCalls).toBe(1);
    expect(failedAt).toBe(started + 25 * minute);
    expect(result.exitCode).toBe(0);
    expect(result.logs).toContain('Job processing deadline reached before claim expiry');
    expect(result.logs).toMatch(/Failed:\s+1/);
  });

  it('accepts a short timed transcript in a canary, and fails a missing job or wrong count', async () => {
    const args = ['--segments-only', '--canary'];
    const success = workerFixture(true);
    const completed = await run(worker, args, success.rest, success.fetch);
    expect(completed.exitCode).toBe(0);
    expect(completed.logs).toMatch(/Completed:\s+1/);
    expect(completed.logs).toMatch(/Claims lost:\s+0/);
    expect(success.calls()).toEqual({ listReads: 1, providerCalls: 1 });

    for (const options of [{ empty: true }, { wrongCount: true }, { lost: true }]) {
      const fixture = workerFixture(true, options);
      const result = await run(worker, args, fixture.rest, fixture.fetch);
      expect(result.exitCode).toBe(1);
      expect(result.logs).not.toMatch(/Completed:\s+1/);
    }
  });

  it('uses a read-only count in dry-run mode and surfaces a database failure', async () => {
    const fixture = workerFixture(true);
    const dry = await run(worker, ['--segments-only', '--dry-run'], fixture.rest);
    expect(dry.logs).toContain('1 jobs would be processed');
    expect(dry.requests.map(request => request.method)).toEqual(['HEAD']);
    const failure = await run(worker, [], () => dbError('synthetic read failure'));
    expect(failure.exitCode).toBe(1);
    expect(failure.logs).toContain('job candidates: synthetic read failure');
  });

  it('fails the canary before saving a malformed timestamp', async () => {
    const fixture = workerFixture(true, { badTimestamp: true });
    const result = await run(worker, ['--segments-only', '--canary'], fixture.rest, fixture.fetch);
    expect(result.exitCode).toBe(1);
    expect(result.logs).toContain('invalid timestamps');
    expect(result.logs).toMatch(/Failed:\s+1/);
    expect(result.requests.some(request => request.url.pathname.includes('/rpc/'))).toBe(false);
  });
});

const date = 'Mon, 19 May 2025 12:00:00 GMT';
const episode = (name: string, tagged = false) => [
  '<item><title>' + name + '</title><link>https://example.test/' + name + '</link>',
  '<enclosure url="https://example.test/audio" length="50"/><itunes:duration>60</itunes:duration>',
  '<pubDate>' + date + '</pubDate>', tagged ? '<podcast:transcript url="https://example.test/srt"/>' : '', '</item>',
].join('');
const feed = ['<rss><channel>', episode('new', true), episode('pending'), episode('completed'),
  episode('active'), episode('new', true), '</channel></rss>'].join('');

function runQueue(dry: boolean, options: { lostUpdate?: boolean; errorMethod?: string } = {}) {
  const statuses: Record<string, string> = { pending: 'pending', completed: 'completed', active: 'in_progress' };
  return run(queue, ['--min-seconds=0', '--include-tagged', ...(dry ? ['--dry-run'] : [])], request => {
    const { url, method } = request;
    if (method === options.errorMethod) return dbError('synthetic queue failure');
    if (method === 'GET') {
      expect(url.searchParams.get('limit')).toBe('1');
      const key = url.searchParams.get('source_path')?.split('/').at(-1) ?? '';
      return Response.json(statuses[key] ? [{ id: key, status: statuses[key], episode_published_at: null }] : []);
    }
    expectExactMutation(request);
    const count = options.lostUpdate && url.searchParams.get('id') === 'eq.pending' ? 0 : 1;
    return receipt(count, method === 'POST' ? 201 : 204);
  }, async () => new Response(feed));
}

describe('podcast backfill queue', () => {
  it('uses the same dry and live decisions and never mutates during dry-run', async () => {
    const dry = await runQueue(true);
    const live = await runQueue(false);
    for (const [label, count] of [['new pending jobs', 1], ['metadata refreshes', 1], ['publication-date-only updates', 2]]) {
      expect(dry.logs).toContain('Projected ' + label + ': ' + count);
      expect(live.logs).toContain(label + ': ' + count);
    }
    expect(dry.exitCode).toBe(0);
    expect(live.exitCode).toBe(0);
    expect(dry.requests.every(request => request.method === 'GET')).toBe(true);
    expect(live.requests.filter(request => request.method === 'POST')).toHaveLength(1);
    expect(live.requests.filter(request => request.method === 'PATCH' &&
      ['eq.completed', 'eq.active'].includes(request.url.searchParams.get('id') ?? ''))
      .map(request => Object.keys(request.body))).toEqual([['episode_published_at'], ['episode_published_at']]);
  });

  it('excludes a concurrently changed job and fails exits for database errors', async () => {
    const raced = await runQueue(false, { lostUpdate: true });
    expect(raced.logs).toContain('metadata refreshes: 0');
    expect(raced.logs).toContain('Skipped after a concurrent row change: 1');
    for (const errorMethod of ['GET', 'POST', 'PATCH']) {
      const errored = await runQueue(false, { errorMethod });
      expect(errored.exitCode).toBe(1);
      expect(errored.logs).toContain('synthetic queue failure');
      expect(errored.logs).not.toContain('metadata refreshes:');
    }
  });
});
