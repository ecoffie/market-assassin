/**
 * LOADER for `recipient_certifications`: calls live SAM and BigQuery on a schedule (cron/backfill-recipient-certs and
 * its script). Never import this from request code; readers use recipient-certs.ts.
 */
import { getWriteClient } from '@/lib/supabase/server-clients';
import { getEntityByUEI, transformEntity } from '@/lib/sam/entity-api';
import { bqQuery, BQ_TABLES } from '@/lib/bigquery/client';
import type { CertSource, RecipientCert } from './recipient-certs';

/**
 * Fetch ONE UEI's certs from SAM (live, rate-limited) and upsert into the cache. Used by the
 * backfill script/cron — NOT the map hot path. Returns the resolved cert (found=false if SAM has no
 * record). Never throws: a SAM/DB failure logs and returns null so the backfill can keep draining.
 */
export async function refreshCertForUei(uei: string): Promise<RecipientCert | null> {
  return (await refreshCertForUeiDetailed(uei)).cert;
}

/**
 * True when SAM's entity API said EVERY key is unusable (429 quota exhausted, or 401/403 rejected) —
 * the `SAM entity lookup unavailable` throw in entity-api.ts. That is a fleet-wide condition, not a
 * fact about one UEI: every further call in the same run will fail the same way.
 */
export function isSamKeysUnavailableError(e: unknown): boolean {
  return e instanceof Error && /SAM entity lookup unavailable/i.test(e.message);
}

/**
 * refreshCertForUei plus WHY it failed. `samUnavailable` = every SAM key was unusable, so the caller
 * (the drain loop) must stop instead of spending the shared key quota customers' lookup_sam_entity
 * calls need. Never throws.
 */
export async function refreshCertForUeiDetailed(
  uei: string,
): Promise<{ cert: RecipientCert | null; samUnavailable: boolean }> {
  if (!uei) return { cert: null, samUnavailable: false };
  let entity;
  try {
    entity = await getEntityByUEI(uei);
  } catch (e) {
    console.error(`[recipient-certs] SAM lookup failed for ${uei}:`, (e as Error).message);
    return { cert: null, samUnavailable: isSamKeysUnavailableError(e) };
  }
  return { cert: await upsertCertFromEntity(uei, entity), samUnavailable: false };
}

async function upsertCertFromEntity(
  uei: string,
  entity: Awaited<ReturnType<typeof getEntityByUEI>>,
): Promise<RecipientCert | null> {
  const is8a = entity ? !!entity.has8a : false;
  const isSdvosb = entity ? !!entity.hasSDVOSB : false;
  const isWosb = entity ? !!entity.hasWOSB : false;
  const isHubzone = entity ? !!entity.hasHUBZone : false;
  // PROVENANCE (Eric #3, 2026-07-28). In SAM v3: 8(a) (code A6) and HUBZone (code XX) are SBA-CERTIFIED
  // designations → 'sba' (authoritative). SDVOSB and WOSB come from SAM's self-identified field →
  // 'self' (NOT the authoritative SBA VetCert determination — that ingest is a follow-up). A source is
  // stamped only when the flag is true (a false cert has no source).
  const row = {
    uei,
    found: !!entity,
    legal_name: entity?.legalBusinessName ?? null,
    is_8a: is8a,
    is_sdvosb: isSdvosb,
    is_wosb: isWosb,
    is_hubzone: isHubzone,
    is_8a_source: is8a ? 'sba' : null,
    is_sdvosb_source: isSdvosb ? 'self' : null,
    is_wosb_source: isWosb ? 'self' : null,
    is_hubzone_source: isHubzone ? 'sba' : null,
    sba_business_types: Array.isArray(entity?.certifications?.sbaBusinessTypes)
      ? entity!.certifications!.sbaBusinessTypes!
      : null,
    checked_at: new Date().toISOString(),
  };
  try {
    const sb = getWriteClient();
    // If the source columns don't exist yet (migration pending), retry without them — never fail a
    // backfill on a not-yet-run migration.
    let { error } = await sb.from('recipient_certifications').upsert(row, { onConflict: 'uei' });
    if (error && /column .* does not exist/i.test(error.message)) {
      const { is_8a_source, is_sdvosb_source, is_wosb_source, is_hubzone_source, ...base } = row;
      ({ error } = await sb.from('recipient_certifications').upsert(base, { onConflict: 'uei' }));
    }
    if (error) { console.error(`[recipient-certs] upsert failed for ${uei}:`, error.message); return null; }
  } catch (e) {
    console.error(`[recipient-certs] upsert threw for ${uei}:`, (e as Error).message);
    return null;
  }
  return {
    uei, found: row.found, is8a, isSdvosb, isWosb, isHubzone,
    is8aSource: row.is_8a_source as CertSource, isSdvosbSource: row.is_sdvosb_source as CertSource,
    isWosbSource: row.is_wosb_source as CertSource, isHubzoneSource: row.is_hubzone_source as CertSource,
  };
}

/**
 * CACHE-FIRST harvest (Eric's #1 SAM correction, 2026-07-28: "start with the cache"). SAM entity
 * responses we've ALREADY fetched sit in sam_api_cache (api_type='entity') with the certs inside
 * (coreData.businessTypes.sbaBusinessTypeList). Extract them into recipient_certifications with ZERO
 * SAM calls — the backfill then only hits SAM for firms NOT already cached. Reuses transformEntity so
 * the cert extraction matches the live path exactly. Returns how many certs it harvested.
 */
export async function harvestCertsFromCache(): Promise<{ scanned: number; harvested: number }> {
  const sb = getWriteClient();
  const { data, error } = await sb
    .from('sam_api_cache')
    .select('response_data')
    .eq('api_type', 'entity')
    .limit(5000);
  if (error) { console.error('[recipient-certs] cache harvest read failed:', error.message); return { scanned: 0, harvested: 0 }; }

  const rows: Record<string, unknown>[] = [];
  const seen = new Set<string>();
  for (const r of data || []) {
    const ed = (r.response_data as { entityData?: Record<string, unknown>[] } | null)?.entityData?.[0];
    if (!ed) continue;
    let e;
    try { e = transformEntity(ed); } catch { continue; }
    const uei = (e.ueiSAM || '').trim();
    if (!uei || seen.has(uei)) continue; // one row per UEI (cache may hold name-search + UEI dupes)
    seen.add(uei);
    const is8a = !!e.has8a, isSdvosb = !!e.hasSDVOSB, isWosb = !!e.hasWOSB, isHubzone = !!e.hasHUBZone;
    rows.push({
      uei, found: true, legal_name: e.legalBusinessName || null,
      is_8a: is8a, is_sdvosb: isSdvosb, is_wosb: isWosb, is_hubzone: isHubzone,
      // Provenance (Eric #3) — 8(a)/HUBZone = SBA-certified codes → 'sba'; SDVOSB/WOSB = SAM self-id → 'self'.
      is_8a_source: is8a ? 'sba' : null, is_sdvosb_source: isSdvosb ? 'self' : null,
      is_wosb_source: isWosb ? 'self' : null, is_hubzone_source: isHubzone ? 'sba' : null,
      sba_business_types: Array.isArray(e.certifications?.sbaBusinessTypes) ? e.certifications!.sbaBusinessTypes! : null,
      checked_at: new Date().toISOString(),
    });
  }
  if (!rows.length) return { scanned: (data || []).length, harvested: 0 };
  // Upsert in chunks (bounded statement size). onConflict=uei so a later live refresh can overwrite.
  // Strip the source columns and retry if the migration hasn't run yet (never fail the harvest on it).
  const stripSrc = (rs: Record<string, unknown>[]) =>
    rs.map(({ is_8a_source, is_sdvosb_source, is_wosb_source, is_hubzone_source, ...base }) => base);
  let harvested = 0;
  for (let i = 0; i < rows.length; i += 500) {
    const chunk = rows.slice(i, i + 500);
    let { error: upErr } = await sb.from('recipient_certifications').upsert(chunk, { onConflict: 'uei' });
    if (upErr && /column .* does not exist/i.test(upErr.message)) {
      ({ error: upErr } = await sb.from('recipient_certifications').upsert(stripSrc(chunk), { onConflict: 'uei' }));
    }
    if (upErr) { console.error('[recipient-certs] cache harvest upsert failed:', upErr.message); break; }
    harvested += chunk.length;
  }
  return { scanned: (data || []).length, harvested };
}

/**
 * Pick the next UEIs to refresh: the biggest firms by $ that we've NEVER checked, then the stalest.
 * Shared by the backfill script AND the prod cron so the queue logic can't drift. Read-only.
 */
export async function certBackfillQueue(limit: number): Promise<string[]> {
  // Seed from BigQuery (where the 317K contractors live) — NOT a Supabase `recipients` table (which
  // doesn't exist; that returned a null count = missing table and an EMPTY queue on the first run,
  // Eric 2026-07-28). Biggest firms by $ first — a wrong set-aside chip most misrepresents a prime.
  // The BigQuery seed error is SURFACED (not swallowed) — an empty queue on prod turned out to be a
  // silent BQ failure, and swallowing it hid the cause (Eric 2026-07-28). The cron's try/catch turns
  // this into a visible response; the local script prints it. Never let it break the MAP (the map
  // never calls this) — only the backfill caller sees it.
  // Seed = the biggest firms by $ first (a wrong set-aside chip most misrepresents a prime). The cap
  // was 3000 — but the hourly cron drains ~35/run, so it resolved the top ~983, then PLATEAUED (nothing
  // new in the 3000 window, nothing stale yet → the queue went empty and just re-confirmed the same set)
  // (Eric 2026-07-28). Raised to 50000 so there's always fresh work for the hourly drain; coverage now
  // climbs from ~983 toward tens of thousands over time (bounded by SAM's ~9/min → ~35/hr, so gradual).
  const rows = await bqQuery<{ recipient_uei: string }>({
    query: `SELECT recipient_uei
            FROM ${BQ_TABLES.recipients}
            WHERE recipient_uei IS NOT NULL AND recipient_uei != ''
            ORDER BY total_obligated DESC
            LIMIT 50000`,
  });
  const allSeed = [...new Set(rows.map((r) => r.recipient_uei).filter(Boolean))];
  if (!allSeed.length) return [];
  // We only need to fill `limit` NEW UEIs per run. Walk the seed in bounded WINDOWS (front-first =
  // biggest-first): query the checked-set for a window, take the never/stale ones, and advance to the
  // next window if this one is exhausted — so a fully-resolved front no longer starves the queue while
  // 49K firms behind it wait. Each window is small enough that the .in() PostgREST URL never blows up.
  const sb = getWriteClient();
  const staleCut = new Date(Date.now() - 30 * 86_400_000).toISOString(); // re-refresh after 30 days
  const WINDOW = Math.max(limit * 8, 400);
  const picked: string[] = [];
  for (let start = 0; start < allSeed.length && picked.length < limit; start += WINDOW) {
    const seed = allSeed.slice(start, start + WINDOW);
    const { data: checked, error: cErr } = await sb
      .from('recipient_certifications')
      .select('uei, checked_at')
      .in('uei', seed);
    if (cErr) { console.error('[recipient-certs] checked read failed:', cErr.message); return picked; }
    const checkedAt = new Map((checked || []).map((r) => [r.uei as string, r.checked_at as string]));
    const never = seed.filter((u) => !checkedAt.has(u));
    const stale = seed
      .filter((u) => checkedAt.has(u) && checkedAt.get(u)! < staleCut)
      .sort((a, b) => (checkedAt.get(a)! < checkedAt.get(b)! ? -1 : 1));
    // Never-checked first (new coverage), then stale (30-day refresh) within this window.
    for (const u of never) { if (picked.length >= limit) break; picked.push(u); }
    for (const u of stale) { if (picked.length >= limit) break; picked.push(u); }
  }
  return picked.slice(0, limit);
}

/**
 * Drain a bounded batch of the cert backfill under a time budget, pacing SAM calls. Fail-soft per
 * UEI. Returns per-UEI outcome tallies. Used by both the cron and the local script.
 */
export async function drainCertBackfill(opts: { limit: number; rateMs?: number; budgetMs?: number }): Promise<{
  harvestedFromCache: number; attempted: number; certified: number; noCert: number; failed: number; budgetSpent: boolean;
  /** True when the run STOPPED early because SAM reported every key unusable (429/401/403). */
  samUnavailable: boolean;
}> {
  const rateMs = opts.rateMs ?? 6500;   // ~9/min, under SAM's 10/min
  const budgetMs = opts.budgetMs ?? 240_000;
  const started = Date.now();
  // CACHE-FIRST: harvest every already-cached SAM entity response into the cert table (zero SAM
  // calls) BEFORE queuing live lookups — so the SAM budget is spent only on firms we've never
  // fetched. This is the rule Eric had to keep re-stating; now the code does it by default.
  const { harvested: harvestedFromCache } = await harvestCertsFromCache();
  const queue = await certBackfillQueue(opts.limit); // now excludes the just-harvested (fresh) UEIs
  let certified = 0, noCert = 0, failed = 0, attempted = 0, budgetSpent = false, samUnavailable = false;
  for (let i = 0; i < queue.length; i++) {
    if (Date.now() - started > budgetMs - rateMs) { budgetSpent = true; break; }
    attempted++;
    const { cert: c, samUnavailable: keysDown } = await refreshCertForUeiDetailed(queue[i]);
    if (c === null) failed++;
    else if (!c.found) noCert++;
    else certified++;
    // CIRCUIT BREAKER: every SAM key is rate-limited/rejected. Each further call would try every key
    // again and fail the same way, burning the SHARED quota customers' lookup_sam_entity calls need
    // (2026-11-22: ~36 calls/run kept hammering SAM after the first all-keys-429). Stop the batch.
    if (keysDown) {
      samUnavailable = true;
      console.error(`[recipient-certs] SAM keys unusable — stopping backfill after ${attempted} attempt(s)`);
      break;
    }
    if (i < queue.length - 1) await new Promise((r) => setTimeout(r, rateMs));
  }
  return { harvestedFromCache, attempted, certified, noCert, failed, budgetSpent, samUnavailable };
}
