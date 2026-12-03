/**
 * One retry for a transient 5xx on a single SAM entity-sync page fetch.
 *
 * searchEntities fails over only on 429, 401 and 403, then throws
 * `SAM entity lookup failed (${status})`. A 504 therefore used to end the
 * slice for the day. This wrapper retries that one page once. It does not
 * retry 4xx, and it does not add another key-failover pass. The only caller
 * is the entity slice loop in sync-gov-buyer-data.
 */

export const ENTITY_PAGE_5XX_BACKOFF_MS = 1_500;

const FAILED_STATUS = /SAM entity lookup failed \((\d{3})\)/;

function entitySyncPageStatus(err: unknown): number | null {
  if (typeof err === 'object' && err !== null && 'status' in err) {
    const status = (err as { status: unknown }).status;
    if (typeof status === 'number' && Number.isInteger(status)) return status;
  }
  if (err instanceof Error) {
    const match = FAILED_STATUS.exec(err.message);
    if (match) return Number(match[1]);
  }
  return null;
}

function isTransientEntityPage5xx(err: unknown): boolean {
  const status = entitySyncPageStatus(err);
  return status !== null && status >= 500 && status <= 599;
}

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => {
    setTimeout(resolve, ms);
  });
}

/**
 * Run one page fetch. On a 5xx (500–599), wait about 1–3s and try that same
 * fetch once more. The second failure propagates. Anything else propagates
 * on the first failure.
 */
export async function withEntityPage5xxRetry<T>(
  fetchPage: () => Promise<T>,
  opts?: { sleep?: (ms: number) => Promise<void>; backoffMs?: number },
): Promise<T> {
  try {
    return await fetchPage();
  } catch (err) {
    if (!isTransientEntityPage5xx(err)) throw err;
    const sleep = opts?.sleep ?? delay;
    await sleep(opts?.backoffMs ?? ENTITY_PAGE_5XX_BACKOFF_MS);
    return fetchPage();
  }
}
