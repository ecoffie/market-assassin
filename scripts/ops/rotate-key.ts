/**
 * Semi-automated key rotation (key rotation step 3; rules and order in src/lib/ops/rotate-key.ts).
 *
 *   npx tsx scripts/ops/rotate-key.ts <name>                                   # dry run: plan / checklist, no changes
 *   npx tsx scripts/ops/rotate-key.ts resend --go --approval "<Eric: …>" [--revoke-old-id <id>]
 *   npx tsx scripts/ops/rotate-key.ts <name> --verify [--since <ISO>]          # after a checklist rotation
 *   npx tsx scripts/ops/rotate-key.ts resend --revoke-only --revoke-old-id <id> --approval "<Eric: …>"
 *
 * Names: resend (api mode), sam, anthropic, stripe, oauth:google, oauth:microsoft (checklist mode).
 *
 * Eric runs this LOCALLY with the production env loaded:
 *   - ADMIN_PASSWORD, for the production health check in test mode;
 *   - RESEND_ADMIN_API_KEY (full access) for Resend mint and revoke.
 * It never redeploys: after the secret write it waits until production SERVES a newer deployment (the next release
 * build; a manual deploy needs Eric's OK under release rule 15).
 *
 * A key value never goes on argv, stdout, stderr, a PR or the ledger. The new value travels only through a pipe
 * into flag-set --secret (Agent 3's tool, which logs the name to docs/ops/flag-ledger.md, never the value). Until
 * flag-set lands, a stdin-only `vercel env add --force` adapter sits behind the same interface.
 */
import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { PROVIDERS, redact, rotate, type Provider, type Steps } from '../../src/lib/ops/rotate-key';
import { servingDeployment, sleep } from '../release/lib/production';

const PROD = 'https://getmindy.ai';
const DEPLOY_TIMEOUT_MS = 30 * 60_000;

function arg(name: string): string | undefined {
  const i = process.argv.indexOf(name);
  return i > -1 ? process.argv[i + 1] : undefined;
}
const flag = (name: string) => process.argv.includes(name);

/** Run a command with `secret` on stdin only; its output is redacted before it is shown. */
function pipeSecret(cmd: string, args: string[], secret: string): Promise<void> {
  return new Promise((resolve, reject) => {
    const child = spawn(cmd, args, { stdio: ['pipe', 'pipe', 'pipe'] });
    let out = '';
    child.stdout.on('data', (d) => { out += String(d); });
    child.stderr.on('data', (d) => { out += String(d); });
    child.on('error', (e) => reject(new Error(redact(e.message, secret))));
    child.on('close', (code) => {
      const shown = redact(out, secret).trim();
      if (shown) console.log(shown.split('\n').map((l) => `    ${l}`).join('\n'));
      if (code === 0) resolve(); else reject(new Error(`${cmd} exited ${code}`));
    });
    child.stdin.end(secret);
  });
}

/** flag-set --secret when present (Agent 3, claude/flag-set), else the stdin-only Vercel CLI adapter. */
function writeSecretVia(approval: string) {
  return async (envVar: string, value: string) => {
    const flagSet = join(process.cwd(), 'scripts/release/flag-set.ts');
    if (existsSync(flagSet)) {
      await pipeSecret('npx', ['tsx', flagSet, envVar, '--secret', '--env', 'production', '--approval', approval, '--replace'], value);
    } else {
      console.log('    (flag-set not on this branch yet: using the stdin-only vercel env adapter; the ledger entry must be added by hand)');
      await pipeSecret('vercel', ['env', 'add', envVar, 'production', '--force'], value);
    }
  };
}

async function waitForDeploy(since: string): Promise<{ dpl: string }> {
  const deadline = Date.now() + DEPLOY_TIMEOUT_MS;
  for (;;) {
    const s = await servingDeployment();
    if (s.sha && s.createdAt >= since) return { dpl: s.dpl };
    if (Date.now() > deadline) throw new Error(`production did not serve a deployment created after ${since} within 30 minutes`);
    console.log(`  … waiting for production to serve a deployment newer than ${since} (${'reason' in s ? s.reason : `serving ${s.createdAt}`})`);
    await sleep(30_000);
  }
}

/** Production health for one credential, via /api/cron/credential-health in admin test mode (never alerts). */
async function prodHealth(credential: string): Promise<'pass' | 'fail' | 'unknown'> {
  const pw = process.env.ADMIN_PASSWORD;
  if (!pw) throw new Error('ADMIN_PASSWORD is not set locally; cannot run the production health check');
  const res = await fetch(`${PROD}/api/cron/credential-health?test=true`, { headers: { 'x-admin-password': pw, 'cache-control': 'no-cache' } });
  if (res.status !== 200 && res.status !== 503) throw new Error(`health route answered ${res.status}`);
  const j = (await res.json()) as { results?: Array<{ credential: string; status: string; http_status: number | null; reason: string }> };
  const r = j.results?.find((x) => x.credential === credential);
  if (!r) throw new Error(`health route did not report ${credential}`);
  console.log(`  health ${credential}: ${r.status}${r.http_status ? ` (HTTP ${r.http_status})` : ''} ${r.reason}`);
  return r.status === 'pass' ? 'pass' : r.status === 'fail' ? 'fail' : 'unknown';
}

// ── Resend (api mode) ──────────────────────────────────────────────────────────
function resendAdmin(): string {
  const k = process.env.RESEND_ADMIN_API_KEY;
  if (!k) throw new Error('RESEND_ADMIN_API_KEY (full access, local only) is required to mint and revoke Resend keys');
  return k;
}
async function resendListKeys(): Promise<Array<{ id: string; name: string; created_at: string }>> {
  const res = await fetch('https://api.resend.com/api-keys', { headers: { authorization: `Bearer ${resendAdmin()}` } });
  if (!res.ok) throw new Error(`Resend list keys: HTTP ${res.status}`);
  const j = (await res.json()) as { data?: Array<{ id: string; name: string; created_at: string }> };
  return (j.data || []).map((k) => ({ id: k.id, name: k.name, created_at: k.created_at }));
}
async function resendMint(): Promise<{ value: string; id: string }> {
  const name = `mindy-production-${new Date().toISOString().slice(0, 10)}`;
  const res = await fetch('https://api.resend.com/api-keys', {
    method: 'POST',
    headers: { authorization: `Bearer ${resendAdmin()}`, 'content-type': 'application/json' },
    body: JSON.stringify({ name, permission: 'sending_access' }),
  });
  if (!res.ok) throw new Error(`Resend create key: HTTP ${res.status}`);
  const j = (await res.json()) as { id?: string; token?: string };
  if (!j.id || !j.token) throw new Error('Resend create key: response had no id/token');
  return { value: j.token, id: j.id };
}
async function resendRevoke(id: string): Promise<void> {
  const res = await fetch(`https://api.resend.com/api-keys/${encodeURIComponent(id)}`, { method: 'DELETE', headers: { authorization: `Bearer ${resendAdmin()}` } });
  if (!res.ok) throw new Error(`Resend delete key ${id}: HTTP ${res.status}`);
}

function printChecklist(p: Provider) {
  console.log(`\n${p.credential} (${p.envVar}) — ${p.mode === 'api' ? 'automated' : 'manual'} rotation`);
  p.checklist.forEach((line, i) => console.log(`  ${i + 1}. ${line}`));
}

async function main(): Promise<number> {
  const name = process.argv[2];
  const p = name ? PROVIDERS[name] : undefined;
  if (!p) {
    console.error(`usage: rotate-key.ts <${Object.keys(PROVIDERS).join('|')}> [--go --approval "…"] [--verify [--since ISO]] [--revoke-only --revoke-old-id id --approval "…"]`);
    return 2;
  }
  const approval = arg('--approval');

  if (flag('--verify')) {
    const since = arg('--since') || new Date(Date.now() - 2 * 60 * 60_000).toISOString();
    console.log(`Verifying ${p.credential}: production must serve a deployment created after ${since}, then pass the health check.`);
    await waitForDeploy(since);
    return (await prodHealth(p.credential)) === 'pass' ? 0 : 1;
  }

  if (p.mode === 'checklist') {
    printChecklist(p);
    console.log('\nThis provider has no confirmed mint/revoke API: follow the checklist, then run with --verify.');
    return 0;
  }

  // api mode (resend)
  if (flag('--revoke-only')) {
    const id = arg('--revoke-old-id');
    if (!approval || !id) { console.error('--revoke-only needs --revoke-old-id <id> and --approval "…"'); return 2; }
    if ((await prodHealth(p.credential)) !== 'pass') { console.error('Refusing to revoke: production health is not pass.'); return 1; }
    await resendRevoke(id);
    console.log(`Revoked ${id}.`);
    return 0;
  }

  if (!flag('--go')) {
    printChecklist(p);
    console.log('\nExisting Resend keys (name, id, created). Pick the OLD id to revoke:');
    for (const k of await resendListKeys()) console.log(`  ${k.name}  ${k.id}  ${k.created_at}`);
    console.log('\nDry run: nothing changed. Run with --go --approval "<Eric: …>" [--revoke-old-id <id>].');
    return 0;
  }
  if (!approval) { console.error('--go needs --approval "<Eric: reason and date>"'); return 2; }

  const steps: Steps = {
    mint: resendMint,
    writeSecret: writeSecretVia(approval),
    waitForDeploy,
    health: prodHealth,
    revoke: resendRevoke,
    now: () => new Date().toISOString(),
  };
  console.log(`Rotating ${p.credential}. This script never redeploys: when it says it is waiting, production picks the change up on the next release build; a manual deploy needs Eric's OK (release rule 15).`);
  const r = await rotate(p, steps, { revokeOldId: arg('--revoke-old-id') ?? null });
  console.log(`\ncompleted: ${r.completed.join(' → ') || 'nothing'}${r.stopped_at ? `   stopped at: ${r.stopped_at} (${r.reason})` : ''}`);
  if (r.new_key_id) console.log(`new key id: ${r.new_key_id}`);
  if (r.revoked_id) console.log(`revoked old key id: ${r.revoked_id}`);
  console.log(`next: ${r.next}`);
  return r.stopped_at && r.stopped_at !== 'revoke' ? 1 : 0;
}

main().then((c) => process.exit(c), (e) => { console.error(`✗ ${(e as Error).message}`); process.exit(2); });
