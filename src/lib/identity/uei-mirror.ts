/**
 * The production MirrorReader for resolveUei: our sam_entities mirror only (cache-first, CLAUDE.md rule 6), never a
 * live SAM call. Shared by the paying-customer dry run (scripts/resolve-customer-ueis.ts) and the app's
 * "is this your company?" flow (Agent 2), so there is one matcher.
 */
import { lookupLocalEntitiesByName, lookupLocalEntitiesByWebsite, type LocalEntityHit } from '@/lib/sam/entity-local-fallback';
import { resolveUei, type CompanyIdentityInput, type MirrorEntity, type MirrorLookup, type MirrorReader, type UeiResolution } from './uei-name-resolve';

/** lookupLocalEntitiesByName's own maximum: a full page means the list may be incomplete (never EXACT). */
export const MIRROR_LOOKUP_CAP = 25;

export function toMirrorEntity(h: LocalEntityHit): MirrorEntity {
  const e = h.entity as unknown as {
    ueiSAM: string; legalBusinessName: string; dbaName?: string; registrationStatus?: string; registrationExpirationDate?: string;
    entityUrl?: string; physicalAddress?: { city?: string; stateOrProvince?: string }; pointsOfContact?: Array<{ email?: string }>;
  };
  return {
    uei: e.ueiSAM,
    legalBusinessName: e.legalBusinessName,
    dbaName: e.dbaName,
    city: e.physicalAddress?.city,
    state: e.physicalAddress?.stateOrProvince,
    registrationStatus: e.registrationStatus ?? null,
    registrationExpiry: e.registrationExpirationDate ?? null,
    entityUrl: e.entityUrl,
    pocEmails: (e.pointsOfContact ?? []).map((p) => String(p.email ?? '')).filter(Boolean),
    asOf: h.asOf,
  };
}

const wrap = (r: Awaited<ReturnType<typeof lookupLocalEntitiesByName>>): MirrorLookup =>
  r.status === 'found' ? { status: 'found', hits: r.hits.map(toMirrorEntity), truncated: r.hits.length >= MIRROR_LOOKUP_CAP } : r;

export const samMirrorReader: MirrorReader = {
  byName: async (name) => wrap(await lookupLocalEntitiesByName(name, MIRROR_LOOKUP_CAP)),
  byWebsite: async (domain) => wrap(await lookupLocalEntitiesByWebsite(domain, MIRROR_LOOKUP_CAP)),
};

/** The one shared entry point: resolve a company's UEI from name / domain / website / state against the mirror. */
export function resolveCompanyUei(input: CompanyIdentityInput): Promise<UeiResolution> {
  return resolveUei(input, samMirrorReader);
}
