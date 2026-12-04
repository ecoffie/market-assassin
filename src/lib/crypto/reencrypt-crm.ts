/**
 * One-shot re-encryption of stored CRM tokens onto CRM_TOKEN_ENC_KEY (key separation, step "re-encrypt";
 * docs/engineering/key-separation-2026-11-29.md). Driven by scripts/ops/reencrypt-crm-tokens.ts.
 *
 * Contract (dry run by default, the repo's data-repair pattern):
 *   plan   → counts by state (current key / legacy key / undecryptable) + sample refs. A ref is a short sha256 of the
 *            row key (owner_email), so neither an email nor a token value is ever printed.
 *   apply  → only legacy rows, each written with a compare-and-set on the OLD ciphertext (a row changed meanwhile is
 *            skipped, never overwritten), then READ BACK and decrypted with the current key. The run fails unless
 *            every planned row verifies.
 * Undecryptable rows are reported, never touched.
 */
import { createHash } from 'node:crypto';
import { decryptSecretDetailed, encryptSecret, sharedKeySource } from './secretbox';

export interface CrmTokenRow { owner_email: string; token_encrypted: string }
export type RowState = 'current' | 'legacy' | 'undecryptable';

export const ref = (ownerEmail: string) => createHash('sha256').update(ownerEmail.trim().toLowerCase()).digest('hex').slice(0, 12);

export function classify(row: CrmTokenRow): RowState {
  try {
    return decryptSecretDetailed(row.token_encrypted).keyIndex === 0 ? 'current' : 'legacy';
  } catch {
    return 'undecryptable';
  }
}

export interface Plan {
  encrypting_with: string;
  total: number;
  counts: Record<RowState, number>;
  sample_refs: Record<RowState, string[]>;
  legacy: CrmTokenRow[];
}

export function plan(rows: CrmTokenRow[], sampleSize = 5): Plan {
  const counts: Record<RowState, number> = { current: 0, legacy: 0, undecryptable: 0 };
  const sample_refs: Record<RowState, string[]> = { current: [], legacy: [], undecryptable: [] };
  const legacy: CrmTokenRow[] = [];
  for (const r of rows) {
    const st = classify(r);
    counts[st]++;
    if (sample_refs[st].length < sampleSize) sample_refs[st].push(ref(r.owner_email));
    if (st === 'legacy') legacy.push(r);
  }
  return { encrypting_with: sharedKeySource(), total: rows.length, counts, sample_refs, legacy };
}

export interface ReencryptStore {
  /** Write `next` only where the row still holds `prev`; resolves true when a row was updated. */
  compareAndSet(ownerEmail: string, prev: string, next: string): Promise<boolean>;
  /** Re-read the stored ciphertext (null when the row is gone). */
  read(ownerEmail: string): Promise<string | null>;
}

export interface ApplyResult { planned: number; written: number; skipped_changed: number; verified: number; failed_refs: string[] }

export async function apply(p: Plan, store: ReencryptStore): Promise<ApplyResult> {
  if (p.encrypting_with !== 'CRM_TOKEN_ENC_KEY') {
    throw new Error(`refusing to re-encrypt: new ciphertexts would use ${p.encrypting_with}, not CRM_TOKEN_ENC_KEY (set it first)`);
  }
  const res: ApplyResult = { planned: p.legacy.length, written: 0, skipped_changed: 0, verified: 0, failed_refs: [] };
  for (const row of p.legacy) {
    const plain = decryptSecretDetailed(row.token_encrypted).plain;
    const next = encryptSecret(plain);
    const ok = await store.compareAndSet(row.owner_email, row.token_encrypted, next);
    if (!ok) { res.skipped_changed++; continue; }
    res.written++;
    const back = await store.read(row.owner_email);
    try {
      if (back && decryptSecretDetailed(back).keyIndex === 0 && decryptSecretDetailed(back).plain === plain) res.verified++;
      else res.failed_refs.push(ref(row.owner_email));
    } catch {
      res.failed_refs.push(ref(row.owner_email));
    }
  }
  return res;
}
