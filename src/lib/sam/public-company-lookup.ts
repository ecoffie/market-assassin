/**
 * Company lookup for GET /api/public/company-lookup: input checks and the public shape of a record.
 *
 * Reads Mindy's stored SAM.gov copy only. Nothing here, or anything it imports, may reach api.sam.gov
 * (enforced by the route's test). Contacts are never copied into the answer.
 */
import {
  lookupLocalEntitiesByCage,
  lookupLocalEntityByUEI,
  rankedNameFilters,
  searchLocalEntitiesByNameRanked,
  type LocalEntityHit,
  type LocalEntitySearch,
} from './entity-local-fallback';

export const MAX_COMPANIES = 25;
const DEFAULT_COMPANIES = 10;

export interface CompanyQuery { by: 'cage' | 'uei' | 'name'; value: string; state?: string; limit: number }

export interface PublicCertification {
  name: string;
  /** Present only when SAM.gov lists it as certified by SBA. Absent = the company's own statement, or not known. */
  sba_certified?: true;
  /** Last day SAM.gov gives for it, when it gives one. */
  expires?: string;
}

export interface PublicCompany {
  uei: string;
  cage: string | null;
  name: string;
  dba: string | null;
  city: string | null;
  state: string | null;
  country: string | null;
  status: string;
  expires: string | null;
  naics: string[];
  certifications: PublicCertification[];
  as_of: string | null;
}

export type CompanyLookup =
  | { status: 'found'; companies: PublicCompany[]; truncated: boolean }
  | { status: 'not_found' }
  | { status: 'unavailable' };

export function parseCompanyQuery(params: URLSearchParams): { ok: true; query: CompanyQuery } | { ok: false; error: string } {
  const bad = (error: string) => ({ ok: false as const, error });
  for (const k of ['cage', 'uei', 'name', 'state', 'limit']) {
    if (params.getAll(k).length > 1) return bad(`Send ${k} once.`);
  }
  const given = (['cage', 'uei', 'name'] as const).filter((k) => params.get(k)?.trim());
  if (given.length !== 1) return bad('Send exactly one of cage, uei or name.');
  const by = given[0];
  let value = params.get(by)!.trim();

  if (by === 'name') {
    if (value.length > 120) return bad('name can be at most 120 characters.');
    if (!rankedNameFilters(value)) return bad('name needs at least 2 letters or numbers.');
  } else {
    value = value.toUpperCase();
    if (by === 'cage' && !/^[A-Z0-9]{5}$/.test(value)) return bad('A CAGE code is 5 letters and numbers.');
    if (by === 'uei' && !/^[A-Z0-9]{12}$/.test(value)) return bad('A UEI is 12 letters and numbers.');
  }

  const state = params.get('state')?.trim().toUpperCase();
  if (state && !/^[A-Z]{2}$/.test(state)) return bad('state is a two-letter code, such as FL.');

  const rawLimit = params.get('limit')?.trim();
  const limit = rawLimit ? Number(rawLimit) : DEFAULT_COMPANIES;
  if (!Number.isInteger(limit) || limit < 1 || limit > MAX_COMPANIES) return bad(`limit is a whole number from 1 to ${MAX_COMPANIES}.`);

  return { ok: true, query: { by, value, limit, ...(state ? { state } : {}) } };
}

/**
 * Only certifications the stored copy supports today. One it is silent on, contradicts itself about, or whose last
 * day has passed is LEFT OUT: the company may hold it or have renewed it, and we cannot say "no".
 */
export function publicCertifications(entity: LocalEntityHit['entity'], today: string): PublicCertification[] {
  const out: PublicCertification[] = [];
  for (const r of entity.certificationStatus ?? []) {
    if (r.status !== 'active' || (r.exit_date && r.exit_date < today)) continue;
    // WOSB can be the company's own statement in SAM.gov, so it is never labelled SBA-certified here. The others
    // exist only as SBA certifications, and a bare label can outlive one that has ended: without the SAM.gov record
    // behind it (sam_codes) we do not know, so it is left out.
    const ownStatement = r.program === 'WOSB';
    if (!ownStatement && !r.sam_codes.length) continue;
    out.push({
      name: r.program,
      ...(ownStatement ? {} : { sba_certified: true as const }),
      ...(r.exit_date ? { expires: r.exit_date } : {}),
    });
  }
  for (const name of ['SDVOSB', 'VOSB']) if (entity.businessTypes?.includes(name)) out.push({ name });
  return out;
}

export function toPublicCompany({ entity: e, dataAsOf }: LocalEntityHit, today = new Date().toISOString().slice(0, 10)): PublicCompany {
  const naics = [...(e.naicsList ?? [])].sort((a, b) => Number(b.isPrimary) - Number(a.isPrimary)).map((n) => n.naicsCode);
  return {
    uei: e.ueiSAM,
    cage: e.cageCode || null,
    name: e.legalBusinessName,
    dba: e.dbaName || null,
    city: e.physicalAddress?.city || null,
    state: e.physicalAddress?.stateOrProvince || null,
    country: e.physicalAddress?.countryCode || null,
    status: e.registrationStatus, // already derived from the expiry date (deriveRegistrationStatus)
    expires: e.registrationExpirationDate || null,
    naics: Array.from(new Set(naics)),
    certifications: publicCertifications(e, today),
    as_of: dataAsOf ?? null,
  };
}

const UEI_TIMEOUT_MS = 9_000;

/** The shared UEI reader has no time limit of its own; a read that hangs is a failed read. */
async function ueiWithTimeout(uei: string): Promise<Awaited<ReturnType<typeof lookupLocalEntityByUEI>>> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<{ status: 'unavailable'; detail: string }>((done) => {
    timer = setTimeout(() => done({ status: 'unavailable', detail: 'timed out' }), UEI_TIMEOUT_MS);
  });
  try {
    return await Promise.race([lookupLocalEntityByUEI(uei), late]);
  } finally {
    clearTimeout(timer);
  }
}

export async function lookupCompanies(q: CompanyQuery): Promise<CompanyLookup> {
  let r: LocalEntitySearch;
  if (q.by === 'name') r = await searchLocalEntitiesByNameRanked(q.value, q.limit, q.state);
  else if (q.by === 'cage') r = await lookupLocalEntitiesByCage(q.value);
  else {
    const one = await ueiWithTimeout(q.value);
    r = one.status === 'found' ? { status: 'found', hits: [one.hit], truncated: false } : one;
  }
  if (r.status === 'unavailable') return { status: 'unavailable' };
  if (r.status === 'absent') return { status: 'not_found' };

  // The name search applies state in the database; a code matches at most a couple of rows, so filter those here.
  const hits = q.state && q.by !== 'name'
    ? r.hits.filter((h) => h.entity.physicalAddress?.stateOrProvince?.toUpperCase() === q.state)
    : r.hits;
  if (!hits.length) return { status: 'not_found' };
  return {
    status: 'found',
    companies: hits.slice(0, q.limit).map((h) => toPublicCompany(h)),
    truncated: r.truncated || hits.length > q.limit,
  };
}
