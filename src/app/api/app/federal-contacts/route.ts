/**
 * GET /api/app/federal-contacts
 *
 * Browse the government decision-makers / contacts directory — the
 * federal_contacts table (~112K rows, synced daily from SAM POCs).
 * Search by name/title, filter by agency + office, sort. This is the
 * read-only directory; saving to CRM stays in /api/app/relationships.
 *
 * Params: email (auth), search, agency, office, role, limit, offset.
 * Special: ?facets=agencies → distinct agency list for the filter dropdown.
 */

import { NextRequest, NextResponse } from 'next/server';
import { createClient } from '@supabase/supabase-js';
import { requireMIAuthSession } from '@/lib/two-factor-session';
import { observeFederalContactsUsage } from '@/lib/auth-observability';
import { getOfficesForAgency } from '@/lib/bigquery/agencies';
import { deriveSubAgency } from '@/lib/gov-contacts/derive-subagency';
import { decodeDodaac } from '@/lib/gov-contacts/dodaac';
import { normalizeOfficeName } from '@/lib/gov-contacts/office-name';
import { loadDodaacNames, dodaacCodesForAgency } from '@/lib/gov-contacts/dodaac-directory';
import { agencySearchTargets } from '@/lib/gov-contacts/agency-search';
import { osbpContactForAgency } from '@/lib/utils/command-info';
import { isUsableContactCard, placeholderNameFilter, displayContactName } from '@/lib/gov-contacts/contact-quality';
import { withDodaacPrefix, dodaacPrefixOrExpr } from '@/lib/gov-contacts/dodaac-prefix';
import { governmentBuyersOnly } from '@/lib/gov-contacts/contact-kind';
import {
  buyerTypePriority,
  classifyDoeBuyerAffiliation,
  isDoeContactQuery,
  nonMoAndSharedDomainOrExpr,
  sharedSiteDomainOrExpr,
  unambiguousMoDomainOrExpr,
  type DoeBuyerType,
} from '@/lib/gov-contacts/mo-contractor';

export const dynamic = 'force-dynamic';

// "2026-06" → "Jun 2026" for the OSBP director freshness stamp. Empty for
// missing/malformed input (→ no stamp shown).
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
function formatVerified(yyyymm?: string): string {
  const m = /^(\d{4})-(\d{2})$/.exec(yyyymm || '');
  if (!m) return '';
  const mon = MONTHS[Number(m[2]) - 1];
  return mon ? `${mon} ${m[1]}` : '';
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
let _sb: any = null;
function getSupabase() {
  if (!_sb) {
    _sb = createClient(process.env.NEXT_PUBLIC_SUPABASE_URL!, process.env.SUPABASE_SERVICE_ROLE_KEY!);
  }
  return _sb;
}

// In-memory cache for the agency facet (~56 values, changes ~daily with the
// sync). Avoids re-scanning 112K rows on every panel mount.
let _agencyCache: { list: string[]; detail: { name: string; count: number }[]; at: number } | null = null;
const AGENCY_TTL_MS = 6 * 60 * 60 * 1000; // 6h

// SAM's contact "title" is messy: ~25% is the generic POC designation
// ("Primary Contact"), some is a real role ("Contracting Officer"), much is
// noise ("MR", "MRS", "GM", "NONE"). Be honest about which is which rather
// than presenting a POC label as a job title. Returns:
//   role        — a real job title, or null
//   pocLabel    — "Primary"/"Secondary" when the title is just the POC slot
// The UI shows the role when present, else the POC label as a muted hint.
const REAL_ROLE_RE = /(contracting officer|contract specialist|contracting specialist|program manager|program analyst|specialist|director|administrator|procurement|small business|osbp|chief|officer|analyst|manager|coordinator|liaison|buyer)/i;

// US state abbreviations — used to detect "CITY, ST" location strings that got
// mis-stored in the office column.
const US_STATES = /\b(AL|AK|AZ|AR|CA|CO|CT|DE|FL|GA|HI|ID|IL|IN|IA|KS|KY|LA|ME|MD|MA|MI|MN|MS|MO|MT|NE|NV|NH|NJ|NM|NY|NC|ND|OH|OK|OR|PA|RI|SC|SD|TN|TX|UT|VT|VA|WA|WV|WI|WY|DC)\b/;
// Words that signal a real CONTRACTING office (vs. a city/junk).
const OFFICE_WORDS = /\b(contracting|contract|acquisition|procurement|contr|cons|squadron|battalion|command|center|division|directorate|office|agency|activity|wing|installation|depot|arsenal|naval|army|air force|marine|garrison|district|region|district|logistics|systems|naysup|navsup|navfac|usace|dla|gsa|fisc|mcma)\b/i;

/**
 * Clean a raw `office` value (Eric QC: Decision Makers showed "CONSTANTA,
 * ROMANIA", "USPFO ACTIVITY MEANG 101" instead of a real office name). The SAM
 * POC `office` column is messy — frequently a foreign CITY or a bare base code.
 * Return a usable office string, or null if it's clearly junk (let the UI fall
 * back to the clean sub-agency).
 */
// Map a sub-agency/bureau to its PARENT department keyword (federal_contacts is
// keyed by parent). Returns null if no mapping (use the name as-is).
const SUBAGENCY_PARENT: Array<{ re: RegExp; parent: string }> = [
  { re: /land management|\bblm\b|national park|\bnps\b|fish (and|&) wildlife|\bfws\b|bureau of indian|reclamation|geological survey|\busgs\b|ocean energy|\bboem\b|surface mining|interior/i, parent: 'INTERIOR' },
  { re: /forest service|agricultural research|\bars\b|natural resources conservation|\bnrcs\b|rural development|farm service|food safety|animal (and|&) plant|\baphis\b|agriculture/i, parent: 'AGRICULTURE' },
  { re: /\barmy\b|\bnavy\b|air force|marine corps|defense logistics|\bdla\b|\busace\b|corps of engineers|navfac|navsup|defense health|missile defense|\bdod\b|defense/i, parent: 'DEFENSE' },
  { re: /customs (and|&) border|\bcbp\b|immigration|\bice\b|coast guard|\buscg\b|secret service|\bfema\b|cybersecurity|\bcisa\b|transportation security|\btsa\b|homeland/i, parent: 'HOMELAND SECURITY' },
  { re: /veterans health|veterans benefits|national cemetery|\bva\b|veterans affairs/i, parent: 'VETERANS AFFAIRS' },
  { re: /centers for medicare|\bcms\b|\bnih\b|national institutes|\bfda\b|food (and|&) drug|\bcdc\b|disease control|indian health|\bihs\b|health (and|&) human/i, parent: 'HEALTH AND HUMAN' },
  { re: /federal aviation|\bfaa\b|federal highway|\bfhwa\b|federal transit|maritime administration|transportation/i, parent: 'TRANSPORTATION' },
  { re: /internal revenue|\birs\b|\bmint\b|engraving (and|&) printing|comptroller|treasury/i, parent: 'TREASURY' },
  // Standalone agencies. Measured 2026-07-17: without these, 'GSA' and 'NASA' fell
  // through to the filler-strip fallback and searched ILIKE %GSA% / %NASA% — matching
  // only rows literally containing those letters. 18 contacts each, vs 1,094 (GSA) and
  // 981 (NASA) under their real names. A 61x and 55x miss that never errored.
  // (DLA needs no entry — it is already caught by the DEFENSE row above.)
  { re: /\bgsa\b|general services/i, parent: 'GENERAL SERVICES' },
  { re: /\bnasa\b|aeronautics|space administration/i, parent: 'AERONAUTICS' },
];
// EXPORTED so it can be tested. It was private, which is why the three agency
// resolvers were never checked against each other — you cannot gate what you
// cannot call. See agency-resolvers.agreement.unit.test.ts.
export function subAgencyToParent(name: string): string | null {
  for (const m of SUBAGENCY_PARENT) if (m.re.test(name)) return m.parent;
  return null;
}

// When a target agency collapses to a broad parent (e.g. all of DEFENSE), but the
// name actually names a SPECIFIC branch, return the sub-agency label that
// deriveSubAgency() emits — so we can narrow the DoD/DHS/HHS firehose to just the
// branch the user targeted (the "Navy card showing Army contacts" bug). Maps to
// the exact labels in derive-subagency.ts.
const AGENCY_TO_SUBAGENCY: Array<{ re: RegExp; label: string }> = [
  { re: /\bnavy\b|\bnaval\b|navfac|navsup|navsea|navair|navwar|\bnswc\b|\bnuwc\b|marine corps mat|\bspawar\b/i, label: 'Navy' },
  { re: /marine corps/i, label: 'Marine Corps' },
  { re: /air force|\busaf\b|\bafmc\b/i, label: 'Air Force' },
  { re: /corps of engineers|\busace\b|engineer district/i, label: 'Army Corps of Engineers' },
  { re: /\barmy\b/i, label: 'Army' },
  { re: /defense logistics|\bdla\b/i, label: 'Defense Logistics Agency' },
  { re: /defense health|\bdha\b/i, label: 'Defense Health Agency' },
  { re: /coast guard|\buscg\b/i, label: 'Coast Guard' },
  { re: /\bfema\b/i, label: 'FEMA' },
  { re: /customs (and|&) border|\bcbp\b/i, label: 'Customs & Border Protection' },
  { re: /\bnih\b|national institutes/i, label: 'NIH' },
  { re: /\bfda\b|food (and|&) drug/i, label: 'FDA' },
  { re: /\bcdc\b/i, label: 'CDC' },
  { re: /\bcms\b|medicare/i, label: 'CMS' },
];
// EXPORTED alongside subAgencyToParent: together they are the app dropdown's
// FULL pipeline (resolve to parent, THEN narrow). Testing either half alone
// misrepresents it — see agency-resolvers.agreement.unit.test.ts.
export function agencyToExpectedSubAgency(name: string): string | null {
  for (const m of AGENCY_TO_SUBAGENCY) if (m.re.test(name)) return m.label;
  return null;
}

// OVERSEAS markers (Eric: "why are offices in Japan/Europe in my list?"). A US
// small business won't bid on these — drop the contact entirely.
const FOREIGN_OFFICE_RE = /\b(yokosuka|okinawa|guam|sasebo|atsugi|japan|korea|seoul|osan|kunsan|europe|german|ramstein|kaiserslautern|italy|aviano|naples|sigonella|spain|rota|uk\b|united kingdom|england|raf\b|bahrain|qatar|kuwait|djibouti|far east|pacific command|africa command|european command|central command|overseas|apo\b|fpo\b)\b/i;

// Decode cryptic military org codes → readable names (Eric: "NAVSUP/USPFO mean
// nothing to a user"). Longest-match first.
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
    if (re.test(out)) { out = out.replace(re, full); break; } // expand the primary code
  }
  return out;
}

function cleanRawOffice(raw: string): string | null {
  const s = raw.trim().replace(/,\s*$/, '');
  if (s.length < 3) return null;
  if (FOREIGN_OFFICE_RE.test(s)) return null;               // overseas → drop (Eric)
  // Looks like an office? keep it (expand cryptic codes to readable names).
  if (OFFICE_WORDS.test(s)) return expandOfficeAcronyms(s);
  // "CITY, ST" or "CITY, FOREIGN PLACE" with no office words → it's a location.
  if (/,/.test(s) && !US_STATES.test(s)) return null;      // foreign city
  if (/,\s*[A-Z]{2}$/.test(s) && !OFFICE_WORDS.test(s)) return null; // US "CITY, ST" location
  // A single token that's all-caps and short with no office word → likely junk
  // (GIZA, HONDA, KAUNAS). Keep multi-word strings that might be real.
  if (!/\s/.test(s) && s === s.toUpperCase()) return null;
  return expandOfficeAcronyms(s);
}
const JUNK_TITLE_RE = /^(mr|mrs|ms|miss|dr|none|n\/a|na|gm|khan|rector|head of organization|business poc|government business poc|electronic business poc)\.?$/i;

// Classify a real role into a scannable category (Eric: "who to call for what").
function classifyRole(t: string): string | null {
  if (/contracting officer|\bKO\b|\bACO\b|\bPCO\b/i.test(t)) return 'Contracting Officer';
  if (/small business|osbp|sblo|sadbu|disadvantaged business/i.test(t)) return 'Small Business';
  if (/contract specialist|contracting specialist|procurement|buyer|purchasing/i.test(t)) return 'Contract Specialist';
  if (/program (manager|analyst|director|lead)|\bPM\b|\bCOR\b|technical|engineer/i.test(t)) return 'Program / Technical';
  if (/director|chief|administrator|head/i.test(t)) return 'Leadership';
  return null;
}

// Fallback label from the DB role_category when the TITLE yields no specific role (FM-07, Eric/QA
// 2026-07-28). Mirrors the lib fix in contact-roster.ts — this route has its OWN copy of the role
// logic (a DUPLICATE), so the same fix must land here or the APP panels (GovDecisionMakers, Target
// List) show null roles for DoDAAC POCs whose title is just "Primary/Secondary Contact" while
// role_category='contracting' sits unused. Coarse but honest — better than null when it IS a buyer POC.
function roleCategoryLabelFromDb(cat: string | null | undefined): string | null {
  const c = (cat || '').toLowerCase().trim();
  if (!c) return null;
  if (c.includes('contract')) return 'Contracting';
  if (c.includes('small business') || c.includes('osbp') || c.includes('sblo')) return 'Small Business';
  if (c.includes('program') || c.includes('technical')) return 'Program / Technical';
  return c[0].toUpperCase() + c.slice(1);
}

function normalizeTitle(title: string | null): { role: string | null; pocLabel: string | null; roleCategory: string | null } {
  const t = (title || '').trim();
  if (!t) return { role: null, pocLabel: null, roleCategory: null };
  const pocMatch = /^(primary|secondary)\s+contact$/i.exec(t);
  if (pocMatch) return { role: null, pocLabel: pocMatch[1][0].toUpperCase() + pocMatch[1].slice(1).toLowerCase(), roleCategory: null };
  if (JUNK_TITLE_RE.test(t)) return { role: null, pocLabel: null, roleCategory: null };
  if (REAL_ROLE_RE.test(t)) return { role: t, pocLabel: null, roleCategory: classifyRole(t) };
  // Unknown but non-junk title — keep it as a role (could be a real one).
  const role = t.length <= 60 ? t : null;
  return { role, pocLabel: null, roleCategory: role ? classifyRole(role) : null };
}

export async function GET(request: NextRequest) {
  const sp = request.nextUrl.searchParams;
  const email = sp.get('email');

  const auth = requireMIAuthSession(request, email);
  if (!auth.ok) return auth.response;
  // R0/E6 observability (behaviour-neutral): per-user usage class (listing vs roster/bulk).
  observeFederalContactsUsage(request, auth.session.email);

  const sb = getSupabase();

  // Facets: distinct agency list for the filter dropdown.
  if (sp.get('facets') === 'agencies') {
    if (_agencyCache && Date.now() - _agencyCache.at < AGENCY_TTL_MS) {
      return NextResponse.json({ success: true, agencies: _agencyCache.list, agencyDetail: _agencyCache.detail, cached: true });
    }
    // There are ~56 distinct agencies but they DON'T cluster in the first N
    // rows — the column is alphabetically ordered, so a single .limit(5000)
    // only ever saw the first 3 (bug 2026-06-04). We must page the WHOLE
    // column: NO early-exit, because one agency (DoD) spans many consecutive
    // pages, which would falsely look "done" before reaching later-alphabet
    // agencies. The 6h cache above makes this full scan a once-per-6h cost.
    // COUNT while we page — the scan already touches every row, so the count is
    // free. It used to build a Set and throw the tally away, then sort A-Z, which
    // put DEPT OF DEFENSE (55,422 contacts) between COURT SERVICES (38) and
    // COMMITTEE FOR PURCHASE FROM PEOPLE WHO ARE BLIND (2) — all looking equally
    // useful. The sub-agency dropdown three lines down already renders
    // "{name} ({count})"; the agency list just never did.
    const counts = new Map<string, number>();
    const PAGE = 1000;
    for (let from = 0; from < 120_000; from += PAGE) {
      const { data, error } = await sb
        .from('federal_contacts')
        .select('department_ind_agency')
        .not('department_ind_agency', 'is', null)
        .range(from, from + PAGE - 1);
      if (error || !data || data.length === 0) break;
      for (const r of data as { department_ind_agency: string }[]) {
        if (r.department_ind_agency) counts.set(r.department_ind_agency, (counts.get(r.department_ind_agency) || 0) + 1);
      }
      if (data.length < PAGE) break;
    }
    // Biggest first: where the contacts actually ARE is the useful ordering.
    const detail = [...counts.entries()].map(([name, count]) => ({ name, count })).sort((a, b) => b.count - a.count);
    const list = detail.map((d) => d.name);
    _agencyCache = { list, detail, at: Date.now() };
    return NextResponse.json({ success: true, agencies: list, agencyDetail: detail });
  }

  // Facet: contracting OFFICES for an agency (drill-down DoD → NAVAIR /
  // NAVSEA / DLA …). SAM POC data has NO office for the real agencies, so we
  // read awards.awarding_office via the agency_office_summary BQ rollup
  // (top 100/agency by spend, ~MB cached). Returns rich offices with $ scale.
  if (sp.get('facets') === 'offices') {
    const facetAgency = (sp.get('agency') || '').trim();
    if (!facetAgency) return NextResponse.json({ success: true, offices: [] });
    try {
      const rows = await getOfficesForAgency(facetAgency, 100, true); // liveBq: authed Mindy
      // Return names for the dropdown, plus richer data the UI can show.
      return NextResponse.json({
        success: true,
        offices: rows.map(r => r.awarding_office),
        officeDetail: rows.map(r => ({ name: r.awarding_office, amount: r.total_amount, awards: r.award_count })),
      });
    } catch (e) {
      console.error('[federal-contacts] offices facet:', e);
      return NextResponse.json({ success: true, offices: [] });
    }
  }

  // Facet: OFFICE ROSTER (#16) — the COMPLETE contact list for a specific
  // contracting OFFICE, not an agency slice. We group by the DoDAAC-decoded
  // office (the clean DOMESTIC signal — DLA Land & Maritime, NAVSUP WSS, NAVFAC
  // Mid-Atlantic — vs the raw `office` column which is embassy-contaminated).
  // Returns offices that have a real roster (3+ people) so the UI can show a
  // full buying-location list. DoD/DLA/Navy group by the DoDAAC-decoded office;
  // CIVILIAN agencies (GSA/VA/HHS) have no DoDAAC, so they group by SAM's own
  // `office` column (cleaned) — the office→contact join for civilian.
  if (sp.get('facets') === 'office-roster') {
    const facetAgency = (sp.get('agency') || '').trim();
    const officeName = (sp.get('office') || '').trim();   // optional: drill into one office
    if (!facetAgency) return NextResponse.json({ success: true, offices: [], rosters: {} });
    const rosterDodaacNames = await loadDodaacNames();
    // Anchor by DoDAAC office code when the target is a DoD sub-agency in the
    // directory (DARPA=HR0011, MDA=HQ08xx) — precise + efficient. Otherwise fall
    // back to the distinctive department keyword. (Eric, Jun 25 — same office
    // anchoring as the contacts directory.)
    const rosterCodes = await dodaacCodesForAgency(facetAgency);
    const useRosterDodaac = rosterCodes.length > 0 && !!dodaacPrefixOrExpr(rosterCodes);
    const agencyKeyword = facetAgency.replace(/department of|dept of|the|,/gi, '').trim().split(/\s+/)[0] || facetAgency;
    const ROSTER_PAGE = 1000;
    const data: Record<string, string | null>[] = [];
    for (let from = 0; from < 8000; from += ROSTER_PAGE) {
      let rosterQuery = sb
        .from('federal_contacts')
        .select('contact_fullname, contact_email, contact_phone, contact_title, role_category, solicitation_number, office, sub_tier, department_ind_agency')
        .order('id', { ascending: true })
        .range(from, from + ROSTER_PAGE - 1);
      if (useRosterDodaac) {
        // DoD: need the DoDAAC in the solicitation number to decode the office.
        // Shared trigram-indexed prefix predicate (dodaac-prefix.ts); '' = no valid code.
        rosterQuery = rosterQuery
          .not('solicitation_number', 'is', null)
          .or(dodaacPrefixOrExpr(rosterCodes));
      } else {
        // Civilian: group by SAM's `office` column → require it, not a sol number.
        rosterQuery = rosterQuery
          .not('office', 'is', null)
          .ilike('department_ind_agency', `%${agencyKeyword}%`);
      }
      const { data: page, error: pageErr } = await rosterQuery;
      if (pageErr) {
        console.error('[federal-contacts] office-roster page error:', pageErr.message);
        break;
      }
      if (!page || page.length === 0) break;
      data.push(...(page as Record<string, string | null>[]));
      if (page.length < ROSTER_PAGE) break;
    }
    // Group contacts by decoded office, dropping overseas + dupes.
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const byOffice = new Map<string, any[]>();
    const seen = new Set<string>();
    for (const r of (data || []) as Record<string, string | null>[]) {
      const dod = decodeDodaac(r.solicitation_number);
      let office = dod?.dodaac ? (rosterDodaacNames.get(dod.dodaac) || dod.officeName || '') : '';
      // Civilian fallback: no DoDAAC → group by SAM's own `office` column,
      // cleaned (drops foreign cities / junk, expands cryptic codes). This is
      // what gives GSA/VA/HHS a real roster instead of "preview only".
      if (!office && r.office) office = cleanRawOffice(String(r.office)) || '';
      if (!office) continue;
      if (FOREIGN_OFFICE_RE.test(office)) continue;       // domestic only (#43)
      if (!isUsableContactCard(r)) continue;              // no ghost cards (a phone-number "name")
      const key = (r.contact_email || `${r.contact_fullname}`).toLowerCase();
      if (!key.trim() || seen.has(key)) continue;
      seen.add(key);
      const { role, pocLabel, roleCategory } = normalizeTitle(r.contact_title);
      // FM-07: fall back to the DB role_category when the title gave no specific bucket.
      const roleCategoryLabel = roleCategory || roleCategoryLabelFromDb(r.role_category);
      const affiliation = classifyDoeBuyerAffiliation(r.contact_email, {
        contact_title: r.contact_title,
        office: r.office,
        sub_tier: r.sub_tier,
        solicitation_number: r.solicitation_number,
      });
      const list = byOffice.get(office) || [];
      const card = {
        contact_fullname: displayContactName(r.contact_fullname) ?? r.contact_fullname, contact_email: r.contact_email,
        contact_phone: r.contact_phone, role, pocLabel, roleCategory: roleCategoryLabel,
        dodaac: dod?.dodaac || null,
        buyerType: affiliation.buyerType as DoeBuyerType,
        ...(affiliation.note ? { buyerTypeNote: affiliation.note } : {}),
      };
      if (affiliation.label) card.roleCategory = affiliation.label;
      list.push(card);
      byOffice.set(office, list);
    }
    for (const list of byOffice.values()) {
      list.sort((a, b) => buyerTypePriority(a.buyerType) - buyerTypePriority(b.buyerType));
    }
    // Offices with a real roster (3+), sorted by size.
    const offices = Array.from(byOffice.entries())
      .filter(([, list]) => list.length >= 3)
      .sort((a, b) => b[1].length - a[1].length)
      .map(([name, list]) => ({ name, count: list.length }));
    // If a specific office was requested, return its full roster.
    if (officeName) {
      const roster = byOffice.get(officeName) || [];
      return NextResponse.json({ success: true, office: officeName, roster, total: roster.length });
    }
    return NextResponse.json({ success: true, offices });
  }

  // Facet: derived SUB-AGENCIES present in a (broad) agency's CONTACTS — e.g.
  // DoD → Air Force / Navy / Army / DLA. SAM has no sub-agency field for these,
  // so we derive it from each contact's email domain / solicitation prefix and
  // tally which ones actually appear. Sampled (the big agencies have plenty).
  if (sp.get('facets') === 'subagencies') {
    const facetAgency = (sp.get('agency') || '').trim();
    if (!facetAgency) return NextResponse.json({ success: true, subAgencies: [] });
    const { data, error } = await sb
      .from('federal_contacts')
      .select('contact_email, solicitation_number')
      .ilike('department_ind_agency', `%${facetAgency}%`)
      .limit(5000);
    if (error) console.error('[federal-contacts] contacts query error:', error.message);
    const counts = new Map<string, number>();
    for (const r of (data || []) as { contact_email: string | null; solicitation_number: string | null }[]) {
      const sa = deriveSubAgency(r.contact_email, r.solicitation_number);
      if (sa) counts.set(sa, (counts.get(sa) || 0) + 1);
    }
    const subAgencies = Array.from(counts.entries())
      .sort((a, b) => b[1] - a[1])
      .map(([name, count]) => ({ name, count }));
    return NextResponse.json({ success: true, subAgencies });
  }

  const search = (sp.get('search') || '').trim();
  const agency = (sp.get('agency') || '').trim();
  const office = (sp.get('office') || '').trim();
  const role = (sp.get('role') || '').trim();
  const limit = Math.min(Number(sp.get('limit')) || 50, 200);
  const offset = Math.max(Number(sp.get('offset')) || 0, 0);
  // Explicit office DoDAAC (from a target's office_code). When present and valid
  // it is the single most precise filter we have: solicitation_number STARTS
  // WITH the office's DoDAAC, so we can surface that office's OWN POCs (e.g. a
  // USACE district's @usace.army.mil engineers) directly — bypassing the office
  // ILIKE (which fails because the SAM `office` column is almost always NULL) and
  // the sub-agency narrowing (which would otherwise drop them to the parent dept).
  const dodaacRaw = (sp.get('dodaac') || '').trim().toUpperCase();
  const validDodaac = /^[A-Z][A-Z0-9]{5}$/.test(dodaacRaw) ? dodaacRaw : '';

  let subAgency = (sp.get('subAgency') || '').trim();
  // If the target agency NAMES a specific branch (e.g. "Naval Facilities
  // Engineering Command") it collapses to the DEFENSE parent in the SQL filter,
  // which pulls the whole DoD (Army, Air Force, …). Auto-narrow to the branch the
  // user actually targeted so the Navy card shows Navy contacts, not all of DoD.
  // A valid office DoDAAC already pins the exact office, so sub-agency narrowing
  // (which only knows the branch, not the office) would just risk dropping the
  // office's real POCs. Skip it entirely and let the DoDAAC prefix do the work.
  if (!validDodaac) {
    if (!subAgency && agency) {
      const expected = agencyToExpectedSubAgency(agency);
      if (expected) subAgency = expected;
    }
    // The branch signal often lives in the OFFICE name, not the agency — e.g. a
    // "USA Engineer District" office whose agency collapses to "Department of
    // Defense". Fall back to the office name so contacts narrow to the real branch
    // (Army/USACE) instead of the dept-wide DoD firehose.
    if (!subAgency && office) {
      const expected = agencyToExpectedSubAgency(office);
      if (expected) subAgency = expected;
    }
  }

  const dodaacCodes = !validDodaac && agency ? await dodaacCodesForAgency(agency) : [];
  const orExpr = dodaacPrefixOrExpr(dodaacCodes);
  const buildMainQuery = (opts: { partition?: 'fed' | 'shared' | 'mo'; head?: boolean } = {}) => {
    let q = governmentBuyersOnly(placeholderNameFilter(sb
      .from('federal_contacts')
      .select(
        opts.head
          ? 'id'
          : 'id, contact_fullname, contact_title, contact_email, contact_phone, department_ind_agency, office, sub_tier, role_category, solicitation_number',
        opts.head ? { count: 'exact', head: true } : { count: 'exact' },
      )
      .not('department_ind_agency', 'is', null)));
    if (search) {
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
    let anchoredByDodaac = false;
    if (validDodaac) {
      q = withDodaacPrefix(q, validDodaac);
      anchoredByDodaac = true;
    }
    if (agency && !anchoredByDodaac && orExpr) {
      q = q.or(orExpr);
      anchoredByDodaac = true;
    }
    if (agency && !anchoredByDodaac) {
      const parentKeyword = subAgencyToParent(agency);
      const keyword = parentKeyword || agency
        .replace(/\b(department|dept|of|the|agency|administration|us|u\.s\.|,)\b/gi, ' ')
        .replace(/\s{2,}/g, ' ').trim();
      q = keyword.length >= 3
        ? q.ilike('department_ind_agency', `%${keyword}%`)
        : q.ilike('department_ind_agency', `%${agency}%`);
    }
    if (office && !validDodaac) q = q.ilike('office', `%${office}%`);
    if (role) q = q.eq('role_category', role);
    if (opts.partition === 'fed') q = q.or(nonMoAndSharedDomainOrExpr());
    else if (opts.partition === 'shared') q = q.or(sharedSiteDomainOrExpr());
    else if (opts.partition === 'mo') q = q.or(unambiguousMoDomainOrExpr());
    return q;
  };
  const fetchLimit = subAgency ? Math.min(limit * 8, 1000) : limit;

  // #3182: For DOE/national-lab queries, count THREE exact disjoint SQL partitions FIRST
  // (Partition 1: non-M&O/non-shared federal incl. null email; Partition 2: shared DOE site
  // domains @srs.gov/@hanford.gov, ordered federal -> unknown -> mo_contractor; Partition 3:
  // unambiguous M&O lab domains). Counting first avoids PostgREST 416/PGRST103 out-of-range
  // errors when an offset starts inside a later partition and ensures every page is complete,
  // duplicate-free, and federal-first. Non-DOE agencies stay on the single posted_date query.
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  let data: any[] | null = null;
  let error: { message?: string } | null = null;
  let count: number | null = null;

  if (isDoeContactQuery(agency, search) && !validDodaac) {
    const [fedHead, sharedHead, moHead] = await Promise.all([
      buildMainQuery({ partition: 'fed', head: true }),
      buildMainQuery({ partition: 'shared', head: true }),
      buildMainQuery({ partition: 'mo', head: true }),
    ]);
    if (fedHead.error || sharedHead.error || moHead.error) {
      error = fedHead.error || sharedHead.error || moHead.error;
    } else if (fedHead.count === null || sharedHead.count === null || moHead.count === null) {
      // Unknown partition size: never treat null count as 0 — fall back to plain query (keeping count null if unknown).
      const plain = await buildMainQuery()
        .order('posted_date', { ascending: false, nullsFirst: false })
        .order('id', { ascending: true })
        .range(offset, offset + fetchLimit - 1);
      data = plain.data;
      error = plain.error;
      count = plain.count;
    } else {
      const fedCount = fedHead.count;
      const sharedCount = sharedHead.count;
      const moCount = moHead.count;
      count = fedCount + sharedCount + moCount;

      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const merged: any[] = [];
      let remaining = fetchLimit;

      // Partition 1: confirmed non-M&O / non-shared federal staff (including null-email officers)
      if (remaining > 0 && offset < fedCount) {
        const end = Math.min(offset + remaining - 1, fedCount - 1);
        const fedRes = await buildMainQuery({ partition: 'fed' })
          .order('posted_date', { ascending: false, nullsFirst: false })
          .order('id', { ascending: true })
          .range(offset, end);
        if (fedRes.error) {
          error = fedRes.error;
        } else if (fedRes.data) {
          merged.push(...fedRes.data);
          remaining = Math.max(0, fetchLimit - merged.length);
        }
      }

      // Partition 2: shared DOE site domains (@srs.gov, @hanford.gov) — small slice ordered
      // federal -> unknown -> mo_contractor before paging so SRNS/contractor rows never displace
      // confirmed federal staff and paging stays duplicate-free across offsets.
      const sharedOffset = Math.max(0, offset - fedCount);
      if (!error && remaining > 0 && sharedOffset < sharedCount) {
        const SHARED_ORDER_CAP = 500;
        if (sharedCount <= SHARED_ORDER_CAP) {
          const shRes = await buildMainQuery({ partition: 'shared' })
            .order('posted_date', { ascending: false, nullsFirst: false })
            .order('id', { ascending: true })
            .range(0, sharedCount - 1);
          if (shRes.error) {
            error = shRes.error;
          } else if (shRes.data) {
            // eslint-disable-next-line @typescript-eslint/no-explicit-any
            const orderedShared = [...shRes.data].sort((a: any, b: any) => {
              const pa = buyerTypePriority(classifyDoeBuyerAffiliation(a.contact_email, {
                contact_title: a.contact_title, office: a.office, sub_tier: a.sub_tier, solicitation_number: a.solicitation_number,
              }).buyerType);
              const pb = buyerTypePriority(classifyDoeBuyerAffiliation(b.contact_email, {
                contact_title: b.contact_title, office: b.office, sub_tier: b.sub_tier, solicitation_number: b.solicitation_number,
              }).buyerType);
              return pa - pb;
            });
            merged.push(...orderedShared.slice(sharedOffset, sharedOffset + remaining));
            remaining = Math.max(0, fetchLimit - merged.length);
          }
        } else {
          const end = Math.min(sharedOffset + remaining - 1, sharedCount - 1);
          const shRes = await buildMainQuery({ partition: 'shared' })
            .order('posted_date', { ascending: false, nullsFirst: false })
            .order('id', { ascending: true })
            .range(sharedOffset, end);
          if (shRes.error) {
            error = shRes.error;
          } else if (shRes.data) {
            merged.push(...shRes.data);
            remaining = Math.max(0, fetchLimit - merged.length);
          }
        }
      }

      // Partition 3: unambiguous M&O lab domains (@ornl.gov, @lanl.gov, @bnl.gov, ...)
      const moOffset = Math.max(0, offset - fedCount - sharedCount);
      if (!error && remaining > 0 && moOffset < moCount) {
        const end = Math.min(moOffset + remaining - 1, moCount - 1);
        const moRes = await buildMainQuery({ partition: 'mo' })
          .order('posted_date', { ascending: false, nullsFirst: false })
          .order('id', { ascending: true })
          .range(moOffset, end);
        if (moRes.error) {
          error = moRes.error;
        } else if (moRes.data) {
          merged.push(...moRes.data);
        }
      }

      if (!error) data = merged;
    }
  } else {
    const plain = await buildMainQuery()
      .order('posted_date', { ascending: false, nullsFirst: false })
      .order('id', { ascending: true })
      .range(offset, offset + fetchLimit - 1);
    data = plain.data;
    error = plain.error;
    count = plain.count;
  }
  if (error) {
    console.error('[federal-contacts]', error);
    return NextResponse.json({ success: false, error: 'Query failed' }, { status: 500 });
  }

  const dodaacNames = await loadDodaacNames();
  const seen = new Set<string>();
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  let contacts = (data || []).filter((r: any) => {
    const hay = `${r.office || ''} ${r.sub_tier || ''} ${r.contact_email || ''}`;
    if (FOREIGN_OFFICE_RE.test(hay)) return false;
    if (!isUsableContactCard(r)) return false;
    const key = (r.contact_email || `${r.contact_fullname}|${r.department_ind_agency}`).toLowerCase();
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
  }).map((r: any) => {
    const dod = decodeDodaac(r.solicitation_number);
    const rawOffice = dod?.dodaac
      ? (dodaacNames.get(dod.dodaac) || dod.officeName || dod.dodaac)
      : null;
    let officeName = rawOffice ? normalizeOfficeName(rawOffice, { mode: 'expand' }) : null;
    if (!officeName && r.office) {
      const cleaned = cleanRawOffice(String(r.office));
      if (cleaned) officeName = normalizeOfficeName(cleaned, { mode: 'expand' });
    }
    const nt = normalizeTitle(r.contact_title);
    const affiliation = classifyDoeBuyerAffiliation(r.contact_email, {
      contact_title: r.contact_title,
      office: r.office,
      sub_tier: r.sub_tier,
      solicitation_number: r.solicitation_number,
    });
    const out = {
      ...r,
      ...nt,
      // FM-07: role_category falls back to the DB role_category when the title gave none.
      roleCategory: nt.roleCategory || roleCategoryLabelFromDb((r as { role_category?: string }).role_category),
      subAgency: deriveSubAgency(r.contact_email, r.solicitation_number),
      derivedOffice: officeName,
      dodaac: dod?.dodaac || null,
      instrumentType: dod?.instrumentType || null,
      buyerType: affiliation.buyerType as DoeBuyerType,
      ...(affiliation.note ? { buyerTypeNote: affiliation.note } : {}),
    };
    if (affiliation.label) out.roleCategory = affiliation.label;
    return out;
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
  }).filter((c: any) => !FOREIGN_OFFICE_RE.test(c.derivedOffice || ''));

  // Filter by derived sub-agency (JS, since it's not a column). Fuzzy + case-
  // insensitive so a stored "National Park Service" matches the derived label.
  // FALLBACK: many civilian POCs use generic department emails (usda.gov, not
  // fs.usda.gov), so the bureau can't be derived → narrowing would return zero.
  // Rather than an empty card, fall back to the PARENT-department contacts and
  // flag narrowedToParent so the UI can say "showing Dept of Agriculture — no
  // Forest-Service-specific POCs in SAM yet." (TODO: bureau-level enrichment from
  // office/sub_tier text is a separate data project.)
  let narrowedToParent = false;
  if (subAgency) {
    const want = subAgency.toLowerCase();
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const narrowed = contacts.filter((c: any) => {
      const got = (c.subAgency || '').toLowerCase();
      return got === want || (got && (got.includes(want) || want.includes(got)));
    });
    if (narrowed.length > 0) {
      contacts = narrowed.slice(0, limit);
    } else {
      narrowedToParent = true; // no bureau-specific POCs → show parent dept
      contacts = contacts.slice(0, limit);
    }
  }

  // OSBP / Small-Business office (Eric: OSBP was a SEPARATE source — the
  // command-info directory, NOT federal_contacts). Prepend the agency's
  // small-business contact so the user gets the OSBP person, not just KOs.
  if (agency) {
    const { contact: osbp, reason } = osbpContactForAgency(agency);
    if (reason === 'established' && osbp?.director && osbp.director !== `${agency} OSBP Director`) {
      // Hybrid freshness: the office + mailbox is always the starting point; a
      // named director that was verified against an official source carries a
      // "verified <Mon YYYY>" stamp so the user knows how much to trust the name.
      const verified = formatVerified(osbp.directorVerified);
      const title = osbp.name || 'Office of Small Business Programs';
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      (contacts as any[]).unshift({
        id: `osbp:${agency}`,
        contact_fullname: osbp.director,
        contact_title: verified ? `${title} · verified ${verified}` : title,
        contact_email: osbp.email || null,
        contact_phone: osbp.phone || null,
        role_category: 'small_business',
        role: 'OSBP',
        roleCategory: 'Small Business',
        derivedOffice: osbp.name || null,
        directorVerified: osbp.directorVerified || null,
        sub_tier: null,
      });
    }
  }

  // Emailable count (honest reachability) within the SAME filters — ~40% of
  // federal_contacts have an email; SAM POCs often don't. Surfacing this stops the
  // headline total from overstating how many are actually contactable.
  let emailableTotal: number | null = null;
  try {
    let eq = sb.from('federal_contacts').select('id', { count: 'exact', head: true }).not('contact_email', 'is', null);
    if (search) {
      // Mirror the main query's agency-alias-aware search (name/title/agency +
      // resolved acronym keywords) so the emailable count tracks the result set.
      const safe = search.replace(/[,()%]/g, ' ').trim();
      const eqParts = [
        `contact_fullname.ilike.%${safe}%`,
        `contact_title.ilike.%${safe}%`,
        `department_ind_agency.ilike.%${safe}%`,
        `sub_tier.ilike.%${safe}%`,
      ];
      const t2 = agencySearchTargets(safe);
      for (const kw of t2.dept) eqParts.push(`department_ind_agency.ilike.%${kw}%`);
      for (const kw of t2.subTier) eqParts.push(`sub_tier.ilike.%${kw}%`);
      eq = eq.or(eqParts.join(','));
    }
    // Mirror the main query's filters so the emailable count matches the result
    // set. A valid DoDAAC anchors on the solicitation prefix (skipping the agency
    // keyword + office ILIKE, which would otherwise broaden/exclude wrongly).
    if (validDodaac) {
      eq = withDodaacPrefix(eq, validDodaac);
    } else if (agency) {
      const parentKeyword = subAgencyToParent(agency);
      const keyword = parentKeyword || agency.replace(/\b(department|dept|of|the|agency|administration|us|u\.s\.|,)\b/gi, ' ').replace(/\s{2,}/g, ' ').trim();
      eq = keyword.length >= 3 ? eq.ilike('department_ind_agency', `%${keyword}%`) : eq.ilike('department_ind_agency', `%${agency}%`);
    }
    if (office && !validDodaac) eq = eq.ilike('office', `%${office}%`);
    if (role) eq = eq.eq('role_category', role);
    const { count: ec } = await eq;
    emailableTotal = ec ?? null;
  } catch { /* non-fatal; UI falls back to total only */ }

  // Did we fetch the ENTIRE matching set (so dedup gives the exact people count)?
  // The raw `count` counts solicitation ROWS — the same POC appears on many, so
  // 39 rows can dedupe to 5 people. When count ≤ what we fetched, the deduped
  // `contacts` IS the whole truth → report THAT as the total (no misleading
  // "showing 5 of ~39"). Only when there's genuinely more than one page do we
  // fall back to the raw approximate count + the "narrow" hint.
  //
  // count === null means PostgREST gave us no count -- UNKNOWN, not zero. The old
  // `(count ?? 0) <= fetchLimit` read that as 0 <= fetchLimit → TRUE, i.e. "we
  // fetched everything", and then reported a partial page as the complete truth:
  // "5 people" when there could be 500. Unknown must fall back to the approximate
  // count + narrow hint, which is the honest answer. Same bug class as the
  // reset-script silent zero (#307): never let "I don't know" render as a number.
  const fetchedAll = count !== null && count <= fetchLimit;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  if (fetchedAll) emailableTotal = (contacts as any[]).filter((c) => c.contact_email).length;

  return NextResponse.json({
    success: true,
    total: fetchedAll ? contacts.length : (count ?? contacts.length),
    emailableTotal,                  // contacts with an email on file (honest reachability)
    count: contacts.length,
    offset,
    limit,
    contacts,
    // When the user targeted a sub-agency we couldn't narrow to (generic civilian
    // emails), we fell back to the parent department — tell the UI so it can label it.
    subAgency: subAgency || null,
    narrowedToParent,
  });
}
