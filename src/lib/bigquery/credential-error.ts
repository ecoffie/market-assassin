/**
 * A rotated or revoked Google service-account key must fail LOUDLY, with a message that says what
 * to do (1c, 2026-12-13). The local GCP_SA_JSON on the weekly-ingest Mac was rotated; every run
 * after that died on `invalid_grant` before reading anything, and the freshness oracle printed the
 * same error as a WARN detail while passing. A credential failure is not "data unavailable": it is a
 * broken pipeline, so callers turn it into a hard failure.
 *
 * Pure: no client is created here. `preflightBigQueryCredentials` takes the probes as functions so
 * the ingest can run them against the real SDK / `bq` CLI and the tests can inject the errors.
 */

/** Which login failed: the Node SDK (GCP_SA_JSON in .env.local) or the `bq` CLI (gcloud login). */
export type GcpCredentialSource = 'sdk' | 'bq_cli';

// Measured / documented shapes of a dead or missing credential. google-auth-library surfaces a
// rotated or deleted key as `invalid_grant: Invalid JWT Signature.` and a deleted account as
// `invalid_grant: account not found`; BigQuery answers a bad token with 401 UNAUTHENTICATED; the
// gcloud-backed `bq` CLI asks for `gcloud auth login` / reauthentication.
const CREDENTIAL_PATTERNS: RegExp[] = [
  /invalid_grant/i,
  /invalid_client|unauthorized_client|deleted_client/i,
  /invalid jwt/i,
  /account not found/i,
  /\bUNAUTHENTICATED\b/,
  /invalid authentication credentials/i,
  /could not load the default credentials/i,
  /reauthentication (is )?required|gcloud auth (application-default )?login/i,
  /no (currently )?active account|active account selected/i,
  /service account (key )?(has been )?(disabled|deleted)/i,
];

function messageOf(err: unknown): string {
  if (err instanceof Error) {
    const cause = (err as { cause?: unknown }).cause;
    return cause ? `${err.message} ${messageOf(cause)}` : err.message;
  }
  return String(err ?? '');
}

/** True when `err` is a rejected or unusable Google credential (not a query, quota or network error). */
export function isGcpCredentialError(err: unknown): boolean {
  if (err instanceof SyntaxError) return true; // GCP_SA_JSON is not parseable JSON / base64 JSON
  const code = Number((err as { code?: unknown })?.code);
  if (code === 401) return true;
  const text = messageOf(err);
  return CREDENTIAL_PATTERNS.some((re) => re.test(text));
}

/**
 * The one message an operator sees for a dead credential, or null when `err` is not one.
 * Names the credential, the likely cause and the fix, and says nothing was read or written.
 */
export function describeGcpCredentialError(err: unknown, source: GcpCredentialSource = 'sdk'): string | null {
  if (!isGcpCredentialError(err)) return null;
  const raw = messageOf(err).replace(/\s+/g, ' ').slice(0, 160);
  if (source === 'bq_cli') {
    return 'BIGQUERY LOGIN FAILED (bq CLI): the gcloud login used by `bq` was rejected '
      + `(${raw}). Run \`gcloud auth login\` on this machine, then re-run. Nothing was read or written.`;
  }
  if (err instanceof SyntaxError) {
    return 'BIGQUERY LOGIN FAILED: GCP_SA_JSON in .env.local is not valid service-account JSON (raw or base64) '
      + `(${raw}). Replace it with the current key, then re-run. Nothing was read or written.`;
  }
  return 'BIGQUERY LOGIN FAILED: the service-account key in GCP_SA_JSON (.env.local) was rejected '
    + `(${raw}). The key was most likely rotated or revoked. Put the current key in .env.local, `
    + 'then re-run. Nothing was read or written.';
}

/** Thrown by the preflight; `message` is the operator message above. */
export class GcpCredentialError extends Error {
  readonly source: GcpCredentialSource;
  constructor(message: string, source: GcpCredentialSource, cause: unknown) {
    super(message, { cause });
    this.name = 'GcpCredentialError';
    this.source = source;
  }
}

/**
 * Prove both logins work BEFORE the ingest reads a watermark or asks USASpending for a download.
 * `probeSdk` runs a trivial query through the app client (GCP_SA_JSON); `probeCli`, when given, runs
 * a trivial dry-run through the `bq` CLI (the apply path's loader and MERGE use it). A credential
 * failure throws GcpCredentialError; any other probe failure is rethrown unchanged (it is a real
 * error, not a login problem, and must not be relabelled).
 */
export async function preflightBigQueryCredentials(probes: {
  probeSdk: () => Promise<unknown>;
  probeCli?: () => void | Promise<void>;
}): Promise<void> {
  const run = async (source: GcpCredentialSource, probe: () => unknown) => {
    try {
      await probe();
    } catch (err) {
      const message = describeGcpCredentialError(err, source);
      if (message) throw new GcpCredentialError(message, source, err);
      throw err;
    }
  };
  await run('sdk', probes.probeSdk);
  if (probes.probeCli) await run('bq_cli', probes.probeCli);
}
