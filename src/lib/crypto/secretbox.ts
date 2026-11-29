/**
 * Tiny symmetric secret box (AES-256-GCM) for encrypting third-party credentials
 * at rest — currently the user's GoHighLevel Private Integration Token stored in
 * `user_crm_connections` (add_contacts_to_crm). Authenticated encryption: tampering
 * with the ciphertext fails decryption (GCM auth tag).
 *
 * Key derivation: scrypt(secret, fixed salt) → 32 bytes. Server-only (node:crypto).
 *
 * Default (shared) key = a KEY RING (src/lib/crypto/key-ring.ts; docs/engineering/key-separation-2026-11-29.md):
 *   - encrypt with CRM_TOKEN_ENC_KEY when it is set, otherwise the legacy chain exactly as before
 *     (MCP_OAUTH_SIGNING_SECRET, then ADMIN_PASSWORD);
 *   - decrypt by trying CRM_TOKEN_ENC_KEY, MCP_OAUTH_SIGNING_SECRET and ADMIN_PASSWORD in turn. GCM's auth tag makes a
 *     wrong key fail cleanly, so only the right one succeeds. Ciphertexts written under the admin password therefore
 *     keep decrypting after the new secrets are set, until scripts/ops/reencrypt-crm-tokens.ts moves them.
 * A caller-supplied dedicated key (connected apps) bypasses the ring entirely, as before.
 */
import crypto from 'node:crypto';
import { keyRing, LEGACY_SHARED_SECRETS } from './key-ring';

const SALT = 'mindy-secretbox-v1';

/**
 * A caller-supplied dedicated key (with its own salt) bypasses the shared fallback chain entirely.
 * `id` (optional): written into the ciphertext (`v2:<id>:...`) so a key can be rotated later; decrypt refuses a
 * ciphertext written under another key id instead of failing obscurely.
 */
export interface SecretKey { secret: string; salt: string; id?: string }

/**
 * scrypt is deliberately slow; derive each (secret, salt) once per process. Keyed by a hash, so the cache never
 * holds the secret itself as a map key.
 */
const derived = new Map<string, Buffer>();
function scryptOnce(secret: string, salt: string): Buffer {
  const k = crypto.createHash('sha256').update(salt).update('\0').update(secret).digest('hex');
  let v = derived.get(k);
  if (!v) { v = crypto.scryptSync(secret, salt, 32); derived.set(k, v); }
  return v;
}

let warnedSharedWriter = false;
function sharedRing() {
  const ring = keyRing('CRM_TOKEN_ENC_KEY', LEGACY_SHARED_SECRETS);
  if (!ring) throw new Error('secretbox: set CRM_TOKEN_ENC_KEY to encrypt secrets');
  // Rollout guard (names only, once per process): with MCP_OAUTH_SIGNING_SECRET set but CRM_TOKEN_ENC_KEY unset, new
  // CRM tokens are encrypted with the MCP signing secret, so the two purposes are NOT separated. Set CRM_TOKEN_ENC_KEY
  // in the same change as (or before) MCP_OAUTH_SIGNING_SECRET. docs/engineering/key-separation-2026-11-29.md
  if (!warnedSharedWriter && ring.currentSource === 'MCP_OAUTH_SIGNING_SECRET') {
    warnedSharedWriter = true;
    console.warn('[secretbox] MCP_OAUTH_SIGNING_SECRET is set but CRM_TOKEN_ENC_KEY is not: CRM tokens are being encrypted with the MCP signing secret. Set CRM_TOKEN_ENC_KEY.');
  }
  return ring;
}

/** The key new ciphertexts use. */
function deriveKey(key?: SecretKey): Buffer {
  if (key) {
    if (!key.secret) throw new Error('secretbox: dedicated key is empty');
    return scryptOnce(key.secret, key.salt);
  }
  return scryptOnce(sharedRing().current, SALT);
}

/** Keys a read may try, current first. A dedicated key is the only candidate for its own ciphertexts. */
function candidateKeys(key?: SecretKey): Buffer[] {
  if (key) return [deriveKey(key)];
  return sharedRing().accepted.map((s) => scryptOnce(s, SALT));
}

const KEY_ID = /^[A-Za-z0-9_-]{1,32}$/;

/** Encrypt a UTF-8 string → `v1:<iv>:<tag>:<ciphertext>`, or `v2:<keyId>:<iv>:<tag>:<ciphertext>` with a key id. */
export function encryptSecret(plain: string, key?: SecretKey): string {
  if (key?.id !== undefined && !KEY_ID.test(key.id)) throw new Error('secretbox: invalid key id');
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', deriveKey(key), iv);
  const enc = Buffer.concat([cipher.update(plain, 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  const body = `${iv.toString('base64')}:${tag.toString('base64')}:${enc.toString('base64')}`;
  return key?.id ? `v2:${key.id}:${body}` : `v1:${body}`;
}

/** The key id a ciphertext was written under (null for v1 / unrecognized). */
export function secretKeyId(blob: string): string | null {
  const parts = (blob || '').split(':');
  return parts.length === 5 && parts[0] === 'v2' ? parts[1] : null;
}

/**
 * Decrypt and report which ring position opened it (0 = the current key, >0 = a legacy key that still needs
 * re-encrypting). Throws on tamper / no matching key / bad format. Never reports or logs the key itself.
 */
export function decryptSecretDetailed(blob: string, key?: SecretKey): { plain: string; keyIndex: number } {
  let parts = (blob || '').split(':');
  if (parts.length === 5 && parts[0] === 'v2') {
    if (!key?.id || parts[1] !== key.id) throw new Error('secretbox: ciphertext was written under another key id');
    parts = ['v1', parts[2], parts[3], parts[4]];
  }
  if (parts.length !== 4 || parts[0] !== 'v1') throw new Error('secretbox: unrecognized ciphertext format');
  const [, ivB, tagB, dataB] = parts;
  const keys = candidateKeys(key);
  for (let i = 0; i < keys.length; i++) {
    try {
      const decipher = crypto.createDecipheriv('aes-256-gcm', keys[i]!, Buffer.from(ivB, 'base64'));
      decipher.setAuthTag(Buffer.from(tagB, 'base64'));
      const plain = Buffer.concat([decipher.update(Buffer.from(dataB, 'base64')), decipher.final()]).toString('utf8');
      return { plain, keyIndex: i };
    } catch {
      // wrong key for this ciphertext (GCM auth failure): try the next one
    }
  }
  throw new Error('secretbox: no accepted key decrypts this ciphertext');
}

/** Decrypt a blob produced by encryptSecret. Throws on tamper / wrong key / bad format. */
export function decryptSecret(blob: string, key?: SecretKey): string {
  return decryptSecretDetailed(blob, key).plain;
}

/** Env var name the shared key currently ENCRYPTS with (safe to print; never the value). */
export function sharedKeySource(): string {
  return sharedRing().currentSource;
}
