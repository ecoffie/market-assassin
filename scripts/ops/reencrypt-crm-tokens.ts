/**
 * Re-encrypt stored CRM tokens onto CRM_TOKEN_ENC_KEY (key separation; docs/engineering/key-separation-2026-11-29.md).
 *
 *   npx tsx scripts/ops/reencrypt-crm-tokens.ts          # dry run: counts + sample refs, writes nothing
 *   npx tsx scripts/ops/reencrypt-crm-tokens.ts --go     # re-encrypt legacy rows, read back, verify
 *
 * Needs the production env (Supabase service role + the secrets) and Eric's OK before --go. Prints counts and
 * short sha256 refs only: never an email, a token or a key. Exits non-zero unless every written row verifies.
 */
import { getWriteClient } from '../../src/lib/supabase/server-clients';
import { apply, plan, type CrmTokenRow } from '../../src/lib/crypto/reencrypt-crm';

const PAGE = 500;

async function loadAll(): Promise<CrmTokenRow[]> {
  const sb = getWriteClient();
  const rows: CrmTokenRow[] = [];
  for (let from = 0; ; from += PAGE) {
    const { data, error } = await sb
      .from('user_crm_connections')
      .select('owner_email, token_encrypted')
      .order('owner_email', { ascending: true })
      .range(from, from + PAGE - 1);
    if (error) throw new Error(`read failed: ${error.message}`);
    rows.push(...((data || []) as CrmTokenRow[]));
    if (!data || data.length < PAGE) break;
  }
  return rows;
}

async function main(): Promise<number> {
  const go = process.argv.includes('--go');
  const rows = await loadAll();
  const p = plan(rows);
  console.log(`encrypting with: ${p.encrypting_with}`);
  console.log(`rows: ${p.total}  current: ${p.counts.current}  legacy: ${p.counts.legacy}  undecryptable: ${p.counts.undecryptable}`);
  for (const st of ['legacy', 'undecryptable'] as const) if (p.sample_refs[st].length) console.log(`  sample ${st} refs: ${p.sample_refs[st].join(' ')}`);
  if (!go) { console.log('\nDry run: nothing written. Re-run with --go (Eric\'s OK) to re-encrypt the legacy rows.'); return 0; }
  if (p.counts.legacy === 0) { console.log('Nothing to re-encrypt.'); return 0; }

  const sb = getWriteClient();
  const result = await apply(p, {
    async compareAndSet(owner, prev, next) {
      // An exact affected-row count (INT-005): 1 = written, 0 = the row changed meanwhile (left alone).
      const { count, error } = await sb
        .from('user_crm_connections')
        .update({ token_encrypted: next }, { count: 'exact' })
        .eq('owner_email', owner)
        .eq('token_encrypted', prev);
      if (error) throw new Error(`write failed: ${error.message}`);
      return count === 1;
    },
    async read(owner) {
      const { data, error } = await sb.from('user_crm_connections').select('token_encrypted').eq('owner_email', owner).maybeSingle();
      if (error) throw new Error(`read-back failed: ${error.message}`);
      return (data as { token_encrypted?: string } | null)?.token_encrypted ?? null;
    },
  });
  console.log(`planned ${result.planned}  written ${result.written}  verified ${result.verified}  skipped (changed meanwhile) ${result.skipped_changed}`);
  if (result.failed_refs.length) console.log(`  FAILED verification: ${result.failed_refs.join(' ')}`);
  // Verify against the table, not the client's ok: re-plan from a fresh read.
  const after = plan(await loadAll());
  console.log(`after: current ${after.counts.current}  legacy ${after.counts.legacy}  undecryptable ${after.counts.undecryptable}`);
  return result.failed_refs.length === 0 && result.verified === result.written && after.counts.legacy === result.skipped_changed ? 0 : 1;
}

main().then((c) => process.exit(c), (e) => { console.error(`✗ ${(e as Error).message}`); process.exit(2); });
