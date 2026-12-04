/**
 * One retry before a health check pages (ops alert audit 2026-11-29, finding 4 #6). health-check ran each test once,
 * so a single transient 5xx from an upstream API paged. A check that fails, then passes on the retry, is reported as
 * passed with the first failure kept in its message. Checks that SEND something (signup / lead capture email a real
 * mailbox) must not be retried — the caller passes retry=false for those.
 */
export interface CheckOutcome { passed: boolean; message: string; details?: string; unknown?: boolean }

export async function runWithOneRetry(
  fn: () => Promise<CheckOutcome>,
  opts: { retry: boolean; delayMs?: number; sleep?: (ms: number) => Promise<void> },
): Promise<CheckOutcome & { retried: boolean }> {
  const attempt = async (): Promise<CheckOutcome> => {
    try { return await fn(); } catch (e) { return { passed: false, message: `Error: ${e instanceof Error ? e.message : 'Unknown error'}` }; }
  };
  const first = await attempt();
  if (first.passed || !opts.retry) return { ...first, retried: false };
  await (opts.sleep ?? ((ms) => new Promise((r) => setTimeout(r, ms))))(opts.delayMs ?? 1500);
  const second = await attempt();
  if (second.passed) return { ...second, message: `${second.message} (passed on retry; first attempt: ${first.message})`, retried: true };
  return { ...second, message: `${second.message} (failed twice; first attempt: ${first.message})`, retried: true };
}
