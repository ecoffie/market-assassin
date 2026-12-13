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
  /reauthentication (is )?(required|needed)|gcloud auth (application-default )?login/i,
  /no (currently )?active account|active account selected/i,
  /service account (key )?(has been )?(disabled|deleted)/i,
];

/**
 * Thrown by `parseSaJson` when GCP_SA_JSON is not parseable JSON / base64 JSON. It is a dedicated class
 * so a generic SyntaxError (an HTML or truncated upstream response) is never mistaken for it. The
 * message is fixed text and the V8 parse error is deliberately NOT attached as a cause: V8 quotes a
 * snippet of the input, and the input is the secret. The ingest's run logs are uploaded from a public
 * repo (.github/workflows/bq-awards-ingest.yml).
 */
export class GcpSaJsonParseError extends Error {
  constructor() {
    super('GCP_SA_JSON is not valid service-account JSON (raw or base64 JSON)');
    this.name = 'GcpSaJsonParseError';
  }
}

const MAX_CAUSE_DEPTH = 5;

function streamText(value: unknown): string {
  if (typeof value === 'string') return value;
  if (value instanceof Uint8Array) return Buffer.from(value).toString('utf8');
  return '';
}

/**
 * Everything an error can carry about a login failure: its message, the cause chain, and the
 * `stdout` / `stderr` that Node's execFileSync / spawnSync attach (the `bq` CLI prints its auth
 * errors to STDOUT, which `err.message` never contains).
 */
function messageOf(err: unknown, depth = 0): string {
  if (err instanceof Error) {
    // A GcpCredentialError's own message is the finished operator text (with its "nothing was
    // written" claim); only what it wraps is evidence.
    const parts = err instanceof GcpCredentialError ? [] : [err.message];
    const { stdout, stderr } = err as { stdout?: unknown; stderr?: unknown };
    parts.push(streamText(stdout), streamText(stderr));
    const cause = (err as { cause?: unknown }).cause;
    if (cause && depth < MAX_CAUSE_DEPTH) parts.push(messageOf(cause, depth + 1));
    return parts.filter(Boolean).join(' ');
  }
  return String(err ?? '');
}

function chainHas(err: unknown, test: (e: unknown) => boolean, depth = 0): boolean {
  if (test(err)) return true;
  const cause = (err as { cause?: unknown } | null | undefined)?.cause;
  return Boolean(cause) && depth < MAX_CAUSE_DEPTH && chainHas(cause, test, depth + 1);
}

/** True when `err` is a rejected or unusable Google credential (not a query, quota or network error). */
export function isGcpCredentialError(err: unknown): boolean {
  if (chainHas(err, (e) => e instanceof GcpSaJsonParseError)) return true;
  if (chainHas(err, (e) => Number((e as { code?: unknown } | null | undefined)?.code) === 401)) return true;
  return CREDENTIAL_PATTERNS.some((re) => re.test(messageOf(err)));
}

/** The line that matched a credential pattern, so a long wrapper message cannot push it out of the excerpt. */
function credentialExcerpt(err: unknown): string {
  const text = messageOf(err);
  const line = text.split(/\r?\n/).find((l) => CREDENTIAL_PATTERNS.some((re) => re.test(l)));
  return (line ?? text).replace(/\s+/g, ' ').trim().slice(0, 160);
}

/**
 * Where the failure happened, which decides what we may claim about writes:
 *  - preflight: before anything was read or written;
 *  - mid_run: after the preflight, so earlier steps may already have written;
 *  - read_only: a read-only caller (the freshness oracle), where "written" does not apply.
 */
export type GcpCredentialPhase = 'preflight' | 'mid_run' | 'read_only';

const PHASE_SUFFIX: Record<GcpCredentialPhase, string> = {
  preflight: ' Nothing was read or written.',
  mid_run: ' The run stopped partway: writes may already have occurred. Check the run log and the awards tables before relying on this run, then re-run.',
  read_only: '',
};

/**
 * The one message an operator sees for a dead credential, or null when `err` is not one.
 * Names the credential, the likely cause and the fix. Only a `preflight` failure says nothing was
 * read or written.
 */
export function describeGcpCredentialError(
  err: unknown,
  source: GcpCredentialSource = 'sdk',
  phase: GcpCredentialPhase = 'preflight',
): string | null {
  if (!isGcpCredentialError(err)) return null;
  const suffix = PHASE_SUFFIX[phase];
  if (chainHas(err, (e) => e instanceof GcpSaJsonParseError)) {
    return 'BIGQUERY LOGIN FAILED: GCP_SA_JSON in .env.local is not valid service-account JSON (raw or base64). '
      + `Replace it with the current key, then re-run.${suffix}`;
  }
  const raw = credentialExcerpt(err);
  if (source === 'bq_cli') {
    return 'BIGQUERY LOGIN FAILED (bq CLI): the gcloud login used by `bq` was rejected '
      + `(${raw}). Run \`gcloud auth login\` on this machine, then re-run.${suffix}`;
  }
  if (phase === 'mid_run') {
    return `BIGQUERY LOGIN FAILED partway through the run (${raw}). The service-account key in GCP_SA_JSON `
      + `or the gcloud login used by \`bq\` was rejected or expired.${suffix}`;
  }
  return 'BIGQUERY LOGIN FAILED: the service-account key in GCP_SA_JSON (.env.local) was rejected '
    + `(${raw}). The key was most likely rotated or revoked. Put the current key in .env.local, `
    + `then re-run.${suffix}`;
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

/**
 * What the ingest's top-level catch prints and which exit code it uses. Only a credential failure
 * gets exit 2 (a USASpending SyntaxError, a quota or a network error stay exit 1), and only a
 * failure the PREFLIGHT raised may say nothing was read or written.
 */
export function classifyIngestFailure(
  err: unknown,
  preflightPassed: boolean,
): { exitCode: 1 | 2; message: string } {
  if (!preflightPassed && err instanceof GcpCredentialError) return { exitCode: 2, message: err.message };
  const login = describeGcpCredentialError(err, 'sdk', preflightPassed ? 'mid_run' : 'preflight');
  if (login) return { exitCode: 2, message: login };
  const detail = err instanceof Error ? err.message : String(err);
  return { exitCode: 1, message: detail };
}
