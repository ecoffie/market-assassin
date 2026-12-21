/**
 * Run one upstream step (request AND body read) within `ms`. On timeout the request is aborted and the promise rejects,
 * even when the fetcher ignores the abort signal, so a caller's catch turns it into "unavailable".
 */
export async function withTimeout<T>(ms: number, run: (signal: AbortSignal) => Promise<T>): Promise<T> {
  const ctl = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timedOut = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      ctl.abort();
      reject(new Error(`timed out after ${ms}ms`));
    }, Math.max(0, ms));
  });
  try {
    return await Promise.race([run(ctl.signal), timedOut]);
  } finally {
    clearTimeout(timer);
  }
}
