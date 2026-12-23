/** A step that ran out of its time box. */
export class TimeoutError extends Error {
  override name = 'TimeoutError';
}

/**
 * Run one upstream step (request AND body read) within `ms`. On timeout the request is aborted and the promise rejects
 * with TimeoutError, even when the fetcher ignores the abort signal, so a caller's catch turns it into "unavailable".
 */
export async function withTimeout<T>(ms: number, run: (signal: AbortSignal) => Promise<T>): Promise<T> {
  // No time left (0, negative or NaN): never start the step. NaN would otherwise become an immediate timer that races
  // a request already sent.
  if (!(ms > 0)) throw new TimeoutError(`no time left (${ms}ms)`);
  const ctl = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  let didTimeOut = false;
  const timedOut = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      didTimeOut = true;
      // Reject BEFORE aborting: a fetch that rejects synchronously with AbortError on abort must not win the race.
      reject(new TimeoutError(`timed out after ${ms}ms`));
      ctl.abort();
    }, ms);
  });
  try {
    return await Promise.race([run(ctl.signal), timedOut]);
  } catch (err) {
    if (didTimeOut && !(err instanceof TimeoutError)) throw new TimeoutError(`timed out after ${ms}ms`);
    throw err;
  } finally {
    clearTimeout(timer);
  }
}

/** A second attempt needs at least this much of the budget left to be worth starting. */
export const MIN_RETRY_MS = 500;

/**
 * One step, HEDGED: start a second attempt after `hedgeAfterMs` WITHOUT abandoning the first, and take the first good
 * answer before `deadline`. USAspending is often slow rather than hung (measured 2026-12-23: the contract search took
 * a median of 11 s, 7 of 10 over 3 s), so cutting an attempt at 3 s and starting again threw away answers that were on
 * their way. Two requests at most, the same as a retry.
 *
 * `accept` marks a good answer. A refused one (HTTP 403 in 0.1 s) never beats an attempt still in flight; it is
 * returned only when nothing better arrives. Before the hedge starts, an answer or error is final, as in withTimeout.
 */
export async function withHedge<T>(
  opts: { hedgeAfterMs: number; deadline: number; accept: (v: T) => boolean },
  run: (signal: AbortSignal) => Promise<T>,
): Promise<T> {
  return withTimeout(opts.deadline - Date.now(), (outer) => new Promise<T>((resolve, reject) => {
    const ctls: AbortController[] = [];
    let pending = 0;
    let done = false;
    let refused: { v: T } | null = null;
    let failed: unknown = null;
    const finish = (settle: () => void) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      settle();
      ctls.forEach((c) => c.abort());
    };
    const settleIfIdle = () => {
      if (pending > 0) return;
      if (refused) { const { v } = refused; finish(() => resolve(v)); } else finish(() => reject(failed));
    };
    const start = () => {
      if (done) return;
      const ctl = new AbortController();
      ctls.push(ctl);
      pending++;
      run(ctl.signal).then(
        (v) => { pending--; if (opts.accept(v)) finish(() => resolve(v)); else { refused = { v }; settleIfIdle(); } },
        (err) => { pending--; failed = err; settleIfIdle(); },
      );
    };
    // A second attempt needs at least MIN_RETRY_MS of the budget to be worth sending.
    const timer = opts.deadline - Date.now() - opts.hedgeAfterMs >= MIN_RETRY_MS ? setTimeout(start, opts.hedgeAfterMs) : undefined;
    outer.addEventListener('abort', () => { done = true; clearTimeout(timer); ctls.forEach((c) => c.abort()); }, { once: true });
    start();
  }));
}
