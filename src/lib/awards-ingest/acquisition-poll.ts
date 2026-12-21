/**
 * USASpending bulk-download acquisition polling — bounded, fail-closed.
 *
 * Run 33277315965: export finished in ~51 min but the hard-coded ~20 min poll
 * cap aborted while status was still `running`. Production workflow sets
 * BQ_AWARDS_ACQUISITION_POLL_MINUTES from the measured budget (90 min as of
 * 2026-08-29); local runs keep the explicit 20 min default when unset.
 */
import {
  BQ_AWARDS_MIN_POST_ACQUISITION_BUFFER_MINUTES,
} from './workflow-control';

export const ACQUISITION_POLL_INTERVAL_MS = 5_000;

/** Local default when BQ_AWARDS_ACQUISITION_POLL_MINUTES is unset (~20 min at 5s interval). */
export const DEFAULT_LOCAL_ACQUISITION_POLL_MINUTES = 20;

/** Minimum when the env var is explicitly set (workflow production budget). */
export const MIN_CONFIGURED_ACQUISITION_POLL_MINUTES = 60;

export const MAX_ACQUISITION_POLL_MINUTES = 120;

export const BQ_AWARDS_ACQUISITION_POLL_MINUTES_ENV = 'BQ_AWARDS_ACQUISITION_POLL_MINUTES' as const;

export interface BulkDownloadPollStatus {
  status: string;
  total_rows?: number;
  file_url?: string;
  message?: string;
}

/** Measured from run 33277315965 job seconds_elapsed (~51.25 min). */
export function computeProductionPollBudgetMinutes(measuredCompletionMinutes: number): number {
  const raw = Math.max(
    MIN_CONFIGURED_ACQUISITION_POLL_MINUTES,
    measuredCompletionMinutes * 1.5,
  );
  return Math.ceil(raw / 15) * 15;
}

export function parseAcquisitionPollMinutes(raw: string | undefined): number {
  if (raw === undefined || raw.trim() === '') {
    return DEFAULT_LOCAL_ACQUISITION_POLL_MINUTES;
  }
  const trimmed = raw.trim();
  if (!/^\d+$/.test(trimmed)) {
    throw new Error('invalid acquisition poll minutes — must be a positive integer');
  }
  const value = Number(trimmed);
  if (
    !Number.isSafeInteger(value)
    || value < MIN_CONFIGURED_ACQUISITION_POLL_MINUTES
    || value > MAX_ACQUISITION_POLL_MINUTES
  ) {
    throw new Error(
      `invalid acquisition poll minutes — must be between ${MIN_CONFIGURED_ACQUISITION_POLL_MINUTES} and ${MAX_ACQUISITION_POLL_MINUTES}`,
    );
  }
  return value;
}

export function maxPollIterations(
  pollMinutes: number,
  intervalMs = ACQUISITION_POLL_INTERVAL_MS,
): number {
  return Math.floor((pollMinutes * 60_000) / intervalMs);
}

export function acquisitionPollTimeoutMessage(pollMinutes: number): string {
  return `download did not finish within ~${pollMinutes} min — aborting`;
}

export function assertWorkflowTimeoutCoversAcquisition(
  jobTimeoutMinutes: number,
  pollMinutes: number,
  postBufferMinutes = BQ_AWARDS_MIN_POST_ACQUISITION_BUFFER_MINUTES,
): void {
  if (jobTimeoutMinutes < pollMinutes + postBufferMinutes) {
    throw new Error(
      `workflow timeout ${jobTimeoutMinutes}m must leave at least ${postBufferMinutes}m after ${pollMinutes}m acquisition poll`,
    );
  }
}

/**
 * Transient network failure tolerance (run 50660891377, 2026-12-20): ONE status poll hit `fetch failed` about 30 s
 * into the job and the whole weekly ingest ended before USAspending had even built the file. A dropped connection,
 * a timeout, HTTP 429 or a 5xx is retried; a 4xx (the job or file is gone) still fails at once.
 */
export const MAX_CONSECUTIVE_STATUS_FAILURES = 6;
export const DOWNLOAD_ATTEMPTS = 4;
const TRANSIENT_CODES = /^(ECONNRESET|ECONNREFUSED|ETIMEDOUT|EPIPE|EAI_AGAIN|ENOTFOUND|EHOSTUNREACH|ENETUNREACH|UND_ERR_[A-Z_]+)$/;

/** Thrown for an HTTP status worth retrying (429 / 5xx). */
export class TransientHttpError extends Error {
  constructor(readonly status: number, what: string) {
    super(`${what} HTTP ${status}`);
    this.name = 'TransientHttpError';
  }
}

/** A dropped connection, timeout, DNS blip, 429 or 5xx: worth another try. */
export function isTransientFetchError(err: unknown): boolean {
  if (err instanceof TransientHttpError) return true;
  const e = err as { name?: string; message?: string; code?: string; cause?: { code?: string; name?: string } } | null;
  if (!e) return false;
  if (e.name === 'AbortError' || e.name === 'TimeoutError') return true;
  const code = e.code ?? e.cause?.code ?? '';
  if (TRANSIENT_CODES.test(code)) return true;
  return e.name === 'TypeError' && /fetch failed|terminated|socket/i.test(e.message ?? '');
}

/** `fetch failed` alone hides the reason: add the cause's code and message (the silent-failure follow-up). */
export function describeFetchError(err: unknown): string {
  const e = err as { message?: string; cause?: { code?: string; message?: string } } | null;
  const base = e?.message ?? String(err);
  const c = e?.cause;
  return c ? `${base} (cause: ${[c.code, c.message].filter(Boolean).join(' ')})` : base;
}

const backoffMs = (n: number) => Math.min(60_000, 5_000 * 2 ** (n - 1)); // 5 s, 10 s, 20 s, 40 s, 60 s, 60 s

/**
 * GET a finished download with retries on transient failures. Returns the body bytes. A 4xx fails at once.
 */
export async function downloadWithRetry(url: string, opts: {
  fetchImpl?: typeof fetch;
  attempts?: number;
  sleep?: (ms: number) => Promise<void>;
  log?: (message: string) => void;
} = {}): Promise<Buffer> {
  const fetchImpl = opts.fetchImpl ?? fetch;
  const attempts = opts.attempts ?? DOWNLOAD_ATTEMPTS;
  const sleep = opts.sleep ?? ((ms: number) => new Promise((r) => setTimeout(r, ms)));
  for (let attempt = 1; ; attempt++) {
    try {
      const res = await fetchImpl(url);
      if (res.status === 429 || res.status >= 500) throw new TransientHttpError(res.status, 'download');
      if (!res.ok) throw new Error(`download HTTP ${res.status}`);
      return Buffer.from(await res.arrayBuffer());
    } catch (err) {
      if (!isTransientFetchError(err) || attempt >= attempts) {
        throw new Error(`download failed after ${attempt} attempt(s): ${describeFetchError(err)}`, { cause: err });
      }
      opts.log?.(`  download attempt ${attempt} failed (${describeFetchError(err)}); retrying`);
      await sleep(backoffMs(attempt));
    }
  }
}

export async function pollBulkDownloadUntilReady(options: {
  statusUrl: string;
  initialFileUrl: string;
  maxIterations: number;
  pollIntervalMs?: number;
  pollMinutesForTimeoutMessage: number;
  fetchStatus: (statusUrl: string) => Promise<BulkDownloadPollStatus>;
  sleep?: (ms: number) => Promise<void>;
  log?: (message: string) => void;
}): Promise<{ fileUrl: string; totalRows: number }> {
  const sleep = options.sleep ?? ((ms: number) => new Promise((r) => setTimeout(r, ms)));
  const pollIntervalMs = options.pollIntervalMs ?? ACQUISITION_POLL_INTERVAL_MS;
  const initialFileUrl = options.initialFileUrl;

  let consecutiveFailures = 0;
  // The acquisition budget is TIME, not a poll count (Codex on #3543): a retry can sleep up to 60 s, so counting it as
  // one 5 s poll let repeated failures run far past the budget into the job's reserved MERGE/verify time. Every sleep
  // is charged against the budget, and no sleep runs past what is left.
  const budgetMs = options.maxIterations * pollIntervalMs;
  let waitedMs = 0;
  const wait = async (ms: number) => {
    const left = budgetMs - waitedMs;
    if (left <= 0) throw new Error(acquisitionPollTimeoutMessage(options.pollMinutesForTimeoutMessage));
    const d = Math.min(ms, left);
    waitedMs += d;
    await sleep(d);
  };
  for (let i = 0; ; i++) {
    let st: BulkDownloadPollStatus;
    try {
      st = await options.fetchStatus(options.statusUrl);
      consecutiveFailures = 0;
    } catch (err) {
      consecutiveFailures++;
      if (!isTransientFetchError(err) || consecutiveFailures >= MAX_CONSECUTIVE_STATUS_FAILURES) {
        throw new Error(`USASpending download status failed (${consecutiveFailures} in a row): ${describeFetchError(err)}`, { cause: err });
      }
      if (i >= options.maxIterations || waitedMs >= budgetMs) throw new Error(acquisitionPollTimeoutMessage(options.pollMinutesForTimeoutMessage));
      options.log?.(`  status poll failed (${describeFetchError(err)}); retry ${consecutiveFailures}/${MAX_CONSECUTIVE_STATUS_FAILURES - 1}`);
      await wait(backoffMs(consecutiveFailures));
      continue;
    }
    if (st.status === 'finished') {
      return {
        fileUrl: st.file_url || initialFileUrl,
        totalRows: st.total_rows ?? 0,
      };
    }
    if (st.status === 'failed') {
      throw new Error(`USASpending download failed: ${st.message || 'unknown'}`);
    }
    if (i >= options.maxIterations || waitedMs >= budgetMs) {
      throw new Error(acquisitionPollTimeoutMessage(options.pollMinutesForTimeoutMessage));
    }
    if (i % 6 === 0) {
      options.log?.(`  …${st.status} (${st.total_rows ?? '?'} rows so far)`);
    }
    await wait(pollIntervalMs);
  }
}
