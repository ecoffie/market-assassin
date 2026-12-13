import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import {
  describeGcpCredentialError,
  GcpCredentialError,
  isGcpCredentialError,
  preflightBigQueryCredentials,
} from './credential-error';
import { classifyFreshness, AWARDS_INGEST_RUN_STALE_DAYS } from '@/lib/awards-ingest/clocks';

// The shapes a dead key actually produces (google-auth-library / BigQuery / gcloud-backed bq CLI).
const ROTATED = new Error('invalid_grant: Invalid JWT Signature.');
const DELETED_ACCOUNT = new Error('invalid_grant: account not found');
const UNAUTH = Object.assign(new Error('Request had invalid authentication credentials.'), { code: 401 });
const CLI_REAUTH = new Error('Command failed: bq query --dry_run\nReauthentication required. Please run `gcloud auth login`.');
const BAD_JSON = new SyntaxError('Unexpected token \'o\', "not-a-key" is not valid JSON');

describe('describeGcpCredentialError (1c: a rotated key must fail loudly)', () => {
  it('names GCP_SA_JSON, the likely cause and the fix for a rotated or revoked key', () => {
    for (const err of [ROTATED, DELETED_ACCOUNT, UNAUTH]) {
      const m = describeGcpCredentialError(err);
      expect(m).toMatch(/BIGQUERY LOGIN FAILED/);
      expect(m).toMatch(/GCP_SA_JSON/);
      expect(m).toMatch(/rotated or revoked/);
      expect(m).toMatch(/Nothing was read or written/);
    }
  });

  it('reads the cause chain (the ingest wraps errors with { cause })', () => {
    const wrapped = new Error('failed_pipeline: MERGE refused', { cause: ROTATED });
    expect(isGcpCredentialError(wrapped)).toBe(true);
  });

  it('says how to fix the bq CLI login separately from the service-account key', () => {
    const m = describeGcpCredentialError(CLI_REAUTH, 'bq_cli');
    expect(m).toMatch(/bq CLI/);
    expect(m).toMatch(/gcloud auth login/);
    expect(m).not.toMatch(/GCP_SA_JSON/);
  });

  it('calls an unparseable GCP_SA_JSON what it is', () => {
    expect(describeGcpCredentialError(BAD_JSON)).toMatch(/not valid service-account JSON/);
  });

  it('never relabels a query, quota or network error as a login failure', () => {
    for (const err of [
      new Error('Syntax error: Unexpected keyword FROM at [1:8]'),
      Object.assign(new Error('Quota exceeded: Your project exceeded quota for free query bytes scanned'), { code: 403 }),
      new Error('Query exceeded limit for bytes billed: 10000000000.'),
      Object.assign(new Error('read ECONNRESET'), { code: 'ECONNRESET' }),
      Object.assign(new Error('Not found: Table market-assasin:usaspending.awards_x'), { code: 404 }),
    ]) {
      expect(describeGcpCredentialError(err)).toBeNull();
    }
  });
});

describe('preflightBigQueryCredentials', () => {
  it('throws GcpCredentialError on a rejected key and does not touch the CLI', async () => {
    const probeCli = vi.fn();
    const p = preflightBigQueryCredentials({ probeSdk: () => Promise.reject(ROTATED), probeCli });
    await expect(p).rejects.toBeInstanceOf(GcpCredentialError);
    await expect(preflightBigQueryCredentials({ probeSdk: () => Promise.reject(ROTATED) }))
      .rejects.toThrow(/GCP_SA_JSON .* was rejected/);
    expect(probeCli).not.toHaveBeenCalled();
  });

  it('reports a dead bq CLI login as the CLI, after the SDK passes', async () => {
    const err = await preflightBigQueryCredentials({
      probeSdk: async () => [{ ok: 1 }],
      probeCli: () => { throw CLI_REAUTH; },
    }).catch((e) => e);
    expect(err).toBeInstanceOf(GcpCredentialError);
    expect((err as GcpCredentialError).source).toBe('bq_cli');
  });

  it('rethrows a non-credential failure unchanged', async () => {
    const quota = Object.assign(new Error('Quota exceeded'), { code: 403 });
    await expect(preflightBigQueryCredentials({ probeSdk: () => Promise.reject(quota) })).rejects.toBe(quota);
  });

  it('resolves when both logins work', async () => {
    await expect(preflightBigQueryCredentials({ probeSdk: async () => [], probeCli: () => {} })).resolves.toBeUndefined();
  });
});

describe('a missed weekly run shows within 8 days (1c)', () => {
  const now = '2026-12-15T12:00:00.000Z';
  beforeAll(() => { vi.useFakeTimers({ toFake: ['Date'] }); vi.setSystemTime(new Date(now)); });
  afterAll(() => { vi.useRealTimers(); });
  const ranOn = (day: string) => ({
    sourceActionMax: '2026-12-05',
    acquiredAt: `${day}T12:00:00.000Z`,
    mergedAt: `${day}T12:30:00.000Z`,
    recipientsRebuiltAt: `${day}T13:00:00.000Z`,
  });

  it('is ingest_broken once the last successful run is 8 days old', () => {
    expect(AWARDS_INGEST_RUN_STALE_DAYS).toBe(8);
    expect(classifyFreshness({ clocks: ranOn('2026-12-07'), now }).status).toBe('ingest_broken');
  });

  it('stays healthy on a normal 7-day cadence', () => {
    expect(classifyFreshness({ clocks: ranOn('2026-12-08'), now }).status).toBe('healthy');
  });
});

describe('wiring: the ingest and the freshness oracle fail loudly on a dead key', () => {
  const ingest = readFileSync(resolve(process.cwd(), 'scripts/ingest-usaspending-awards.ts'), 'utf8');
  const oracle = readFileSync(resolve(process.cwd(), 'scripts/verify-oracles.mjs'), 'utf8');

  it('the ingest proves both logins before reading the watermark, and exits 2 on a dead one', () => {
    const main = ingest.slice(ingest.indexOf('async function main()'));
    expect(main.indexOf('preflightBigQueryCredentials(')).toBeGreaterThan(-1);
    expect(main.indexOf('preflightBigQueryCredentials(')).toBeLessThan(main.indexOf('await currentWatermarks()'));
    expect(ingest).toMatch(/probeCli: APPLY/);
    expect(ingest).toMatch(/describeGcpCredentialError\(e\)[\s\S]{0,200}process\.exit\(2\)/);
  });

  it('the freshness oracle records a FAIL (pass=false) for a rejected key on either probe', () => {
    const block = oracle.slice(oracle.indexOf("if (want('freshness'))"), oracle.indexOf('// ── 9.'));
    expect(block).toMatch(/record\('freshness: BigQuery credentials rejected', false/);
    expect((block.match(/describeGcpCredentialError\(e\)/g) ?? []).length).toBe(2);
  });
});
