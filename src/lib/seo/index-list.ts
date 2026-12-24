/**
 * THE INDEX LIST: the one versioned statement of which pages Google is offered (2026-12-24).
 *
 * Two readers, one source, so they cannot disagree (index-list.unit.test.ts):
 *   - /sitemap-priority.xml lists exactly these pages (src/lib/seo/priority-sitemap.ts);
 *   - every page of a HELD family takes its robots tag from googleRobots(path) below.
 *
 * WHY: the sitemaps offered Google about 39,000 URLs and it kept 3. Google now gets a short set of
 * complete, stable, linked pages. Everything else keeps loading for visitors, and is held from
 * GOOGLE ONLY: `<meta name="googlebot" content="noindex, follow">`, never a general robots
 * noindex, because Bing and the AI assistants bring visitors too.
 *
 * HELD FAMILIES: contractor profiles, their /contracts pages and /naics + /agencies tabs, single
 * forecasts, offices, single opportunities, and the facets (/psc/x, /naics/x/<state>,
 * /set-aside/x/<naics>).
 * NOT GOVERNED HERE: glossary and NAICS pages stay indexable but are not in the priority sitemap.
 * Single recompete and award pages keep the rules they had.
 *
 * TO ADD A CONTRACTOR: add its CANONICAL slug and bump INDEX_LIST_VERSION. Only a contractor that
 * passes the profile completeness check belongs here. Slugs only: this repo is public, so no
 * Search Console figures, ever.
 *
 * Import-light on purpose: the observe-only SEO health job reads this file, and it may not reach
 * BigQuery, KV or the sitemap generator (src/lib/seo-health/guard.unit.test.ts).
 */
import type { Metadata } from 'next';

export const INDEX_LIST_VERSION = '2026-12-24.2';

export interface ListedContractor {
  /** Canonical slug: /contractors/<slug> answers 200 at this URL, never a 308. */
  slug: string;
  /** The company's name as SAM.gov states it; the hub formats it. */
  name: string;
  /** Also offer /contractors/<slug>/contracts (page 1 only). */
  contracts: boolean;
}

/**
 * Contractors whose profile passes the completeness check (contractor-facts.ts), alphabetical: the order
 * says nothing about traffic. scripts/build-contractor-facts.ts writes their stored facts.
 */
const COMPLETE_CONTRACTORS: readonly ListedContractor[] = [
  { slug: '4s-silversword-software-and-services-llc', name: "4S - SILVERSWORD SOFTWARE AND SERVICES, LLC", contracts: true },
  { slug: 'abacus-technology-corporation', name: "ABACUS TECHNOLOGY CORPORATION", contracts: true },
  { slug: 'acc-construction-co-inc', name: "ACC CONSTRUCTION CO., INC.", contracts: true },
  { slug: 'accurate-energetic-systems-llc', name: "ACCURATE ENERGETIC SYSTEMS, LLC", contracts: true },
  { slug: 'acumen-solutions-inc', name: "ACUMEN SOLUTIONS, INC.", contracts: true },
  { slug: 'ai-solutions-inc', name: "AI SOLUTIONS INC", contracts: true },
  { slug: 'air-center-helicopters-inc', name: "AIR CENTER HELICOPTERS, INC", contracts: true },
  { slug: 'ais-infrastructure-llc', name: "AIS INFRASTRUCTURE, LLC", contracts: true },
  { slug: 'alamo-city-engineering-services-inc', name: "ALAMO CITY ENGINEERING SERVICES, INC.", contracts: true },
  { slug: 'allium-us-holding-llc', name: "ALLIUM US HOLDING LLC", contracts: true },
  { slug: 'amentum-services-inc', name: "AMENTUM SERVICES, INC.", contracts: true },
  { slug: 'american-institutes-for-research-in-the-behavioral-sciences', name: "AMERICAN INSTITUTES FOR RESEARCH IN THE BEHAVIORAL SCIENCES", contracts: true },
  { slug: 'analytic-services-inc', name: "ANALYTIC SERVICES INC.", contracts: true },
  { slug: 'anduril-industries-inc', name: "ANDURIL INDUSTRIES  INC.", contracts: true },
  { slug: 'archer-western-federal-jv', name: "ARCHER WESTERN FEDERAL JV", contracts: true },
  { slug: 'arcticom-llc', name: "ARCTICOM, LLC", contracts: true },
  { slug: 'artel-llc', name: "ARTEL LLC", contracts: true },
  { slug: 'at-and-t-technical-services-company-inc', name: "AT&T TECHNICAL SERVICES COMPANY, INC", contracts: true },
  { slug: 'atkins-black-and-veatch-fsb-jv', name: "ATKINS - BLACK & VEATCH - FSB JV", contracts: true },
  { slug: 'atlantic-diving-supply-inc', name: "ATLANTIC DIVING SUPPLY, INC.", contracts: true },
  { slug: 'avion-solutions-inc', name: "AVION SOLUTIONS, INC.", contracts: true },
  { slug: 'axon-enterprise-inc', name: "AXON ENTERPRISE, INC.", contracts: true },
  { slug: 'baker-stanley-cardno-jv', name: "BAKER-STANLEY-CARDNO JV", contracts: true },
  { slug: 'bastion-technologies-inc', name: "BASTION TECHNOLOGIES, INC.", contracts: true },
  { slug: 'becton-dickinson-and-co', name: "BECTON, DICKINSON AND CO", contracts: true },
  { slug: 'behavioral-systems-southwest-inc', name: "BEHAVIORAL SYSTEMS SOUTHWEST INC", contracts: true },
  { slug: 'bravium-consulting-inc', name: "BRAVIUM CONSULTING INC.", contracts: true },
  { slug: 'burns-and-mcdonnell-engineering-company-inc', name: "BURNS & MCDONNELL ENGINEERING COMPANY, INC.", contracts: true },
  { slug: 'c2-technologies-inc', name: "C2 TECHNOLOGIES, INC.", contracts: true },
  { slug: 'caddell-construction-co-de-llc', name: "CADDELL CONSTRUCTION CO. (DE), LLC", contracts: true },
  { slug: 'calloway-and-associates-inc', name: "CALLOWAY & ASSOCIATES, INC", contracts: true },
  { slug: 'cardno-gs-aecom-pacific-jv', name: "CARDNO GS - AECOM PACIFIC JV", contracts: true },
  { slug: 'carley-corporation', name: "CARLEY CORPORATION", contracts: true },
  { slug: 'cda-inc', name: "CDA INC", contracts: true },
  { slug: 'celerity-government-solutions-llc', name: "CELERITY GOVERNMENT SOLUTIONS LLC", contracts: true },
  { slug: 'cerner-corporation', name: "CERNER CORPORATION", contracts: true },
  { slug: 'chemring-group-plc', name: "CHEMRING GROUP PLC", contracts: true },
  { slug: 'chromologic-llc', name: "CHROMOLOGIC LLC", contracts: true },
  { slug: 'cisco-systems-inc', name: "CISCO SYSTEMS INC", contracts: true },
  { slug: 'citizant-inc', name: "CITIZANT, INC.", contracts: true },
  { slug: 'clark-construction-llc', name: "CLARK CONSTRUCTION LLC", contracts: true },
  { slug: 'cliftonlarsonallen-llp', name: "CLIFTONLARSONALLEN LLP", contracts: true },
  { slug: 'curtiss-wright-electro-mechanical-corp', name: "CURTISS-WRIGHT ELECTRO-MECHANICAL CORP", contracts: true },
  { slug: 'custom-lawn-service-inc', name: "CUSTOM LAWN SERVICE, INC.", contracts: true },
  { slug: 'data-systems-analysts-inc', name: "DATA SYSTEMS ANALYSTS INC", contracts: true },
  { slug: 'day-and-zimmermann-lone-star-llc', name: "DAY & ZIMMERMANN LONE STAR LLC", contracts: true },
  { slug: 'dcs-corporation', name: "DCS CORPORATION", contracts: true },
  { slug: 'dell-technologies-inc', name: "DELL TECHNOLOGIES INC.", contracts: true },
  { slug: 'deloitte-and-touche-llp', name: "DELOITTE & TOUCHE LLP", contracts: true },
  { slug: 'depuy-synthes-sales-inc', name: "DEPUY SYNTHES SALES INC", contracts: true },
  { slug: 'dev-technology-group-inc', name: "DEV TECHNOLOGY GROUP INC", contracts: true },
  { slug: 'dhpc-technologies-inc', name: "DHPC TECHNOLOGIES, INC.", contracts: true },
  { slug: 'digital-mobilizations-llc', name: "DIGITAL MOBILIZATIONS LLC", contracts: true },
  { slug: 'directviz-solutions-llc', name: "DIRECTVIZ SOLUTIONS, LLC", contracts: true },
  { slug: 'dlt-solutions-llc', name: "DLT SOLUTIONS, LLC", contracts: true },
  { slug: 'donjon-marine-co-llc', name: "DONJON MARINE CO., LLC", contracts: true },
  { slug: 'enterra-holdings-ltd', name: "ENTERRA HOLDINGS LTD", contracts: true },
  { slug: 'envirovantage-inc', name: "ENVIROVANTAGE, INC.", contracts: true },
  { slug: 'epsilon-c5i-inc', name: "EPSILON C5I, INC", contracts: true },
  { slug: 'ernst-and-young-llp', name: "ERNST & YOUNG LLP", contracts: true },
  { slug: 'everfox-llc', name: "EVERFOX LLC", contracts: true },
  { slug: 'fairwinds-technologies-llc', name: "FAIRWINDS TECHNOLOGIES LLC", contracts: true },
  { slug: 'federal-staffing-resources-llc', name: "FEDERAL STAFFING RESOURCES, LLC", contracts: true },
  { slug: 'first-coast-security-solutions-inc', name: "FIRST COAST SECURITY SOLUTIONS, INC.", contracts: true },
  { slug: 'forrester-research-inc', name: "FORRESTER RESEARCH, INC.", contracts: true },
  { slug: 'fujifilm-healthcare-americas-corp', name: "FUJIFILM HEALTHCARE AMERICAS CORP", contracts: true },
  { slug: 'g-d-arab-limited-company', name: "G D ARAB LIMITED COMPANY", contracts: true },
  { slug: 'gartner-inc', name: "GARTNER, INC.", contracts: true },
  { slug: 'geocomp-inc', name: "GEOCOMP, INC.", contracts: true },
  { slug: 'georgia-tech-applied-research-corp', name: "GEORGIA TECH APPLIED RESEARCH CORP", contracts: true },
  { slug: 'georgia-tech-research-corp', name: "GEORGIA TECH RESEARCH CORP", contracts: true },
  { slug: 'golden-svcs-llc', name: "GOLDEN SVCS, LLC", contracts: true },
  { slug: 'granite-obayashi-2-a-joint-venture', name: "GRANITE-OBAYASHI 2, A JOINT VENTURE", contracts: true },
  { slug: 'herrick-technology-laboratories-inc', name: "HERRICK TECHNOLOGY LABORATORIES INC.", contracts: true },
  { slug: 'hhi-corporation', name: "HHI CORPORATION", contracts: true },
  { slug: 'hrl-laboratories-llc', name: "HRL LABORATORIES, LLC", contracts: true },
  { slug: 'idacorp-inc', name: "IDACORP, INC.", contracts: true },
  { slug: 'idemia-national-security-solutions-llc', name: "IDEMIA NATIONAL SECURITY SOLUTIONS LLC", contracts: true },
  { slug: 'ihrc-incorporated', name: "IHRC, INCORPORATED", contracts: true },
  { slug: 'inova-health-care-services', name: "INOVA HEALTH CARE SERVICES", contracts: true },
  { slug: 'inserso-corporation', name: "INSERSO CORPORATION", contracts: true },
  { slug: 'intuitive-research-and-technology-corporation', name: "INTUITIVE RESEARCH AND TECHNOLOGY CORPORATION", contracts: true },
  { slug: 'it-concepts-inc', name: "IT CONCEPTS, INC.", contracts: true },
  { slug: 'jacobs-engineering-group-inc', name: "JACOBS ENGINEERING GROUP INC", contracts: true },
  { slug: 'johnson-controls-fire-protection-lp', name: "JOHNSON CONTROLS FIRE PROTECTION LP", contracts: true },
  { slug: 'johnson-controls-security-solutions-llc', name: "JOHNSON CONTROLS SECURITY SOLUTIONS LLC", contracts: true },
  { slug: 'jtf-business-systems-corporation', name: "JTF BUSINESS SYSTEMS CORPORATION", contracts: true },
  { slug: 'kelly-services-inc', name: "KELLY SERVICES, INC.", contracts: true },
  { slug: 'kipper-tool-company', name: "KIPPER TOOL COMPANY", contracts: true },
  { slug: 'kitco-llc', name: "KITCO LLC", contracts: true },
  { slug: 'l3harris-technologies-inc', name: "L3HARRIS TECHNOLOGIES, INC", contracts: true },
  { slug: 'l3harris-technologies-integrated-systems-l-p', name: "L3HARRIS TECHNOLOGIES INTEGRATED SYSTEMS L.P.", contracts: true },
  { slug: 'logistics-management-institute', name: "LOGISTICS MANAGEMENT INSTITUTE", contracts: true },
  { slug: 'luhr-crosby-llc', name: "LUHR CROSBY, LLC", contracts: true },
  { slug: 'lumen-technologies-government-solutions-inc', name: "LUMEN TECHNOLOGIES GOVERNMENT SOLUTIONS, INC.", contracts: true },
  { slug: 'mckesson-corporation', name: "MCKESSON CORPORATION", contracts: true },
  { slug: 'mdpac-jv', name: "MDPAC JV", contracts: true },
  { slug: 'metaphase-consulting-llc', name: "METAPHASE CONSULTING LLC", contracts: true },
  { slug: 'metro-logics-inc', name: "METRO LOGICS INC", contracts: true },
  { slug: 'microsoft-corporation', name: "MICROSOFT CORPORATION", contracts: true },
  { slug: 'mn-bmcd-se-jv', name: "MN-BMCD SE JV", contracts: true },
  { slug: 'monsanto-company', name: "MONSANTO COMPANY", contracts: true },
  { slug: 'nammo-as', name: "NAMMO AS", contracts: true },
  { slug: 'nelson-refrigeration-inc', name: "NELSON REFRIGERATION INC", contracts: true },
  { slug: 'noblis-msd-llc', name: "NOBLIS MSD LLC", contracts: true },
  { slug: 'oasis-systems-llc', name: "OASIS SYSTEMS, LLC", contracts: true },
  { slug: 'ortho-clinical-diagnostics-inc', name: "ORTHO-CLINICAL DIAGNOSTICS, INC", contracts: true },
  { slug: 'parker-hannifin-corporation', name: "PARKER-HANNIFIN CORPORATION", contracts: true },
  { slug: 'peterson-farms-inc', name: "PETERSON FARMS INC", contracts: true },
  { slug: 'planned-systems-international-inc', name: "PLANNED SYSTEMS INTERNATIONAL INC", contracts: true },
  { slug: 'prime-ae-group-inc', name: "PRIME AE GROUP, INC.", contracts: true },
  { slug: 'puget-sound-energy-inc', name: "PUGET SOUND ENERGY INC", contracts: true },
  { slug: 'r3-strategic-support-group-inc', name: "R3 STRATEGIC SUPPORT GROUP INC", contracts: true },
  { slug: 'readyone-industries-inc', name: "READYONE INDUSTRIES INC", contracts: true },
  { slug: 'richard-e-pierson-construction-co-inc', name: "RICHARD E PIERSON CONSTRUCTION CO INC", contracts: true },
  { slug: 'salvation-army-the', name: "SALVATION ARMY, THE", contracts: true },
  { slug: 'schneider-electric-se', name: "SCHNEIDER ELECTRIC SE", contracts: true },
  { slug: 'science-applications-international-corporation', name: "SCIENCE APPLICATIONS INTERNATIONAL CORPORATION", contracts: true },
  { slug: 'seacorp-llc', name: "SEACORP, LLC", contracts: true },
  { slug: 'sehlke-consulting-llc', name: "SEHLKE CONSULTING LLC", contracts: true },
  { slug: 'senture-llc', name: "SENTURE LLC", contracts: true },
  { slug: 'siemens-industry-inc', name: "SIEMENS INDUSTRY INC", contracts: true },
  { slug: 'sig-sauer-inc', name: "SIG SAUER INC.", contracts: true },
  { slug: 'space-exploration-technologies-corp', name: "SPACE EXPLORATION TECHNOLOGIES CORP.", contracts: true },
  { slug: 'sri-international', name: "SRI INTERNATIONAL", contracts: true },
  { slug: 'srs-critical-infrastructure-security-llc', name: "SRS CRITICAL INFRASTRUCTURE SECURITY LLC", contracts: true },
  { slug: 'strategic-analysis-inc', name: "STRATEGIC ANALYSIS, INC.", contracts: true },
  { slug: 'systems-planning-and-analysis-inc', name: "SYSTEMS PLANNING AND ANALYSIS, INC.", contracts: true },
  { slug: 'tetra-tech-inc', name: "TETRA TECH, INC.", contracts: true },
  { slug: 'textron-systems-corp', name: "TEXTRON SYSTEMS CORP", contracts: true },
  { slug: 'the-kace-company-llc', name: "THE KACE COMPANY, LLC.", contracts: true },
  { slug: 'the-leland-stanford-junior-university', name: "THE LELAND STANFORD JUNIOR UNIVERSITY", contracts: true },
  { slug: 'the-urban-institute', name: "THE URBAN INSTITUTE", contracts: true },
  { slug: 'thundercat-technology-llc', name: "THUNDERCAT TECHNOLOGY  LLC", contracts: true },
  { slug: 'transdigm-group-incorporated', name: "TRANSDIGM GROUP INCORPORATED", contracts: true },
  { slug: 'trustees-of-the-colorado-school-of-mines', name: "TRUSTEES OF THE COLORADO SCHOOL OF MINES", contracts: true },
  { slug: 'ultra-electronics-advanced-tactical-systems-inc', name: "ULTRA ELECTRONICS ADVANCED TACTICAL SYSTEMS INC", contracts: true },
  { slug: 'university-of-arizona', name: "UNIVERSITY OF ARIZONA", contracts: true },
  { slug: 'university-of-southern-california', name: "UNIVERSITY OF SOUTHERN CALIFORNIA", contracts: true },
  { slug: 'university-of-washington', name: "UNIVERSITY OF WASHINGTON", contracts: true },
  { slug: 'vanguard-inspection-services', name: "VANGUARD INSPECTION SERVICES", contracts: true },
  { slug: 'versar-security-systems-llc', name: "VERSAR SECURITY SYSTEMS, LLC", contracts: true },
  { slug: 'vertex-aerospace-llc', name: "VERTEX AEROSPACE LLC", contracts: true },
  { slug: 'virginia-tech-applied-research-corporation', name: "VIRGINIA TECH APPLIED RESEARCH CORPORATION", contracts: true },
  { slug: 'w-r-systems-ltd', name: "W R SYSTEMS LTD.", contracts: true },
  { slug: 'walsh-turner-jv-ii', name: "WALSH - TURNER JV II", contracts: true },
  { slug: 'whitman-requardt-and-associates-llp', name: "WHITMAN REQUARDT & ASSOCIATES LLP", contracts: true },
  { slug: 'wisconsin-ordnance-works-ltd', name: "WISCONSIN ORDNANCE WORKS LTD", contracts: true },
  { slug: 'woods-hole-oceanographic-institution', name: "WOODS HOLE OCEANOGRAPHIC INSTITUTION", contracts: true },
  { slug: 'xator-llc', name: "XATOR LLC", contracts: true },
];

/**
 * Listed although it does NOT pass the completeness check: Google indexes it today, and the brief was to keep
 * the pages it has. It has no award actions in the latest 12 months. Profile only.
 */
const KEPT_CONTRACTORS: readonly ListedContractor[] = [
  { slug: 'jacobs-technology-inc', name: 'JACOBS TECHNOLOGY INC', contracts: false },
];

export const KEPT_CONTRACTOR_SLUGS: readonly string[] = KEPT_CONTRACTORS.map((c) => c.slug);

export const LISTED_CONTRACTORS: readonly ListedContractor[] = [...COMPLETE_CONTRACTORS, ...KEPT_CONTRACTORS]
  .sort((a, b) => (a.slug < b.slug ? -1 : 1));

/** Every listed contractor path, in list order. */
export const LISTED_CONTRACTOR_PATHS: readonly string[] = LISTED_CONTRACTORS.flatMap((c) => [
  `/contractors/${c.slug}`,
  ...(c.contracts ? [`/contractors/${c.slug}/contracts`] : []),
]);

const LISTED = new Set(LISTED_CONTRACTOR_PATHS);

const HELD_FAMILIES: readonly RegExp[] = [
  /^\/contractors\/[^/]+(\/.*)?$/,
  /^\/forecasts\/[^/]+$/,
  /^\/offices\/[^/]+$/,
  /^\/opportunity\/[^/]+$/,
  /^\/psc\/[^/]+$/,
  /^\/naics\/[^/]+\/[^/]+$/,
  /^\/set-aside\/[^/]+\/[^/]+$/,
];

/** Held from Google: a page of a held family that the list does not name. */
export function isHeldFromGoogle(path: string): boolean {
  if (LISTED.has(path)) return false;
  return HELD_FAMILIES.some((re) => re.test(path));
}

/** Google-only hold. No `index` key at this level: that would emit a general robots tag and hide the page from Bing. */
export const GOOGLE_HOLD = { googleBot: { index: false, follow: true } } satisfies Metadata['robots'];

/** The robots value for a page of a held family: undefined (indexable) when listed, else the Google-only hold. */
export function googleRobots(path: string): Metadata['robots'] {
  return isHeldFromGoogle(path) ? GOOGLE_HOLD : undefined;
}
