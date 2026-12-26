/**
 * Authoritative set-aside CERTIFICATIONS by UEI, cached from SAM.gov's entity registry (Eric
 * 2026-07-28: "the SAIC bug — can't we pull people's UEI from SAM and cross-reference? SAM.gov has
 * that info"). The map's company chips were INFERRED from award behavior, which mislabeled mega-
 * primes (SAIC = 99.7% full-and-open showed "SDVOSB · 8(a)" off 2% edge-case awards). SAM is the
 * source of truth. The scheduled loader (recipient-certs-loader.ts) fills `recipient_certifications`;
 * this file only READS it, so request code can import it without reaching the live SAM client.
 */
import { getWriteClient } from '@/lib/supabase/server-clients';

/** Where a cert signal came from: SBA-certified code (authoritative), SAM self-identified, or the
 *  future SBA VetCert ingest. null = unknown/not-yet-stamped. (Eric #3, 2026-07-28.) */
export type CertSource = 'sba' | 'self' | 'vetcert' | null;

export type RecipientCert = {
  uei: string;
  found: boolean;
  is8a: boolean;
  isSdvosb: boolean;
  isWosb: boolean;
  isHubzone: boolean;
  // Provenance per cert — 8(a)/HUBZone come from SBA-certified SAM codes (A6/XX) = authoritative;
  // SDVOSB/WOSB come from SAM's self-identified field = 'self' until the VetCert ingest lands.
  is8aSource?: CertSource;
  isSdvosbSource?: CertSource;
  isWosbSource?: CertSource;
  isHubzoneSource?: CertSource;
};

/** True only for an AUTHORITATIVE source (SBA-certified or VetCert), not self-identification. */
export function isAuthoritativeSource(s: CertSource): boolean {
  return s === 'sba' || s === 'vetcert';
}

/** The map's set-aside bucket keys (match SET_CHIP_LABEL / classifySetAside). */
export type CertBucket = '8A' | 'SDVOSB' | 'WOSB' | 'HZ';

/** Cert flags → the map's chip buckets, ranked (most notable first). Empty ⇒ no chip (SAIC). */
export function certBuckets(c: RecipientCert | undefined | null): CertBucket[] {
  if (!c || !c.found) return [];
  const out: CertBucket[] = [];
  if (c.is8a) out.push('8A');
  if (c.isSdvosb) out.push('SDVOSB');
  if (c.isHubzone) out.push('HZ');
  if (c.isWosb) out.push('WOSB');
  return out;
}

/** A cert bucket paired with WHERE it came from — so callers can label "SBA-certified" vs "SAM
 *  self-identified" instead of presenting a self-cert as authoritative (Eric #3, 2026-07-28). */
export type CertBucketWithSource = { bucket: CertBucket; source: CertSource; authoritative: boolean };
export function certBucketsWithSource(c: RecipientCert | undefined | null): CertBucketWithSource[] {
  if (!c || !c.found) return [];
  const mk = (bucket: CertBucket, source: CertSource): CertBucketWithSource =>
    ({ bucket, source, authoritative: isAuthoritativeSource(source) });
  const out: CertBucketWithSource[] = [];
  if (c.is8a) out.push(mk('8A', c.is8aSource ?? 'sba'));          // 8(a) is an SBA-certified code
  if (c.isSdvosb) out.push(mk('SDVOSB', c.isSdvosbSource ?? 'self')); // SAM self-id until VetCert ingest
  if (c.isHubzone) out.push(mk('HZ', c.isHubzoneSource ?? 'sba'));    // HUBZone is an SBA-certified code
  if (c.isWosb) out.push(mk('WOSB', c.isWosbSource ?? 'self'));       // SAM self-id
  return out;
}

/** Human label for a cert source — for payloads/tooltips. */
export function certSourceLabel(s: CertSource): string {
  if (s === 'vetcert') return 'SBA VetCert-certified';
  if (s === 'sba') return 'SBA-certified';
  if (s === 'self') return 'SAM self-identified';
  return 'unverified';
}

/**
 * Read cached certs for a batch of UEIs. Returns ONLY the UEIs we've resolved (a cache miss is
 * absent from the map — the caller decides the fallback). Pure read; never calls SAM.
 */
export async function getCachedCerts(ueis: string[]): Promise<Map<string, RecipientCert>> {
  const out = new Map<string, RecipientCert>();
  const clean = [...new Set(ueis.filter(Boolean))];
  if (!clean.length) return out;
  const sb = getWriteClient(); // a SELECT, but keep it on primary (reads its own backfill writes)
  // Select the source columns too (added 2026-07-28). If the migration hasn't run yet, PostgREST
  // fails the WHOLE query on an unknown column — so fall back to the base columns on that specific
  // error rather than losing all certs (postgrest_missing_column_nulls_query lesson).
  const COLS_WITH_SRC = 'uei, found, is_8a, is_sdvosb, is_wosb, is_hubzone, is_8a_source, is_sdvosb_source, is_wosb_source, is_hubzone_source';
  const COLS_BASE = 'uei, found, is_8a, is_sdvosb, is_wosb, is_hubzone';
  // Loosely typed — the two selects return different column shapes; the loop reads via Record<string,unknown>.
  let data: Record<string, unknown>[] | null = null;
  let error: { message: string } | null = null;
  ({ data, error } = await sb.from('recipient_certifications').select(COLS_WITH_SRC).in('uei', clean) as { data: Record<string, unknown>[] | null; error: { message: string } | null });
  if (error && /column .* does not exist/i.test(error.message)) {
    ({ data, error } = await sb.from('recipient_certifications').select(COLS_BASE).in('uei', clean) as { data: Record<string, unknown>[] | null; error: { message: string } | null });
  }
  if (error) {
    // Table missing (migration not run yet) or a transient error → treat as all-miss, never throw
    // into the map hot path. The caller's award-share fallback covers it.
    console.error('[recipient-certs] cache read failed (falling back):', error.message);
    return out;
  }
  for (const r of data || []) {
    const row = r as Record<string, unknown>;
    out.set(row.uei as string, {
      uei: row.uei as string,
      found: !!row.found,
      is8a: !!row.is_8a,
      isSdvosb: !!row.is_sdvosb,
      isWosb: !!row.is_wosb,
      isHubzone: !!row.is_hubzone,
      is8aSource: (row.is_8a_source as CertSource) ?? null,
      isSdvosbSource: (row.is_sdvosb_source as CertSource) ?? null,
      isWosbSource: (row.is_wosb_source as CertSource) ?? null,
      isHubzoneSource: (row.is_hubzone_source as CertSource) ?? null,
    });
  }
  return out;
}
