/**
 * /awards contractor links that land on a DIFFERENT company's page (2026-12-15; P2 fix 2026-12-20).
 *
 * The /contractors/<slug> resolver maps a child registration's name-slug to the parent rollup
 * that contains it (resolveCanonicalSlug's child_match arm), and a rollup's rollup_name is
 * taken from ONE registration in the family — which can be a SIBLING company. So an award row
 * labelled "Accenture Federal Services LLC" links to a page titled "Novetta Solutions, LLC"
 * whose body never mentions Accenture, even though the award itself is on that page. Measured
 * live 2026-12-14: 2 of the 50 distinct contractor links on the /awards pages do this
 * (accenture-federal-services-llc -> novetta-solutions-llc, sureste-properties-inc ->
 * prime-metroline-holdings-inc).
 *
 * This module returns the slugs CONFIRMED to redirect to a contractor page named after a
 * different company, so /awards renders them as plain text: the label a customer sees never
 * navigates to a page that does not name that company.
 *
 * A cached `canonical-of` row is only a candidate redirect, not the route's final verdict:
 * `resolveContractor` (contractor-resolve.ts) serves the slug itself (200, no redirect) when
 * the slug has its own rollup, when a single-registration hit fails `confirmedFamilyOf`
 * (same-name DIFFERENT company or name-merge-only family, e.g. /contractors/language-line-llc
 * and /contractors/northrop-grumman-systems-corporation), or when the target rollup is not
 * serveable. We therefore run `resolveContractor` itself (cache-only, zero BigQuery) over at
 * most two batched KV `mget` calls:
 *   1. `canonical-of` for every unique slug — narrows to candidates pointing at a differently
 *      normalized company name (usually 0–5 slugs).
 *   2. For those candidates only, one batched `mget` for `rollup:by-slug:<slug>`,
 *      `recipient:by-slug:<slug>`, and `rollup:by-slug:<canonical>`, fed into
 *      `resolveContractor` (with `takeBudget: () => false`). Only slugs that actually resolve
 *      to `{ kind: 'redirect' }` for a differently normalized company are stripped.
 *
 * Legal-suffix variants of the same name (lockheed-martin-corporation ->
 * lockheed-martin-corp, both normalizing to "lockheed martin") are the SAME company and keep
 * their links. A cold key (null — the resolver never answered) or a KV error fails OPEN: the
 * link stays, matching today's behavior, because "unknown" is not "confirmed wrong company".
 */
import { kv } from '@vercel/kv';
import { DATA_VERSION, type BqResultState } from '@/lib/bigquery/cache';
import {
  normalizeCompanyName,
  recipientSlug,
  seoCacheKeys,
  type RecipientProfile,
  type RollupProfile,
} from '@/lib/bigquery/recipients';
import { resolveContractor, type ContractorResolveDeps } from '@/lib/seo/contractor-resolve';

/** The row shape resolveCanonicalSlug caches under seoCacheKeys.canonicalOf(slug). */
interface CanonicalRow {
  requested_slug: string;
  canonical_slug: string;
}

function kvKey(cacheKey: string): string {
  return `bq:${DATA_VERSION}:${cacheKey}`;
}

function firstRow<T>(value: unknown): T | null {
  if (!Array.isArray(value) || value.length === 0) return null;
  const row = value[0];
  return row && typeof row === 'object' ? (row as T) : null;
}

/** A cached [] is the resolver's confirmed "no redirect"; null is a cold key. */
function firstCanonical(value: unknown): string | null {
  const row = firstRow<Partial<CanonicalRow>>(value);
  const canonical =
    row && typeof row.canonical_slug === 'string' && row.canonical_slug.trim() !== ''
      ? row.canonical_slug
      : null;
  return canonical;
}

function stateOf(value: unknown): BqResultState {
  if (Array.isArray(value)) return value.length > 0 ? 'hit' : 'empty';
  return 'unavailable';
}

/** Mirrors getRollupOrSingleBySlug's single-UEI synthesis for confirmedFamilyOf(). */
function toSingleRollup(slug: string, row: Partial<RecipientProfile>): RollupProfile | null {
  if (typeof row.recipient_uei !== 'string' || row.recipient_uei.trim() === '') return null;
  const canonicalSlug =
    typeof row.recipient_name === 'string' && row.recipient_name.trim() !== ''
      ? recipientSlug(row.recipient_name)
      : slug;
  return {
    rollup_uei: row.recipient_uei,
    rollup_name: row.recipient_name ?? slug,
    canonical_slug: canonicalSlug,
    child_ueis: [row.recipient_uei],
    child_count: 1,
    single: { parent_uei: row.parent_uei ?? null },
  } as RollupProfile;
}

/**
 * The subset of `slugs` CONFIRMED to 308 to a contractor page named after a DIFFERENT
 * company. /awards renders these as plain text instead of a link.
 *
 * Cost: 1 batched KV `mget` over unique slugs, plus at most 1 second batched `mget` when
 * candidates exist. No BigQuery, no per-slug reads.
 */
export async function wrongCompanyContractorSlugs(
  slugs: Array<string | null | undefined>,
): Promise<Set<string>> {
  const unique = [...new Set(slugs.filter((s): s is string => !!s))];
  const out = new Set<string>();
  if (unique.length === 0) return out;

  try {
    const cache = new Map<string, unknown>();

    // Pass 1: batched canonical-of read across all unique slugs.
    const canonicalKeys = unique.map((slug) => kvKey(seoCacheKeys.canonicalOf(slug)));
    const canonicalValues = await kv.mget<unknown[]>(...canonicalKeys);
    canonicalKeys.forEach((k, i) => cache.set(k, canonicalValues[i] ?? null));

    const candidates: Array<{ slug: string; canonical: string }> = [];
    unique.forEach((slug, i) => {
      const canonical = firstCanonical(canonicalValues[i]);
      // No cached redirect, or it resolves to this same slug: keep the link.
      if (!canonical || canonical === slug) return;
      // Legal-suffix variants of the same name are the same company. Keep the link.
      if (normalizeCompanyName(canonical) === normalizeCompanyName(slug)) return;
      candidates.push({ slug, canonical });
    });

    if (candidates.length === 0) return out;

    // Pass 2: for candidate redirects only, batch-read the exact keys resolveContractor uses
    // (own rollup, own single-UEI recipient, target family rollup) and ask resolveContractor
    // itself whether the route actually redirects.
    const detailKeySet = new Set<string>();
    for (const { slug, canonical } of candidates) {
      detailKeySet.add(kvKey(seoCacheKeys.rollupBySlug(slug)));
      detailKeySet.add(kvKey(seoCacheKeys.recipientBySlug(slug)));
      detailKeySet.add(kvKey(seoCacheKeys.rollupBySlug(canonical)));
    }
    const detailKeys = [...detailKeySet];
    const detailValues = await kv.mget<unknown[]>(...detailKeys);
    detailKeys.forEach((k, i) => cache.set(k, detailValues[i] ?? null));

    const deps: ContractorResolveDeps = {
      rollupOrSingle: async (s) => {
        const rollup = firstRow<RollupProfile>(cache.get(kvKey(seoCacheKeys.rollupBySlug(s))));
        if (rollup) return rollup;
        const recipient = firstRow<Partial<RecipientProfile>>(
          cache.get(kvKey(seoCacheKeys.recipientBySlug(s))),
        );
        return recipient ? toSingleRollup(s, recipient) : null;
      },
      canonicalOf: async (s) => {
        const canonical = firstCanonical(cache.get(kvKey(seoCacheKeys.canonicalOf(s))));
        return canonical && canonical !== s ? canonical : null;
      },
      serveable: async (canonical) => {
        if (!canonical) return null;
        const target = firstRow<RollupProfile>(
          cache.get(kvKey(seoCacheKeys.rollupBySlug(canonical))),
        );
        return target ? canonical : null;
      },
      family: async (canonical) => {
        const target = firstRow<RollupProfile>(
          cache.get(kvKey(seoCacheKeys.rollupBySlug(canonical))),
        );
        return target && Array.isArray(target.child_ueis) ? target : null;
      },
      state: (key, s) => {
        const cacheKey =
          key === 'rollup'
            ? seoCacheKeys.rollupBySlug(s)
            : key === 'recipient'
              ? seoCacheKeys.recipientBySlug(s)
              : seoCacheKeys.canonicalOf(s);
        return stateOf(cache.get(kvKey(cacheKey)));
      },
      takeBudget: async () => false,
      recordWarmMiss: async () => {},
    };

    for (const { slug } of candidates) {
      const resolution = await resolveContractor(slug, deps);
      if (
        resolution.kind === 'redirect' &&
        resolution.slug !== slug &&
        normalizeCompanyName(resolution.slug) !== normalizeCompanyName(slug)
      ) {
        out.add(slug);
      }
    }
  } catch (err) {
    // Fail OPEN: link on a KV error. An unverified link is today's behavior; unlinking
    // valid contractors because the cache is unreadable would be a silent regression.
    console.warn(
      '[contractor-wrong-company-links] KV mget failed; linking all contractor names:',
      err instanceof Error ? err.message : err,
    );
  }

  return out;
}
