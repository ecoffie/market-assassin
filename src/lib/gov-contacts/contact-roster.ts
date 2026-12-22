/**
 * Federal buying-office contact roster — the moat query, factored into a shared lib
 * so both the in-app /api/app/federal-contacts route and the MCP tool can produce the
 * SAME office-anchored named-people roster.
 *
 * The insight (Eric, Jun 2026): every DoD POC in federal_contacts is tagged
 * "DEPT OF DEFENSE", so filtering by a sub-agency (a USACE district, DARPA, MDA)
 * collapses to the whole department and shows the WRONG people (@dla.mil under DARPA).
 * The solicitation_number's 6-char DoDAAC prefix identifies the REAL office, so we
 * anchor on that (explicit DoDAAC, or the sub-agency's DoDAAC codes) and skip the broad
 * department filter. Overseas offices are dropped (a US small business won't bid them).
 *
 * Pure data access (Supabase read only, no LLM). Helpers below are a faithful lift of
 * the route-local versions; keep them in sync if the route's evolve.
 */
import { createClient } from '@supabase/supabase-js';
import { decodeDodaac } from '@/lib/gov-contacts/dodaac';
import { normalizeOfficeName } from '@/lib/gov-contacts/office-name';
import { deriveSubAgencyEvidence } from '@/lib/gov-contacts/derive-subagency';
import { loadDodaacNames, dodaacCodesForAgency } from '@/lib/gov-contacts/dodaac-directory';
import { osbpContactForAgency } from '@/lib/utils/command-info';
import { isValidDodaac } from '@/lib/gov-contacts/agency-key';
import { withOfficePrefix, dodaacPrefixOrExpr, officePrefixOrExpr, isValidOfficeCode } from '@/lib/gov-contacts/dodaac-prefix';
import { agencySearchTargets } from '@/lib/gov-contacts/agency-search';
import { isUsableContactCard, placeholderNameFilter, displayContactName } from '@/lib/gov-contacts/contact-quality';
import { governmentBuyersOnly } from '@/lib/gov-contacts/contact-kind';
import {
  applyExcludeMoDomains,
  buyerTypePriority,
  classifyDoeBuyerAffiliation,
  type DoeBuyerType,
} from '@/lib/gov-contacts/mo-contractor';

// ── Lifted route-local classifiers (faithful copies of federal-contacts/route.ts) ──
const FOREIGN_OFFICE_RE = /\b(yokosuka|okinawa|guam|sasebo|atsugi|japan|korea|seoul|osan|kunsan|europe|german|ramstein|kaiserslautern|italy|aviano|naples|sigonella|spain|rota|uk\b|united kingdom|england|raf\b|bahrain|qatar|kuwait|djibouti|far east|pacific command|africa command|european command|central command|overseas|apo\b|fpo\b)\b/i;
const REAL_ROLE_RE = /(contracting officer|contract specialist|contracting specialist|program manager|program analyst|specialist|director|administrator|procurement|small business|osbp|chief|officer|analyst|manager|coordinator|liaison|buyer)/i;
const US_STATES = /\b(AL|AK|AZ|AR|CA|CO|CT|DE|FL|GA|HI|ID|IL|IN|IA|KS|KY|LA|ME|MD|MA|MI|MN|MS|MO|MT|NE|NV|NH|NJ|NM|NY|NC|ND|OH|OK|OR|PA|RI|SC|SD|TN|TX|UT|VT|VA|WA|WV|WI|WY|DC)\b/;
const OFFICE_WORDS = /\b(contracting|contract|acquisition|procurement|contr|cons|squadron|battalion|command|center|division|directorate|office|agency|activity|wing|installation|depot|arsenal|naval|army|air force|marine|garrison|district|region|logistics|systems|naysup|navsup|navfac|usace|dla|gsa|fisc|mcma)\b/i;
const JUNK_TITLE_RE = /^(mr|mrs|ms|miss|dr|none|n\/a|na|gm|khan|rector|head of organization|business poc|government business poc|electronic business poc)\.?$/i;
const OFFICE_ACRONYMS: Array<[RegExp, string]> = [
  [/\bUSPFO\b/i, 'US Property & Fiscal Office (National Guard)'],
  [/\bNAVSUP\s+FLT\s+LOG\s+CTR\b/i, 'Naval Supply Fleet Logistics Center'],
  [/\bNAVSUP\b/i, 'Naval Supply Systems Command'],
  [/\bNAVFACSYSCOM\b/i, 'Naval Facilities Engineering Command'],
  [/\bNAVFAC\b/i, 'Naval Facilities Engineering Command'],
  [/\bNAVSEA\b/i, 'Naval Sea Systems Command'],
  [/\bNAVAIR\b/i, 'Naval Air Systems Command'],
  [/\bNSWC\b/i, 'Naval Surface Warfare Center'],
  [/\bNUWC\b/i, 'Naval Undersea Warfare Center'],
  [/\bDITCO\b/i, 'Defense Information Technology Contracting Org'],
  [/\bDISA\b/i, 'Defense Information Systems Agency'],
  [/\bDLA\b/i, 'Defense Logistics Agency'],
  [/\bUSACE\b/i, 'US Army Corps of Engineers'],
  [/\bACC\b/i, 'Army Contracting Command'],
  [/\bMICC\b/i, 'Mission & Installation Contracting Command'],
  [/\bACA\b/i, 'Army Contracting Agency'],
  [/\bAFLCMC\b/i, 'Air Force Life Cycle Management Center'],
  [/\bAFICA\b/i, 'Air Force Installation Contracting Agency'],
  [/\bSPAWAR\b/i, 'Space & Naval Warfare Systems Command'],
  [/\bFISC\b/i, 'Fleet & Industrial Supply Center'],
];
function expandOfficeAcronyms(s: string): string {
  let out = s;
  for (const [re, full] of OFFICE_ACRONYMS) {
    if (re.test(out)) { out = out.replace(re, full); break; }
  }
  return out;
}
function cleanRawOffice(raw: string): string | null {
  const s = raw.trim().replace(/,\s*$/, '');
  if (s.length < 3) return null;
  if (FOREIGN_OFFICE_RE.test(s)) return null;
  if (OFFICE_WORDS.test(s)) return expandOfficeAcronyms(s);
  if (/,/.test(s) && !US_STATES.test(s)) return null;
  if (/,\s*[A-Z]{2}$/.test(s) && !OFFICE_WORDS.test(s)) return null;
  if (!/\s/.test(s) && s === s.toUpperCase()) return null;
  return expandOfficeAcronyms(s);
}
function classifyRole(t: string): string | null {
  if (/contracting officer|\bKO\b|\bACO\b|\bPCO\b/i.test(t)) return 'Contracting Officer';
  if (/small business|osbp|sblo|sadbu|disadvantaged business/i.test(t)) return 'Small Business';
  if (/contract specialist|contracting specialist|procurement|buyer|purchasing/i.test(t)) return 'Contract Specialist';
  if (/program (manager|analyst|director|lead)|\bPM\b|\bCOR\b|technical|engineer/i.test(t)) return 'Program / Technical';
  if (/director|chief|administrator|head/i.test(t)) return 'Leadership';
  return null;
}
// Fallback label from the DB `role_category` column when the TITLE didn't yield a specific role
// (FM-07, Eric/QA 2026-07-28). SAM POC titles are often just "Primary/Secondary Contact", so classifyRole
// returns null — but the row's role_category (e.g. "contracting") is real signal we were DISCARDING,
// leaving role_category_label null on every record. Map it to a human label so the field is never
// needlessly empty. Coarse ("Contracting") but honest — better than null when the record IS a buyer POC.
function roleCategoryLabel(cat: string | null | undefined): string | null {
  const c = (cat || '').toLowerCase().trim();
  if (!c) return null;
  if (c.includes('contract')) return 'Contracting';
  if (c.includes('small business') || c.includes('osbp') || c.includes('sblo')) return 'Small Business';
  if (c.includes('program') || c.includes('technical')) return 'Program / Technical';
  return c[0].toUpperCase() + c.slice(1);
}
// Map a caller/LLM role query ("contracting_officer", "small business", "CO") to a
// canonical title bucket, or null if it maps to none. The DB `role_category` column is
// a uniform coarse ingest tag ("contracting") — useless for filtering — so role
// filtering happens IN MEMORY against the title-derived bucket (classifyRole) instead.
export function roleQueryToBucket(role: string): string | null {
  const q = role.replace(/[_-]+/g, ' ').trim();
  if (!q) return null;
  // Bare acronyms the title-classifier's word-boundary regexes won't catch on their own.
  if (/^(co|ko|pco|aco)$/i.test(q)) return 'Contracting Officer';
  if (/^cs$/i.test(q)) return 'Contract Specialist';
  if (/^(osbp|sblo|sadbu)$/i.test(q)) return 'Small Business';
  return classifyRole(q);
}
function normalizeTitle(title: string | null): { role: string | null; pocLabel: string | null; roleCategory: string | null } {
  const t = (title || '').trim();
  if (!t) return { role: null, pocLabel: null, roleCategory: null };
  const pocMatch = /^(primary|secondary)\s+contact$/i.exec(t);
  if (pocMatch) return { role: null, pocLabel: pocMatch[1][0].toUpperCase() + pocMatch[1].slice(1).toLowerCase(), roleCategory: null };
  if (JUNK_TITLE_RE.test(t)) return { role: null, pocLabel: null, roleCategory: null };
  if (REAL_ROLE_RE.test(t)) return { role: t, pocLabel: null, roleCategory: classifyRole(t) };
  const role = t.length <= 60 ? t : null;
  return { role, pocLabel: null, roleCategory: role ? classifyRole(role) : null };
}
// Civilian bureaus / sub-agencies. federal_contacts tags civilian people at the
// parent-department level in `department_ind_agency` ("Department of Agriculture")
// AND — for a subset of rows — the specific bureau in `sub_tier` ("FOREST
// SERVICE"). So each bureau maps to TWO keywords:
//   dept    — matches department_ind_agency (the anchor; always resolves a roster)
//   subTier — matches sub_tier to NARROW to that bureau (undefined = no narrow)
// The query narrows on sub_tier when present, and FALLS BACK to the department
// roster if the narrow finds nothing (many rows have a null sub_tier), so a
// bureau query is never empty. (DoD components anchor earlier via their DoDAAC.)
const BUREAU_MAP: Array<[RegExp, string, string?]> = [
  // DoD components. Measured 2026-07-17: "DEFENSE LOGISTICS AGENCY" is the SINGLE
  // LARGEST sub_tier in federal_contacts (7,890 rows) — but the acronym everyone
  // actually types found only 52, because "DLA" appears nowhere in that text. A 152x
  // miss that never errored: it resolved, searched, and returned almost nothing.
  // (Army/Navy/Air Force need no alias — those words ARE in their sub_tier text, so
  // the sub_tier ILIKE from #230 already finds them.)
  [/\bdla\b|defense logistics/i, 'Defense', 'defense logistics'],
  // USDA (sub_tier confirmed populated: FOREST SERVICE, AGRICULTURAL RESEARCH SERVICE, …)
  [/forest service|\busfs\b/i, 'Agriculture', 'forest service'],
  [/natural resources conservation|\bnrcs\b/i, 'Agriculture', 'natural resources conservation'],
  [/farm service|\bfsa\b|farm production/i, 'Agriculture', 'farm'],
  [/\baphis\b|animal and plant/i, 'Agriculture', 'animal and plant'],
  [/agricultural research|\bars\b/i, 'Agriculture', 'agricultural research'],
  [/agricultural marketing|\bams\b/i, 'Agriculture', 'agricultural marketing'],
  [/food and nutrition|\bfns\b/i, 'Agriculture', 'food and nutrition'],
  [/rural development/i, 'Agriculture', 'rural'],
  [/food safety|\bfsis\b/i, 'Agriculture', 'food safety'],
  // Treasury
  [/internal revenue|\birs\b/i, 'Treasury', 'internal revenue'],
  [/comptroller of the currency|\bocc\b/i, 'Treasury', 'comptroller'],
  [/\bfincen\b|financial crimes/i, 'Treasury', 'financial crimes'],
  [/\bttb\b|alcohol and tobacco tax/i, 'Treasury', 'alcohol and tobacco'],
  [/\bmint\b/i, 'Treasury', 'mint'],
  [/bureau of engraving/i, 'Treasury', 'engraving'],
  [/fiscal service/i, 'Treasury', 'fiscal'],
  // Justice
  [/\bfbi\b|federal bureau of investigation/i, 'Justice', 'investigation'],
  [/\bdea\b|drug enforcement/i, 'Justice', 'drug enforcement'],
  [/\batf\b|alcohol.*tobacco.*firearms/i, 'Justice', 'firearms'],
  [/marshals/i, 'Justice', 'marshals'],
  [/bureau of prisons|\bbop\b/i, 'Justice', 'prisons'],
  // Homeland Security
  [/\bfema\b|emergency management/i, 'Homeland Security', 'emergency management'],
  [/\btsa\b|transportation security/i, 'Homeland Security', 'transportation security'],
  [/customs and border|\bcbp\b/i, 'Homeland Security', 'customs and border'],
  [/immigration and customs|\bice\b/i, 'Homeland Security', 'immigration and customs'],
  [/coast guard|\buscg\b/i, 'Homeland Security', 'coast guard'],
  [/secret service/i, 'Homeland Security', 'secret service'],
  [/\bcisa\b|cybersecurity and infrastructure/i, 'Homeland Security', 'cybersecurity'],
  [/citizenship and immigration|\buscis\b/i, 'Homeland Security', 'citizenship'],
  // Interior
  [/national park|\bnps\b/i, 'Interior', 'national park'],
  [/bureau of land management|\bblm\b/i, 'Interior', 'land management'],
  [/geological survey|\busgs\b/i, 'Interior', 'geological'],
  [/fish and wildlife|\bfws\b/i, 'Interior', 'fish and wildlife'],
  [/bureau of reclamation/i, 'Interior', 'reclamation'],
  [/indian affairs|\bbia\b/i, 'Interior', 'indian affairs'],
  // Health & Human Services
  [/\bcdc\b|disease control/i, 'Health', 'disease control'],
  [/\bfda\b|food and drug/i, 'Health', 'food and drug'],
  [/\bnih\b|national institutes of health/i, 'Health', 'national institutes of health'],
  [/\bcms\b|medicare|medicaid services/i, 'Health', 'medicare'],
  [/indian health|\bihs\b/i, 'Health', 'indian health'],
  // Transportation
  [/\bfaa\b|federal aviation/i, 'Transportation', 'aviation'],
  [/federal highway|\bfhwa\b/i, 'Transportation', 'highway'],
  [/federal railroad|\bfra\b/i, 'Transportation', 'railroad'],
  [/maritime administration|\bmarad\b/i, 'Transportation', 'maritime'],
  [/federal transit|\bfta\b/i, 'Transportation', 'transit'],
  // Commerce
  [/\bnoaa\b|oceanic and atmospheric/i, 'Commerce', 'oceanic'],
  [/census bureau/i, 'Commerce', 'census'],
  [/patent and trademark|\buspto\b/i, 'Commerce', 'patent'],
  [/\bnist\b|standards and technology/i, 'Commerce', 'standards and technology'],
  // Energy
  [/\bnnsa\b|nuclear security/i, 'Energy', 'nuclear'],
  [/\bferc\b|energy regulatory/i, 'Energy', 'energy regulatory'],
  // EPA is its OWN department (not under Energy) — anchor on its own name, no narrow.
  [/\bepa\b|environmental protection/i, 'Environmental Protection'],
  // Labor
  [/\bosha\b|occupational safety/i, 'Labor', 'occupational safety'],
  [/bureau of labor statistics|\bbls\b/i, 'Labor', 'labor statistics'],
  // Veterans Affairs
  [/veterans health|\bvha\b/i, 'Veterans', 'veterans health'],
  [/veterans benefits|\bvba\b/i, 'Veterans', 'veterans benefits'],
];

// Parent-department acronyms → department_ind_agency keyword. No sub_tier narrow:
// these are the whole department, so they return the full roster like the spelled-out name.
const DEPARTMENT_ACRONYMS: Array<[RegExp, string]> = [
  [/\busda\b/i, 'Agriculture'],
  [/\bdhs\b/i, 'Homeland Security'],
  [/\bdod\b|\bd\.o\.d\.?\b/i, 'Defense'],
  [/\bdoj\b/i, 'Justice'],
  [/\bhhs\b/i, 'Health'],
  [/\bdot\b/i, 'Transportation'],
  [/\bdoe\b/i, 'Energy'],
  [/\bhud\b/i, 'Housing'],
  [/\bdoi\b/i, 'Interior'],
  [/\bva\b/i, 'Veterans'],
  // Standalone agencies — their own department_ind_agency, sub_tier null or self-
  // referential, so there is no bureau to narrow to. Measured 2026-07-17: the acronym
  // found 18 contacts, the real name 1,094 (GSA) and 981 (NASA) — 61x and 55x misses.
  [/\bgsa\b/i, 'General Services'],
  [/\bnasa\b/i, 'Aeronautics'],
];

/** Resolve an agency/bureau name to its parent-department keyword + optional sub_tier narrow keyword. */
export function resolveAgency(name: string): { deptKeyword: string; subTier?: string } {
  for (const [re, dept, subTier] of BUREAU_MAP) {
    if (re.test(name)) return { deptKeyword: dept, subTier };
  }
  for (const [re, dept] of DEPARTMENT_ACRONYMS) {
    if (re.test(name)) return { deptKeyword: dept };
  }
  // No known bureau alias — strip filler words and match department_ind_agency directly.
  const deptKeyword = name
    .replace(/\b(department|dept|of|the|agency|administration|us|u\.s\.|,)\b/gi, ' ')
    .replace(/\s{2,}/g, ' ')
    .trim();
  return { deptKeyword };
}

/** Back-compat: the parent-department keyword only. */
export function subAgencyToParent(name: string): string {
  return resolveAgency(name).deptKeyword;
}

export interface FederalContact {
  contact_fullname: string | null;
  contact_title: string | null;
  contact_email: string | null;
  contact_phone: string | null;
  department_ind_agency: string | null;
  role: string | null;
  role_category_label: string | null; // classified bucket (Contracting Officer, Small Business, …)
  poc_label: string | null;
  sub_agency: string | null;
  /** How sub_agency was derived. Email-only or a prefix/email conflict is uncertain. */
  sub_agency_evidence?: 'solicitation_prefix' | 'email_domain' | 'both_agree' | 'conflict' | 'none';
  sub_agency_uncertain?: boolean;
  derived_office: string | null;
  dodaac: string | null;
  /**
   * The contracting office's 6-char code from the solicitation-number prefix: a DoDAAC, or a civilian
   * office code (VA NCO 8 = 36C248) ONLY when that code is in the office directory — never guessed.
   */
  office_code: string | null;
  is_osbp?: boolean;
  director_verified?: string | null;
  /** OSBP rows only: "YYYY-MM" when the mailbox was seen on an official page; null = unverified. */
  email_verified?: string | null;
  /** The SAM notice this person was listed on as POC (row provenance); null = not stated. */
  notice_solicitation_number?: string | null;
  /** That notice's posted date (YYYY-MM-DD); null = not stated. */
  notice_posted_date?: string | null;
  /** 'federal_government' for federal agency staff; 'mo_contractor' for contractor-operated (M&O lab) purchasing offices; 'unknown' for shared DOE site domains without corroborating federal/contractor metadata. */
  buyer_type?: DoeBuyerType;
  /** Plain-words note when the contact works for an M&O prime contractor facility or an unverified shared DOE site domain. */
  buyer_type_note?: string;
}

export interface ContactRosterInput {
  agency?: string;
  dodaac?: string;
  office?: string;
  role?: string;
  search?: string;
  /**
   * Explicit contracting-office codes (PIID / solicitation-number prefixes, civilian or DoD) — the most
   * precise anchor: the people who post this office's solicitations. Takes precedence over agency/dodaac.
   */
  officeCodes?: string[];
  limit?: number;
  /** Prepend the agency's OSBP small-business contact (default true when agency given). */
  includeOsbp?: boolean;
}

export interface ContactRosterResult {
  contacts: FederalContact[];
  anchor: 'office-code' | 'dodaac' | 'agency-dodaac' | 'department' | 'search' | 'none';
  total: number;
  emailableCount: number;
  /** Returned contacts belonging to contractor-operated (M&O / national-lab) purchasing offices rather than federal staff. */
  moContractorCount?: number;
  degraded: boolean;
  trace: string[];
}

export async function queryFederalContacts(input: ContactRosterInput): Promise<ContactRosterResult> {
  const trace: string[] = [];
  // Local federal_contacts table (not an external API), so a larger default is
  // free. The .slice(0, limit) below enforces this same cap after the OSBP
  // prepend + 4× over-fetch; `total` still reports the true matched count.
  const limit = Math.min(Math.max(input.limit ?? 50, 1), 200);
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!url || !key) {
    return { contacts: [], anchor: 'none', total: 0, emailableCount: 0, degraded: true, trace: ['supabase env missing'] };
  }
  const sb = createClient(url, key);

  const agency = (input.agency || '').trim();
  const office = (input.office || '').trim();
  const role = (input.role || '').trim();
  const search = (input.search || '').trim();
  const rawDodaac = (input.dodaac || '').trim();
  const validOffice = isValidOfficeCode(rawDodaac) ? rawDodaac.toUpperCase() : '';
  const validDodaac = isValidDodaac(validOffice) ? validOffice : '';

  // Resolve the agency ONCE: its DoD office codes (DoDAAC) and its civilian
  // parent-department keyword + optional sub_tier narrow keyword. Keep agency-name
  // resolution DoD-only (isValidDodaac) so civilian bureaus stay on department + sub_tier
  // rather than an arbitrary 60-code slice of dodaac_directory.
  const agencyDodaacCodes = agency && !validOffice
    ? (await dodaacCodesForAgency(agency)).filter(isValidDodaac).slice(0, 60)
    : [];
  const resolved = agency && !validOffice && agencyDodaacCodes.length === 0 ? resolveAgency(agency) : null;
  const officeExpr = officePrefixOrExpr(input.officeCodes ?? []);
  const explicitOffice = Boolean(validOffice || officeExpr);
  let anchor: ContactRosterResult['anchor'] = search ? 'search' : 'none';
  if (officeExpr) anchor = 'office-code';
  else if (validDodaac) anchor = 'dodaac';
  else if (validOffice) anchor = 'office-code';
  else if (agencyDodaacCodes.length > 0) anchor = 'agency-dodaac';
  else if (agency) anchor = 'department';

  const hadInvalidCode = (!!rawDodaac && !validOffice) || (!!input.officeCodes?.length && !officeExpr);
  if (hadInvalidCode && anchor === 'none' && !office) {
    return {
      contacts: [],
      anchor: 'none',
      total: 0,
      emailableCount: 0,
      degraded: false,
      trace: [rawDodaac ? `ignored invalid office code "${rawDodaac}"` : 'ignored invalid officeCodes'],
    };
  }

  // Build a fresh query each call so we can retry without sub_tier narrowing or fetch a supplemental federal-only slice.
  const buildQuery = (applySubTier: boolean, excludeMoDomains = false) => {
    let q = placeholderNameFilter(sb
      .from('federal_contacts')
      .select(
        'id, contact_fullname, contact_title, contact_email, contact_phone, department_ind_agency, office, sub_tier, role_category, solicitation_number, posted_date',
        { count: 'exact' },
      )
      // GOVERNMENT decision makers only — mirror the app route. federal_contacts
      // also holds ~82K private-entity registrant rows (a company/foreign-NGO name
      // in sub_tier, NO federal agency, and ZERO with an email). They leaked into
      // a bare text search here (name surnames + junk); the app route already
      // excludes them. A real POC always has a department.
      .not('department_ind_agency', 'is', null));
    // Government buyers ONLY — the authoritative contact_kind contract. Applied as its own
    // statement: nesting it inside the other wrappers exceeded TS's generic instantiation depth
    // on the Supabase builder type.
    q = governmentBuyersOnly(q);
    // Ghost-card guard: rows with a real email/agency whose contact_fullname is a SAM
    // placeholder. Excluded at the query by placeholderNameFilter so the roster's
    // `total`/`emailableCount` stay honest; isUsableContactCard below is the belt-and-braces.
    if (search) {
      // Mirror the app route's agency-aware search: name/title PLUS agency + the
      // sub_tier (bureau) column, so "forest" finds sub_tier "FOREST SERVICE" (the
      // real USDA Forest Service POCs), and acronyms resolve to their parent dept.
      const safe = search.replace(/[,()%]/g, ' ').trim();
      const parts = [
        `contact_fullname.ilike.%${safe}%`,
        `contact_title.ilike.%${safe}%`,
        `department_ind_agency.ilike.%${safe}%`,
        `sub_tier.ilike.%${safe}%`,
      ];
      const targets = agencySearchTargets(safe);
      for (const kw of targets.dept) parts.push(`department_ind_agency.ilike.%${kw}%`);
      for (const kw of targets.subTier) parts.push(`sub_tier.ilike.%${kw}%`);
      q = q.or(parts.join(','));
    }
    // Office/DoDAAC prefix via the shared, trigram-indexed predicate (dodaac-prefix.ts).
    if (officeExpr) {
      q = q.or(officeExpr);
    } else if (validOffice) {
      q = withOfficePrefix(q, validOffice);
    } else if (agencyDodaacCodes.length > 0) {
      q = q.or(dodaacPrefixOrExpr(agencyDodaacCodes));
    } else if (agency && resolved) {
      const kw = resolved.deptKeyword;
      q = kw.length >= 3 ? q.ilike('department_ind_agency', `%${kw}%`) : q.ilike('department_ind_agency', `%${agency}%`);
      // Narrow the department roster to the specific bureau (Forest Service, IRS…).
      if (applySubTier && resolved.subTier) q = q.ilike('sub_tier', `%${resolved.subTier}%`);
    }
    if (office && !validOffice) q = q.ilike('office', `%${office}%`);
    // NOTE: role is a SOFT filter applied in-memory below (the DB role_category column
    // is a uniform "contracting" tag; filtering on it here would zero-out every query).
    if (excludeMoDomains) q = applyExcludeMoDomains(q);
    return q.order('posted_date', { ascending: false, nullsFirst: false }).range(0, limit * 4 - 1);
  };

  const wantNarrow = anchor === 'department' && !!resolved?.subTier;
  let { data, error, count } = await buildQuery(wantNarrow);
  let narrowedToBureau = wantNarrow;
  // Many civilian rows carry a null sub_tier — if the narrow found nothing, fall
  // back to the full department roster rather than returning empty.
  if (!error && wantNarrow && (!data || data.length === 0)) {
    ({ data, error, count } = await buildQuery(false));
    narrowedToBureau = false;
    trace.push(`sub_tier narrow "${resolved!.subTier}" empty → department fallback`);
  }
  if (agency && !trace.length) {
    trace.push(narrowedToBureau
      ? `narrowed to bureau via sub_tier "${resolved!.subTier}"`
      : anchor === 'agency-dodaac' ? `anchored on ${agencyDodaacCodes.length} dodaac code(s)`
      : `department preview on "${resolved?.deptKeyword || agency}"`);
  }
  if (error) {
    return { contacts: [], anchor, total: 0, emailableCount: 0, degraded: true, trace: [...trace, `query error: ${error.message}`] };
  }

  const dodaacNames = await loadDodaacNames();
  const seen = new Set<string>();
  const mapRows = (rawRows: Array<Record<string, string | null>>): FederalContact[] => rawRows
    .filter((r) => {
      const hay = `${r.office || ''} ${r.sub_tier || ''} ${r.contact_email || ''}`;
      // Named DoDAAC = that office, including overseas. The foreign filter
      // exists to stop department-wide Navy lists filling with Yokosuka, not
      // to empty an office the caller asked for by code (N40084 NAVFAC Far East
      // carries the measured @state.gov Navy POCs).
      if (!explicitOffice && FOREIGN_OFFICE_RE.test(hay)) return false;
      // Belt-and-suspenders (see the query-level ILIKE exclusion above): drop a
      // card too incomplete to be useful — a placeholder/garbage name, or a
      // name with no org and no contactable field.
      if (!isUsableContactCard(r)) return false;
      const dedup = (r.contact_email || `${r.contact_fullname}|${r.department_ind_agency}`).toLowerCase();
      if (!dedup.trim() || seen.has(dedup)) return false;
      seen.add(dedup);
      return true;
    })
    .map((r) => {
      const dod = decodeDodaac(r.solicitation_number || '');
      // decodeDodaac only accepts letter-leading DoD codes; a civilian office code (36C248) is taken only when
      // the office directory knows it, so a 6-char fragment of an arbitrary solicitation number is never an office.
      const prefix = String(r.solicitation_number || '').toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 6);
      const civilianCode = !dod?.dodaac && isValidOfficeCode(prefix) && dodaacNames.has(prefix) ? prefix : null;
      // office_code is only ever a directory-known office (DoD or civilian) — never an unverified prefix.
      const officeCode = dod?.dodaac && dodaacNames.has(dod.dodaac) ? dod.dodaac : civilianCode;
      const rawOffice = dod?.dodaac
        ? dodaacNames.get(dod.dodaac) || dod.officeName || dod.dodaac
        : civilianCode ? dodaacNames.get(civilianCode) || null : null;
      let officeName = rawOffice ? normalizeOfficeName(rawOffice, { mode: 'expand' }) : null;
      if (!officeName && r.office) {
        const cleaned = cleanRawOffice(String(r.office));
        if (cleaned) officeName = normalizeOfficeName(cleaned, { mode: 'expand' });
      }
      const { role: normRole, pocLabel, roleCategory } = normalizeTitle(r.contact_title);
      // FM-07: role_category_label falls back to the DB role_category when the title yields no specific
      // role — so a buying-office POC ("Primary Contact", role_category="contracting") reads as
      // "Contracting" instead of null. The title-derived bucket still WINS when present (more specific).
      const roleCatLabel = roleCategory || roleCategoryLabel(r.role_category);
      // #3182: DOE/NNSA M&O national-lab contractor buyers work for the prime operating contractor,
      // not as federal contracting officers — label them explicitly as "M&O contractor procurement".
      // Shared DOE site domains (@srs.gov, @hanford.gov) check metadata and stay 'unknown' when inconclusive.
      const affiliation = classifyDoeBuyerAffiliation(r.contact_email, {
        contact_title: r.contact_title,
        office: r.office,
        sub_tier: r.sub_tier,
        solicitation_number: r.solicitation_number,
      });
      const sub = deriveSubAgencyEvidence(r.contact_email, r.solicitation_number);
      const contact: FederalContact = {
        // Display value: SAM's appended phone/DSN/email stripped. The raw observation in
        // federal_contacts is untouched — this is presentation only.
        contact_fullname: displayContactName(r.contact_fullname) ?? r.contact_fullname,
        contact_title: r.contact_title,
        contact_email: r.contact_email,
        contact_phone: r.contact_phone,
        department_ind_agency: r.department_ind_agency,
        role: normRole,
        role_category_label: roleCatLabel,
        poc_label: pocLabel,
        sub_agency: sub.label,
        sub_agency_evidence: sub.evidence,
        sub_agency_uncertain: sub.uncertain,
        derived_office: officeName,
        dodaac: dod?.dodaac || null,
        office_code: officeCode || null,
        // Provenance: the SAM notice this person was listed on as a point of contact (the row's own
        // solicitation_number / posted_date). Never federal_contacts.source — that column is a DEFAULT.
        notice_solicitation_number: r.solicitation_number ? String(r.solicitation_number) : null,
        notice_posted_date: r.posted_date ? String(r.posted_date).slice(0, 10) : null,
        buyer_type: affiliation.buyerType,
        ...(affiliation.note ? { buyer_type_note: affiliation.note } : {}),
      };
      if (affiliation.label) contact.role_category_label = affiliation.label;
      return contact;
    })
    // second-pass foreign filter on the DECODED office name — skipped when
    // the caller named the office by DoDAAC or explicit office code.
    .filter((c) => explicitOffice || !FOREIGN_OFFICE_RE.test(c.derived_office || ''));

  const rows = (data || []) as Array<Record<string, string | null>>;
  let contacts: FederalContact[] = mapRows(rows);

  // #3182: If M&O / shared-site rows crowded the initial limit*4 recency slice before filling
  // `limit` federal staff (common on DOE where national-lab notices dominate recent postings),
  // run a supplemental query excluding M&O/shared domains so federal staff past the recency
  // cutoff still surface ahead of contractor-operated lab buyers.
  const federalFound = contacts.filter((c) => c.buyer_type === 'federal_government').length;
  const hasNonFederal = contacts.some((c) => c.buyer_type !== 'federal_government');
  if (hasNonFederal && federalFound < limit) {
    try {
      const sup = await buildQuery(narrowedToBureau, true);
      if (!sup.error && Array.isArray(sup.data) && sup.data.length > 0) {
        const extraFederal = mapRows(sup.data as Array<Record<string, string | null>>);
        if (extraFederal.length > 0) {
          contacts = [...contacts, ...extraFederal];
          trace.push(`supplemental federal query added ${extraFederal.length} contact(s)`);
        }
      }
    } catch { /* supplemental federal-first query is best-effort */ }
  }

  // Soft role filter: prefer contacts whose title matches the requested role (by bucket
  // or title substring), but NEVER return empty on a role miss — fall back to the full
  // roster so "contracting officers at FEMA" still yields the office's people.
  if (role) {
    const wantBucket = roleQueryToBucket(role);
    const words = role.replace(/[_-]+/g, ' ').trim().toLowerCase();
    const matched = contacts.filter((c) => {
      // SAM POC rows often carry the role in the NAME ("Jane Doe, Contracting Officer")
      // while contact_title is just "Primary Contact" — search both.
      const hay = `${c.contact_fullname || ''} ${c.contact_title || ''}`;
      if (wantBucket && classifyRole(hay) === wantBucket) return true;
      return words.length >= 3 && hay.toLowerCase().includes(words);
    });
    if (matched.length > 0) {
      contacts = matched;
      trace.push(`role "${role}"${wantBucket ? ` → ${wantBucket}` : ''}: ${matched.length} match`);
    } else {
      trace.push(`role "${role}" matched 0 → full roster`);
    }
  }

  // #3182: list confirmed federal government staff ahead of unverified shared-site and M&O
  // contractor procurement contacts (preserving recency within each group) so small businesses
  // see federal COs before contractor-operated labs.
  contacts = [...contacts].sort((a, b) => buyerTypePriority(a.buyer_type) - buyerTypePriority(b.buyer_type));

  // Prepend the OSBP small-business contact only when agency identity is established
  // and the directory row is not a different agency (STATE ⊂ UNITED STATES COAST GUARD).
  const includeOsbp = input.includeOsbp ?? !!agency;
  if (includeOsbp && agency) {
    try {
      const { contact: osbp, reason, emailDomainFlag } = osbpContactForAgency(agency);
      if (reason === 'established' && osbp && (osbp.director || osbp.email)) {
        contacts.unshift({
          contact_fullname: osbp.director || null,
          contact_title: 'Office of Small Business Programs',
          contact_email: osbp.email || null,
          contact_phone: osbp.phone || null,
          department_ind_agency: agency,
          role: 'OSBP',
          role_category_label: 'Small Business',
          poc_label: null,
          sub_agency: null,
          derived_office: osbp.name || null,
          dodaac: null,
          office_code: null,
          is_osbp: true,
          buyer_type: 'federal_government',
          director_verified: osbp.directorVerified || null,
          email_verified: osbp.email ? (osbp.emailVerified || null) : null,
        });
        if (emailDomainFlag) {
          trace.push('osbp email domain flags a different directory mailbox (not excluded)');
        }
      } else if (reason !== 'established') {
        trace.push(`osbp prepend skipped (${reason})`);
      }
    } catch { /* OSBP prepend is best-effort */ }
  }

  contacts = contacts.slice(0, limit);
  const emailableCount = contacts.filter((c) => !!c.contact_email).length;
  const moContractorCount = contacts.filter((c) => c.buyer_type === 'mo_contractor').length;
  return {
    contacts,
    anchor,
    total: count ?? contacts.length,
    emailableCount,
    ...(moContractorCount > 0 ? { moContractorCount } : {}),
    degraded: false,
    trace,
  };
}
