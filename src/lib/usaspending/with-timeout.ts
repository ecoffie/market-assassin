/** A step that ran out of its time box. Only this error is retried: an HTTP answer, even an error, is an answer. */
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

/** A retry needs at least this much of the budget left to be worth starting. */
export const MIN_RETRY_MS = 500;

/**
 * withTimeout, retried ONCE when the attempt times out and the shared deadline still leaves MIN_RETRY_MS. USAspending
 * answers either fast or not for ~20s (measured 2026-12-21: the same search took 0.2s and 22.9s), so a fresh attempt
 * usually lands. Each attempt is capped at `attemptMs` and at the time left; the deadline itself is never extended.
 */
export async function withTimeoutRetry<T>(
  opts: { attemptMs: number; deadline: number },
  run: (signal: AbortSignal) => Promise<T>,
): Promise<T> {
  for (let attempt = 1; ; attempt++) {
    const left = opts.deadline - Date.now();
    if (left <= 0) throw new TimeoutError('time budget spent');
    try {
      return await withTimeout(Math.min(opts.attemptMs, left), run);
    } catch (err) {
      if (!(err instanceof TimeoutError) || attempt >= 2 || opts.deadline - Date.now() < MIN_RETRY_MS) throw err;
    }
  }
}
