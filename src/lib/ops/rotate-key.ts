/**
 * Key rotation step 3: the semi-automated rotation runner's ORDER and SAFETY rules (scripts/ops/rotate-key.ts drives
 * it; Eric runs it locally with an approval argument).
 *
 * Order, enforced here and tested:
 *   1. mint the new key at the provider (held in memory only);
 *   2. write it to Vercel production as a secret (flag-set --secret: value on stdin, never argv, never echoed);
 *   3. wait until production SERVES a deployment created after that write (nothing here ever redeploys; production
 *      picks the change up on the next release build, and a manual deploy needs Eric's OK under release rule 15);
 *   4. run the live health check for that credential against production; it must pass;
 *   5. only then revoke the old key (an id Eric names explicitly; never guessed).
 * If any step fails, everything stops: the old key is never revoked, and the report says what state things are in.
 *
 * Providers without a mint/revoke API get a printed checklist; the runner then verifies the result (steps 3–4).
 * A key value never appears in a returned object, an error message or a log line (redact() is applied to every error).
 */

export type Mode = 'api' | 'checklist';

export interface Provider {
  credential: string;
  envVar: string;
  mode: Mode;
  /** Plain-English steps for checklist mode (and the human parts of api mode). */
  checklist: string[];
}

export interface Steps {
  /** Mint a key at the provider. Returns the secret value and the provider's id for it. */
  mint(): Promise<{ value: string; id: string }>;
  /** Write the value to Vercel production as a secret. Must not echo it. */
  writeSecret(envVar: string, value: string): Promise<void>;
  /** Resolve once production serves a deployment created at or after `since` (ISO). Rejects on timeout. */
  waitForDeploy(since: string): Promise<{ dpl: string }>;
  /** Live health for this credential in production: 'pass' | 'fail' | 'unknown'. */
  health(credential: string): Promise<'pass' | 'fail' | 'unknown'>;
  /** Revoke the OLD key by its provider id. */
  revoke(id: string): Promise<void>;
  now(): string;
}

export type StepName = 'mint' | 'write' | 'deploy' | 'health' | 'revoke';
export interface RotationReport {
  credential: string;
  completed: StepName[];
  stopped_at: StepName | null;
  reason: string | null;
  new_key_id: string | null;
  revoked_id: string | null;
  /** What a person must do next, in plain words. */
  next: string;
}

/** Remove any occurrence of the secret from a message (and its first 8 chars, to catch prefixes). */
export function redact(message: string, secret: string | null): string {
  if (!secret) return message;
  let m = message.split(secret).join('[redacted]');
  if (secret.length >= 12) m = m.split(secret.slice(0, 8)).join('[redacted]');
  return m;
}

export async function rotate(p: Provider, steps: Steps, opts: { revokeOldId: string | null }): Promise<RotationReport> {
  const report: RotationReport = { credential: p.credential, completed: [], stopped_at: null, reason: null, new_key_id: null, revoked_id: null, next: '' };
  let secret: string | null = null;
  const stop = (at: StepName, reason: string, next: string): RotationReport => {
    report.stopped_at = at;
    report.reason = redact(reason, secret);
    report.next = next;
    secret = null;
    return report;
  };

  try {
    const minted = await steps.mint();
    secret = minted.value;
    report.new_key_id = minted.id;
    report.completed.push('mint');
  } catch (e) {
    return stop('mint', (e as Error).message, 'Nothing changed. Fix the provider access and run again.');
  }

  let writtenAt: string;
  try {
    writtenAt = steps.now();
    await steps.writeSecret(p.envVar, secret);
    report.completed.push('write');
  } catch (e) {
    return stop('write', (e as Error).message, `The new key ${report.new_key_id} exists at the provider but is NOT in Vercel. Revoke the NEW key at the provider, or write it again; the old key is untouched.`);
  }
  secret = null; // nothing after this point needs the value

  try {
    await steps.waitForDeploy(writtenAt);
    report.completed.push('deploy');
  } catch (e) {
    return stop('deploy', (e as Error).message, `Vercel has the new ${p.envVar} but production has not served a build since. Production picks this up on the next release build; a manual deploy needs Eric's OK (release rule 15). Then run rotate-key.ts ${p.credential} --verify. The old key still works and is untouched.`);
  }

  let h: 'pass' | 'fail' | 'unknown';
  try {
    h = await steps.health(p.credential);
  } catch (e) {
    h = 'unknown';
    report.reason = (e as Error).message;
  }
  if (h !== 'pass') {
    return stop('health', report.reason || `health check: ${h}`, `Production is on the new ${p.envVar} but the health check says "${h}". The old key is NOT revoked, so you can roll back by restoring the old value in Vercel and deploying.`);
  }
  report.completed.push('health');

  if (!opts.revokeOldId) {
    return stop('revoke', 'no --revoke-old-id given', 'Production works on the new key. Revoke the old key when ready: rotate-key.ts <name> --revoke-only --revoke-old-id <id> --approval "…", or revoke it at the provider.');
  }
  if (opts.revokeOldId === report.new_key_id) {
    return stop('revoke', 'the id to revoke is the NEW key', 'Refused: that id is the key just created. Name the OLD key id.');
  }
  try {
    await steps.revoke(opts.revokeOldId);
    report.completed.push('revoke');
    report.revoked_id = opts.revokeOldId;
  } catch (e) {
    return stop('revoke', (e as Error).message, `Production works on the new key, but revoking ${opts.revokeOldId} failed. Revoke it at the provider.`);
  }
  report.next = `Done. Update src/lib/ops/credential-expiry.json (last_rotated, expires_on) for ${p.credential} in a PR.`;
  return report;
}

export const PROVIDERS: Record<string, Provider> = {
  resend: {
    credential: 'resend',
    envVar: 'RESEND_API_KEY',
    mode: 'api',
    checklist: [
      'Needs a FULL-ACCESS Resend key in RESEND_ADMIN_API_KEY (local env only) to mint and revoke; the sending key cannot.',
      'Dry run lists the existing keys (name, id, created date) so you can pick the OLD id to revoke.',
    ],
  },
  sam: {
    credential: 'sam:SAM_API_KEY',
    envVar: 'SAM_API_KEY',
    mode: 'checklist',
    checklist: [
      'Sign in to sam.gov with the account that owns the API key.',
      'Open "Account Details" (or the System Accounts widget for a system key) and regenerate the public API key; enter the one-time password SAM emails you.',
      'Copy the new key into your clipboard; do not paste it into chat, a PR or a terminal argument.',
      'Pipe it into flag-set: pbpaste | npx tsx scripts/release/flag-set.ts SAM_API_KEY --secret --env production --approval "<Eric: rotate SAM key>" --replace',
      "Production picks this up on the next release build; a manual deploy needs Eric's OK (release rule 15). Then run: npx tsx scripts/ops/rotate-key.ts sam --verify (waits for a production build after the write, then runs the SAM health check).",
    ],
  },
  anthropic: {
    credential: 'anthropic',
    envVar: 'ANTHROPIC_API_KEY',
    mode: 'checklist',
    checklist: [
      'Create a new API key in the Anthropic Console (key creation by Admin API was not confirmed in the docs; see docs/ops/credentials-inventory.md).',
      "Pipe it into flag-set --secret for ANTHROPIC_API_KEY (as for SAM). Production picks this up on the next release build; a manual deploy needs Eric's OK (release rule 15). Then run rotate-key.ts anthropic --verify.",
      'After the health check passes, archive the old key in the Console.',
    ],
  },
  stripe: {
    credential: 'stripe',
    envVar: 'STRIPE_SECRET_KEY',
    mode: 'checklist',
    checklist: [
      'Stripe Dashboard → API keys → ⋯ → Rotate key; choose an expiration for the old key (up to 7 days of overlap).',
      "Pipe the new key into flag-set --secret for STRIPE_SECRET_KEY. Production picks this up on the next release build; a manual deploy needs Eric's OK (release rule 15). Then confirm a test checkout. (No automated Stripe health check yet.)",
    ],
  },
  'oauth:google': {
    credential: 'oauth:google',
    envVar: 'CONNECTED_APPS_GOOGLE_CLIENT_SECRET',
    mode: 'checklist',
    checklist: [
      'Google Cloud Console → Clients → the connected-apps client → Add Secret (two secrets may exist at once).',
      "Pipe the new secret into flag-set --secret for CONNECTED_APPS_GOOGLE_CLIENT_SECRET. Production picks this up on the next release build; a manual deploy needs Eric's OK (release rule 15). Then run rotate-key.ts oauth:google --verify.",
      'After it passes, Disable and then delete the old secret in the Console.',
    ],
  },
  'oauth:microsoft': {
    credential: 'oauth:microsoft',
    envVar: 'CONNECTED_APPS_MICROSOFT_CLIENT_SECRET',
    mode: 'checklist',
    checklist: [
      'Entra → App registrations → the connected-apps app → Certificates & secrets → New client secret (max 24 months).',
      "Pipe it into flag-set --secret for CONNECTED_APPS_MICROSOFT_CLIENT_SECRET. Production picks this up on the next release build; a manual deploy needs Eric's OK (release rule 15). Then run rotate-key.ts oauth:microsoft --verify.",
      'After it passes, delete the old secret in Entra, and record the new expiry in src/lib/ops/credential-expiry.json.',
    ],
  },
};
