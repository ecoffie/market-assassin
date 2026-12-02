/**
 * The entity sync retries a single page's 5xx once. Key failover (429/401/403)
 * stays in searchEntities and is not a second retry here.
 */
import { describe, expect, it, vi } from 'vitest';
import { ENTITY_PAGE_5XX_BACKOFF_MS, withEntityPage5xxRetry } from './entity-page-retry';

function failed(status: number, message = 'Gateway Time-out') {
  return new Error(`SAM entity lookup failed (${status}): ${message}`);
}

describe('one 5xx retry on an entity sync page', () => {
  it('retries a 504 once and returns the page when the retry lands', async () => {
    const sleep = vi.fn(async () => undefined);
    const fetchPage = vi.fn()
      .mockRejectedValueOnce(failed(504))
      .mockResolvedValueOnce({ entities: [{ ueiSAM: 'U1' }] });

    const result = await withEntityPage5xxRetry(fetchPage, { sleep });

    expect(result).toEqual({ entities: [{ ueiSAM: 'U1' }] });
    expect(fetchPage).toHaveBeenCalledTimes(2);
    expect(sleep).toHaveBeenCalledTimes(1);
    expect(sleep.mock.calls[0][0]).toBe(ENTITY_PAGE_5XX_BACKOFF_MS);
    expect(ENTITY_PAGE_5XX_BACKOFF_MS).toBeGreaterThanOrEqual(1_000);
    expect(ENTITY_PAGE_5XX_BACKOFF_MS).toBeLessThanOrEqual(3_000);
  });

  it('retries a thrown status of 502 even when the message has no status text', async () => {
    const sleep = vi.fn(async () => undefined);
    const err = new Error('upstream');
    (err as Error & { status: number }).status = 502;
    const fetchPage = vi.fn()
      .mockRejectedValueOnce(err)
      .mockResolvedValueOnce({ ok: true });

    await expect(withEntityPage5xxRetry(fetchPage, { sleep })).resolves.toEqual({ ok: true });
    expect(fetchPage).toHaveBeenCalledTimes(2);
    expect(sleep).toHaveBeenCalledTimes(1);
  });

  it('a second 5xx propagates and is not fetched a third time', async () => {
    const sleep = vi.fn(async () => undefined);
    const fetchPage = vi.fn()
      .mockRejectedValueOnce(failed(500, 'first'))
      .mockRejectedValueOnce(failed(503, 'still down'));

    await expect(withEntityPage5xxRetry(fetchPage, { sleep })).rejects.toThrow(/503/);
    expect(fetchPage).toHaveBeenCalledTimes(2);
    expect(sleep).toHaveBeenCalledTimes(1);
  });

  it('a 400 is not retried', async () => {
    const sleep = vi.fn(async () => undefined);
    const fetchPage = vi.fn().mockRejectedValue(failed(400, 'size is 12'));

    await expect(withEntityPage5xxRetry(fetchPage, { sleep })).rejects.toThrow(/400/);
    expect(fetchPage).toHaveBeenCalledTimes(1);
    expect(sleep).not.toHaveBeenCalled();
  });

  it('a 401, a 403 and the all-keys 429 throw are not retried', async () => {
    const sleep = vi.fn(async () => undefined);
    for (const err of [
      failed(401, 'API_KEY_INVALID'),
      failed(403, 'forbidden'),
      new Error('SAM entity lookup unavailable: all API keys are rate-limited (429).'),
    ]) {
      const fetchPage = vi.fn().mockRejectedValue(err);
      await expect(withEntityPage5xxRetry(fetchPage, { sleep })).rejects.toBe(err);
      expect(fetchPage).toHaveBeenCalledTimes(1);
    }
    expect(sleep).not.toHaveBeenCalled();
  });

  it('an error with no status is not retried', async () => {
    const sleep = vi.fn(async () => undefined);
    const fetchPage = vi.fn().mockRejectedValue(new Error('socket hang up'));

    await expect(withEntityPage5xxRetry(fetchPage, { sleep })).rejects.toThrow('socket hang up');
    expect(fetchPage).toHaveBeenCalledTimes(1);
    expect(sleep).not.toHaveBeenCalled();
  });
});
