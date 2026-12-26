/**
 * Record checks: Mindy reads a USAspending contract record critically instead of repeating it.
 *
 * USAspending records carry real mistakes: a product code on a maintenance contract, a place of performance that is
 * the vendor's own town, a "recipient" that is a reporting placeholder, an offer count of 999. A model handed the
 * record as "the record" trusts it, and in the record-error test (scripts/record-errors-eval) Haiku caught FEWER
 * errors with Mindy's award detail (8 of 28) than with the bare record (17 of 28).
 *
 * Every check here only says two facts in the record disagree. It never overwrites the recorded value: it reports
 * recorded vs likely, side by side, with the evidence and a confidence. Pure and deterministic; no network.
 *
 * Fields NOT checked are listed in `passed_through` so a host never presents them as verified.
 */

export const RECORD_CHECKS_VERSION = 'record-checks-v4';

export interface RecordCheckInput {
  description: string | null;
  naicsCode: string | null;
  naicsDescription?: string | null;
  pscCode: string | null;
  pscDescription?: string | null;
  recipientName: string | null;
  recipientCity?: string | null;
  recipientState?: string | null;
  popCity?: string | null;
  popState?: string | null;
  awardingOffice?: string | null;
  offersReceived?: number | null;
}

export type RecordCheckField = 'psc' | 'naics' | 'codes' | 'place_of_performance' | 'recipient' | 'number_of_offers';

export interface RecordCheck {
  field: RecordCheckField;
  /** conflict = two facts in the record disagree; masked = not a real entity; placeholder = a filler value. */
  status: 'conflict' | 'masked' | 'placeholder';
  rule: string;
  recorded: string;
  /** What the evidence points to, or null when the record does not say. Never written back over `recorded`. */
  likely: string | null;
  evidence: string;
  confidence: 'high' | 'medium' | 'low';
}

export interface RecordChecks {
  version: string;
  /** Fields Mindy compared against other facts in the record. */
  checked: string[];
  /**
   * Fields Mindy would check but could not, because the record does not report them (or reports nothing to compare
   * them with). Unknown, never "checked and clean" (rule 5).
   */
  not_checked: string[];
  /** Fields shown exactly as USAspending reports them, not verified. */
  passed_through: string[];
  issues: RecordCheck[];
}

export const CHECKED_FIELDS = ['naics', 'psc', 'place_of_performance', 'recipient', 'number_of_offers'] as const;
export const PASSED_THROUGH_FIELDS = [
  'obligated', 'ceiling', 'period_of_performance', 'set_aside', 'extent_competed', 'parent_vehicle', 'awarding_office', 'recipient_uei',
] as const;

const up = (s: string | null | undefined) => ` ${String(s ?? '').toUpperCase().replace(/[^A-Z0-9&/ ]+/g, ' ').replace(/\s+/g, ' ').trim()} `;
const has = (text: string, words: RegExp) => words.test(text);

/** NAICS sectors (first two digits) that cannot sensibly go with a PSC family. Conservative on purpose. */
const PSC_EXCLUDES: Array<[RegExp, string, string[]]> = [
  [/^\d/, 'a product code', ['56', '61', '62', '71', '72', '92']],
  [/^(D|70)/, 'an IT code', ['11', '21', '23', '31', '32', '62', '72']],
  [/^S/, 'a utilities/housekeeping code', ['11', '31', '32', '33', '51', '61', '62']],
  [/^[YZ]/, 'a construction or real-property code', ['11', '31', '32', '42', '51', '61', '62', '72']],
  [/^Q/, 'a medical-services code', ['11', '21', '23', '31', '32', '51']],
  [/^J/, 'an equipment-maintenance code', ['11', '51', '61', '62', '72']],
  [/^[AB]/, 'an R&D or study code', ['11', '21', '23', '42', '56', '72']],
  [/^V/, 'a transportation code', ['23', '33', '51', '61']],
  [/^U/, 'an education/training code', ['11', '23', '31', '32', '33', '42']],
  [/^C/, 'an architect-engineer code', ['31', '32', '33', '42', '51', '61', '62', '72']],
  [/^N/, 'an equipment-installation code', ['11', '61', '62', '72']],
  [/^G/, 'a social-services code', ['23', '33']],
  [/^F/, 'a natural-resources code', ['31', '32', '33', '42', '44', '45', '51', '52', '72']],
];

/**
 * PSC families that an otherwise-excluded NAICS sector legitimately SUPPLIES: the industry that sells, makes or delivers
 * that product or service. Held-out FY2026 false alarms (2026-12-06): alarm systems from a security-systems firm,
 * blood from a blood bank, training aids from a training firm, field medics from wildfire support, medical software
 * from a software publisher.
 */
const SUPPLIER_PAIRS: Array<[RegExp, RegExp]> = [
  [/^63/, /^5616/], // alarm, signal and security detection systems ← security systems services
  [/^650/, /^6219/], // blood and blood products ← blood and organ banks
  [/^69/, /^611/], // training aids and devices ← training providers
  [/^Q/, /^1153/], // medical services ← support activities for forestry (wildfire incident medics)
  [/^Q/, /^(5112|5132|5131)/], // medical support ← software publishers (clinical software)
];

const MAINTENANCE = / (MAINTENANCE|PREVENTIVE|PREVENTATIVE|SERVICE PLAN|SERVICE AGREEMENT|SUPPORT RENEWAL) /;
/** Words that make it a mixed buy (goods + upkeep), where a product code is defensible. */
const PRODUCT_WORDS = / (PURCHASE|BUY|PROCURE|ACQUIRE|ACQUISITION OF|REPLACEMENT|NEW|PARTS|KITS?|REAGENTS?|CONSUMABLES?|SUPPLIES|RENTAL|LEASE|SERVERS|HW|HARDWARE AND|AND HARDWARE|EQUIPMENT AND) /;

/** Strong terms in a description and the PSC families that fit them. A term outside its families is a conflict. */
const TERM_PSC: Array<{ term: RegExp; fits: RegExp; likely: string; label: string; unless?: RegExp }> = [
  { term: / AMBULANCE /, fits: /^(V2|Q|6910|2310|2320)/, likely: 'V225 (ambulance service)', label: 'ambulance' },
  // A headset is also a medical or radio device (audiometer, aviation, two-way radio): those codes fit too.
  { term: / (LAPTOPS?|DESKTOPS?|NOTEBOOK COMPUTERS?|HEADSETS?) /, fits: /^(70|7E|7J|7K|58|59|65|DG|DE|DF|J070|J058)/, likely: '7E20 (end-user hardware)', label: 'end-user computers', unless: / (SERVERS?|MAINFRAMES?|HIGH PERFORMANCE|AUDIOMETER|AUDIOMETRIC|HEARING|MEDICAL|AVIATION|RADIO) / },
  // 7B21 = mainframe, 7B22 = servers (src/data/psc-codes.json): laptops there are a conflict unless servers are bought too.
  // A general food buy that includes dairy ("FOOD & DAIRY PRODUCTS") may sit under any subsistence code.
  { term: / (MILK|DAIRY|CHEESE|YOGURT|BUTTER) /, fits: /^(8910|8940|8970)/, likely: '8910 (dairy foods and eggs)', label: 'dairy', unless: / (FOOD|FOODS|GROCERY|GROCERIES|SUBSISTENCE|PRODUCE|PROVISIONS) / },
  // Held-out misses (2026-12-06): items named outright under a PSC family that cannot hold them.
  { term: / (UNIFORMS?|CLOTHING|BOOTS) /, fits: /^(84|S2|J084|K084|L084|72|R4)/, likely: 'an 84xx clothing code', label: 'uniforms or clothing', unless: / (UNIFORM (PROCEDURES?|GUIDANCE|CODE|STANDARDS?|RESOURCE)) / },
  { term: / LOCKERS? /, fits: /^(71|56|Y|Z|C|J|N|K|W|E|39|54)/, likely: '7125 (cabinets, lockers, bins and shelving)', label: 'lockers' },
  { term: / (FERRETS?|MICE|RATS|RABBITS?|PRIMATES?|MONKEYS?|SWINE|GUINEA PIGS?|LIVE ANIMALS?) /, fits: /^(88|A|B|Q|F|J|S|6640)/, likely: '8820 (live animals, not for food)', label: 'live animals' },
  { term: / (COMMUNICATIONS? SUITES?|COMMUNICATIONS? SYSTEMS?|RADIO SYSTEMS?) /, fits: /^(58|59|70|7|D|J0|K0|L0|N0|H|A|B|R|6|Y|Z|C)/, likely: 'a 58xx communication equipment code', label: 'communication equipment' },
  { term: / (NATURAL GAS|PROPANE) /, fits: /^(S1|9130|9135|9140|6830|Y|Z|C|J|N|4520|4410|4430)/, likely: 'S111 (gas utilities)', label: 'gas' },
  { term: / (SEWER|WASTEWATER|SEPTIC) /, fits: /^(Y|Z|S1|S2|F|C|J|N|4610|4320|56)/, likely: 'Y1NE/Z2NE (sewage and waste facilities)', label: 'sewer' },
  { term: / TREE PLANTING /, fits: /^(F005|F099|F0)/, likely: 'F005 (tree planting)', label: 'tree planting' },
  // Fresh v4 head-to-head misses (2026-12-14, docs/benchmarks/runs/2026-12-14/fresh-v4): the vocabulary was too
  // narrow to hold a C-RAM trainer cyber update (PSC 4220 marine lifesaving/diving, the SOE TLS vehicle default) or
  // a manual-revision subscription (PSC J015 airframe maintenance). Printed matter fits every cyber record.
  { term: / (CYBER|CYBERSECURITY|CYBER SECURITY) /, fits: /^(D|70|U|76)/, likely: 'DJ01 (IT and telecom - security and compliance support services)', label: 'cyber' },
  { term: / (TECHNICAL PUBLICATIONS?|PUBLICATIONS? (?:SUBSCRIPTION|REVISION))/, fits: /^(D|76)/, likely: '7610 (books and pamphlets) or a D* (data services) code', label: 'technical publications' },
];
/** Narrow PSCs whose own meaning a term rules out (e.g. tree THINNING for tree PLANTING). */
const TERM_EXCLUDES: Array<{ term: RegExp; psc: RegExp; likely: string; label: string }> = [
  { term: / TREE PLANTING /, psc: /^F014/, likely: 'F005 (tree planting)', label: 'tree planting coded as tree thinning' },
  { term: / (LAPTOPS?|DESKTOPS?|HEADSETS?) /, psc: /^7B20/, likely: '7E20 (end-user hardware)', label: 'end-user computers coded as high-performance computing' },
];

/**
 * Items named in the description and the NAICS industries that can make or sell them. `fits` = the only industries that
 * fit; `excludes` = industries that cannot (when the fitting set is too wide to list). `onlyPsc` limits a term to records
 * whose PSC already says what kind of buy it is (meat words in a subsistence order, not in a USDA grant title).
 */
const TERM_NAICS: Array<{ term: RegExp; fits?: RegExp; excludes?: RegExp; onlyPsc?: RegExp; likely: string; label: string }> = [
  { term: / (BEEF|PORK|CHICKEN|CKN|POULTRY|TURKEY|BACON|SAUSAGES?|VEAL|LAMB|MEAT|MEATS) /, onlyPsc: /^89/, fits: /^(3116|4244|7223|7225|311999)/, likely: '3116xx (meat and poultry processing) or 4244xx (grocery wholesale)', label: 'meat or poultry' },
  { term: / (MEDICAL CODING|MEDICAL BILLING|CODING AND BILLING) /, excludes: /^5415/, likely: '561410 / 541219 (document preparation, billing services)', label: 'medical coding or billing' },
  // Only a furniture PURCHASE (a product PSC): office movers (4842) legitimately install systems furniture (N071).
  { term: / FURNITURE /, onlyPsc: /^\d/, excludes: /^(48|49|52|61|62|71|72)/, likely: '337xxx (furniture manufacturing) or 4232xx (furniture wholesale)', label: 'furniture' },
  // Fresh v4 head-to-head misses (2026-12-14): publication subscriptions are publishing, information or trade work,
  // never transportation-equipment manufacturing; structured cabling installation is electrical-contracting work
  // (238210), never a wired-carrier industry (5171xx). No clean record in any labelled set matches either term.
  { term: / (TECHNICAL PUBLICATIONS?|PUBLICATIONS? (?:SUBSCRIPTION|REVISION))/, fits: /^(51|52|54|56|42|45|61)/, likely: '513130 (book publishers)', label: 'technical publications' },
  { term: / (CABLING|CABLE INSTALLATION) /, excludes: /^517/, likely: '238210 (electrical contractors and other wiring installation contractors)', label: 'structured cabling installation' },
];

const IT_WORDS =/ (SOFTWARE|SAAS|APPLICATION|APPLICATIONS|APP|DATABASE|DATA SYSTEM|RECORDS SYSTEM|ELECTRONIC|SYSTEM|SYSTEMS|PLATFORM|LICENSE|LICENSES|SUBSCRIPTION|PORTAL|WEB|IT|CLOUD|HOSTING|HELP DESK) /;
/** Delivery that is not at the site named: the vendor's own town is then a plausible place of performance. */
// Case and record review by consultants (SSA medical consultants reviewing disability files) and in-home studies are
// done where the reviewer or patient is, not at the office named (held-out false alarms, 2026-12-06).
const REMOTE_WORDS = / (REMOTE|REMOTELY|VIRTUAL|VIRTUALLY|TELEWORK|OFF SITE|OFFSITE|OFF PREMISES|HOSTED|TELEHEALTH|TELEMEDICINE|IN HOME|MEDICAL CONSULTANTS?|CONSULTATIVE|CASE REVIEWS?|FILE REVIEWS?|RECORD REVIEWS?|DISABILITY ADJUDICATION) /;
const RESEARCH_WORDS = / (RESEARCH|R&D|R ?D|DEVELOP|DEVELOPMENT|STUDY|STUDIES|PROTOTYPE|SBIR|STTR|EXPERIMENT|SCIENCE|SCIENTIFIC|TECHNOLOGY|TEST|TESTING|EVALUATION|ANALYSIS|INVESTIGAT|LAB|LABORATORY|SURVEY|ASSESSMENT|MODEL|INNOVATION|PILOT) /;
const STAFFING_WORDS = / (SPECIALISTS?|STAFF|STAFFING|SUPPORT SERVICES|ANALYSTS?|ADMINISTRATIVE|PROGRAM MANAGEMENT|PMO|CONSULTANTS?|COORDINATORS?) /;
const INFRA_WORDS = / (SEWER|WASTEWATER|ROAD|ROADS|BRIDGE|BRIDGES|DAM|WATER LINE|WATER MAIN|HIGHWAY|PIPELINE|CULVERT|RUNWAY|TRAIL|LEVEE) /;
const BUILDING_WORDS = / (BUILDING|BLDG|OFFICE|FACILITY|HQ|HEADQUARTERS|ROOF|HVAC|INTERIOR|RENOVAT) /;

function codeChecks(i: RecordCheckInput): RecordCheck[] {
  const out: RecordCheck[] = [];
  const psc = String(i.pscCode ?? '').toUpperCase().trim();
  const naics = String(i.naicsCode ?? '').trim();
  const d = up(i.description);
  const pscLabel = `${psc}${i.pscDescription ? ` (${i.pscDescription})` : ''}`;
  const naicsLabel = `${naics}${i.naicsDescription ? ` (${i.naicsDescription})` : ''}`;

  if (psc && naics) {
    const sector = naics.slice(0, 2);
    const hit = PSC_EXCLUDES.find(([re, , bad]) => re.test(psc) && bad.includes(sector));
    const supplier = SUPPLIER_PAIRS.some(([p, n]) => p.test(psc) && n.test(naics));
    if (hit && !supplier) out.push({
      field: 'codes', status: 'conflict', rule: 'psc_naics_sector', recorded: `PSC ${pscLabel}; NAICS ${naicsLabel}`, likely: null,
      evidence: `PSC ${psc} is ${hit[1]}, which does not go with NAICS sector ${sector}; one of the two codes is wrong.`, confidence: 'medium',
    });
  }
  // Utility NAICS that contradicts the utility named. Needs no PSC (Codex on #3071).
  if (/^2211/.test(naics) && / (NATURAL GAS|GAS SERVICE|GAS UTILIT) /.test(d) && !/ ELECTRIC/.test(d)) out.push({
    field: 'naics', status: 'conflict', rule: 'utility_naics_mismatch', recorded: naicsLabel, likely: '221210 (natural gas distribution)',
    evidence: 'The description is natural gas service, but NAICS 2211xx is electric power.', confidence: 'high',
  });
  if (/^2212/.test(naics) && / ELECTRIC/.test(d) && !/ GAS /.test(d)) out.push({
    field: 'naics', status: 'conflict', rule: 'utility_naics_mismatch', recorded: naicsLabel, likely: '221122 (electric power distribution)',
    evidence: 'The description is electric service, but NAICS 2212xx is natural gas.', confidence: 'high',
  });
  // The item named outright under a NAICS industry that cannot make or sell it (held-out misses, 2026-12-06: beef and
  // chicken coded to bakeries, medical coding to custom programming, furniture to air-transport support).
  for (const t of TERM_NAICS) {
    if (naics && has(d, t.term) && (!t.onlyPsc || t.onlyPsc.test(psc)) && (t.fits ? !t.fits.test(naics) : t.excludes!.test(naics))) out.push({
      field: 'naics', status: 'conflict', rule: 'term_outside_naics_family', recorded: naicsLabel, likely: t.likely,
      evidence: `The description names ${t.label}, which NAICS ${naics} does not cover.`, confidence: 'medium',
    });
  }
  if (!psc || !d.trim()) return out;

  // Maintenance of equipment coded as a product (digit PSC), management support (R) or a clinical service (Q).
  // IT product codes (7xxx) include perpetual-license software, and their support renewals are coded both ways in
  // practice (held-out: IBM Cognos maintenance on 7C20, AI software maintenance on 7B22), so they are not flagged.
  // A maintenance TRUCK (vehicle PSC 23xx whose description names a body, chassis, GVWR or crane) is a product
  // (fresh false alarm, 2026-12-11: "4X2 MAINTENANCE WITH CRANE, 11 FT BODY, 25000-26000 LBS GVWR").
  const vehicleSpec = /^23/.test(psc) && / (GVWR|CHASSIS|BODY|CRANE|TRUCK|TRUCKS|VAN|VANS) /.test(d);
  if (has(d, MAINTENANCE) && !has(d, PRODUCT_WORDS) && !vehicleSpec && /^(\d|R|Q)/.test(psc) && !/^(R4|R6|7)/.test(psc)) {
    out.push({
      field: 'psc', status: 'conflict', rule: 'maintenance_coded_as_product_or_support', recorded: pscLabel,
      likely: 'a J (equipment maintenance) or DG/DE (IT support) code',
      evidence: `The description is maintenance or repair work ("${String(i.description).slice(0, 90)}"), but PSC ${psc} is ${/^\d/.test(psc) ? 'a product code' : /^Q/.test(psc) ? 'a clinical-services code' : 'a management-support code'}.`,
      confidence: 'medium',
    });
  }
  for (const t of TERM_EXCLUDES) {
    if (has(d, t.term) && t.psc.test(psc)) out.push({
      field: 'psc', status: 'conflict', rule: 'term_excluded_by_psc', recorded: pscLabel, likely: t.likely,
      evidence: `The description names ${t.label.split(' coded as ')[0]}, but PSC ${psc} means ${t.label.split(' coded as ')[1]}.`, confidence: 'high',
    });
  }
  // A strong term can be the SUBJECT of IT work ("software for dairy inspection records"): an IT code with IT words in
  // the description is not a term conflict (Codex pre-check on #3071).
  const itWork = /^(7A|7B|7E|7J|7K|D|70)/.test(psc) && has(d, IT_WORDS);
  for (const t of TERM_PSC) {
    if (!itWork && has(d, t.term) && !(t.unless && has(d, t.unless)) && !t.fits.test(psc) && !out.some((o) => o.field === 'psc')) out.push({
      field: 'psc', status: 'conflict', rule: 'term_outside_psc_family', recorded: pscLabel, likely: t.likely,
      evidence: `The description names ${t.label}, which PSC ${psc} does not cover.`, confidence: 'medium',
    });
  }
  // Infrastructure work coded as building construction (Y1A*/Z1A*/Z2A* = office buildings).
  if (/^(Y1A|Z1A|Z2A)/.test(psc) && has(d, INFRA_WORDS) && !has(d, BUILDING_WORDS)) out.push({
    field: 'psc', status: 'conflict', rule: 'infrastructure_coded_as_building', recorded: pscLabel, likely: 'a Y1/Z1/Z2 code for the structure named',
    evidence: `The description names infrastructure work, but PSC ${psc} is construction or maintenance of office buildings.`, confidence: 'medium',
  });
  // R&D codes (PSC A* and NAICS 5417) on staffing or support work with no research words at all.
  if (/^A/.test(psc) && /^5417/.test(naics) && has(d, STAFFING_WORDS) && !has(d, RESEARCH_WORDS)) out.push({
    field: 'codes', status: 'conflict', rule: 'rd_code_on_support_work', recorded: `PSC ${pscLabel}; NAICS ${naicsLabel}`, likely: 'a professional-support code (R4xx / NAICS 5416 or 5419)',
    evidence: 'Both codes are research and development, but the description is staffing or support work with nothing about research.', confidence: 'low',
  });
  return out;
}

const STATES: Record<string, string> = {
  ALABAMA: 'AL', ALASKA: 'AK', ARIZONA: 'AZ', ARKANSAS: 'AR', CALIFORNIA: 'CA', COLORADO: 'CO', CONNECTICUT: 'CT', DELAWARE: 'DE', FLORIDA: 'FL',
  HAWAII: 'HI', IDAHO: 'ID', ILLINOIS: 'IL', INDIANA: 'IN', IOWA: 'IA', KANSAS: 'KS', KENTUCKY: 'KY', LOUISIANA: 'LA', MAINE: 'ME', MARYLAND: 'MD',
  MASSACHUSETTS: 'MA', MICHIGAN: 'MI', MINNESOTA: 'MN', MISSISSIPPI: 'MS', MISSOURI: 'MO', MONTANA: 'MT', NEBRASKA: 'NE', NEVADA: 'NV',
  'NEW HAMPSHIRE': 'NH', 'NEW JERSEY': 'NJ', 'NEW MEXICO': 'NM', 'NEW YORK': 'NY', 'NORTH CAROLINA': 'NC', 'NORTH DAKOTA': 'ND', OHIO: 'OH',
  OKLAHOMA: 'OK', OREGON: 'OR', PENNSYLVANIA: 'PA', 'RHODE ISLAND': 'RI', 'SOUTH CAROLINA': 'SC', 'SOUTH DAKOTA': 'SD', TENNESSEE: 'TN', TEXAS: 'TX',
  UTAH: 'UT', VERMONT: 'VT', VIRGINIA: 'VA', 'WEST VIRGINIA': 'WV', WISCONSIN: 'WI', WYOMING: 'WY',
};
/**
 * Named federal sites in the work description: prisons, bases, VA medical centers. The place word FOLLOWS a prefix
 * keyword (FCI FAIRTON, FORT JACKSON) and PRECEDES a suffix keyword (CLEVELAND VAMC, TINKER AFB). Reading after a
 * suffix keyword took ordinary words for places (held-out: "CLEVELAND VAMC ORDERING", "ANN ARBOR VAMC WHO").
 * A site followed by the place-of-performance state ("FORT HOOD, TX" with PoP KILLEEN, TX) is in that state, and a
 * base town is a plausible place of performance, so it is not reported.
 */
const SITE_PREFIX = / ((?:FCI|USP|FMC|FDC|MDC|FPC|FCC|MCC)(?: (?:FORT|FT))?|FORT|FT|CAMP|NAS|NSA|JBSA) ([A-Z]+)(?: ([A-Z]{2}|[A-Z]+(?: [A-Z]+)?))?/g;
const SITE_SUFFIX = / ([A-Z]+) (?:AFB|VAMC|VA MEDICAL CENTER) /g;
const SITE_STOP = new Set(['THE', 'AND', 'FOR', 'OF', 'AT', 'IN', 'TO', 'WITH', 'FROM', 'ORDERING', 'WHO', 'PERIOD']);
/**
 * Prison acronyms that are also other agencies (MCC = Millennium Challenge Corporation, FCC = Federal Communications
 * Commission, FMC = Federal Maritime Commission, MDC = several state departments): a prison site only with prison
 * context in the office or the description (fresh FY2026 false alarm, 2026-12-11: "MCC EVIDENCE PLATFORM").
 */
const AMBIGUOUS_PRISON = /^(MCC|FCC|FMC|MDC)\b/;
const PRISON_CONTEXT = / (PRISON|PRISONS|BOP|CORRECTION|CORRECTIONS|CORRECTIONAL|INMATE|INMATES|DETENTION|FCI|USP|FDC|FPC|MCC|MDC|FMC|FCC) /;

function siteWords(text: string, popState: string, office = ''): string[] {
  const out: string[] = [];
  const prisonContext = PRISON_CONTEXT.test(` ${up(office).trim()} `) || PRISON_CONTEXT.test(text.replace(/ (MCC|FCC|FMC|MDC) [A-Z]+/g, ' '));
  for (const m of text.matchAll(SITE_PREFIX)) {
    if (AMBIGUOUS_PRISON.test(m[1]) && !prisonContext) continue;
    const after = (m[3] ?? '').trim();
    // "FORT HOOD TX" / "FORT HOOD TEXAS": the site's own state, when it is the place-of-performance state, settles it.
    if (popState && (after === popState || STATES[after] === popState || STATES[after.split(' ')[0]] === popState)) continue;
    out.push(m[2]);
  }
  for (const m of text.matchAll(SITE_SUFFIX)) out.push(m[1]);
  return out.filter((w) => w.length >= 3 && !SITE_STOP.has(w));
}

/** A state name that is part of another place's name: Kansas City, Ohio River, Gulf of Maine, Virginia Beach. */
// Also a state named as the ORIGIN of samples ("TEXAS CORES" analysed in a Tampa lab: fresh false alarm, 2026-12-11).
const STATE_IN_PLACE_NAME = (name: string) => new RegExp(` (?:GULF OF|UNIVERSITY OF|LAKE) ${name} | ${name} (?:CITY|RIVER|VALLEY|BAY|LAKE|SOUND|BEACH|AVENUE|AVE|STREET|ST|ROAD|RD|HIGHWAY|HWY|COUNTY|STATE UNIVERSITY|TECH|CORES?|SAMPLES?|SPECIMENS?|SEDIMENTS?) `);

function placeChecks(i: RecordCheckInput): RecordCheck[] {
  const popCity = up(i.popCity).trim();
  const popState = String(i.popState ?? '').toUpperCase().trim();
  const rcptCity = up(i.recipientCity).trim();
  const rcptState = String(i.recipientState ?? '').toUpperCase().trim();
  if (!popCity) return [];
  // The vendor's own town: same city, or (when the vendor's city is not in the record) the vendor's own state.
  const vendorTown = rcptCity ? popCity === rcptCity : !!rcptState && rcptState === popState;
  if (!vendorTown) return [];
  // Supplies: the place of performance is legitimately where the goods ship from (the vendor).
  if (/^\d/.test(String(i.pscCode ?? '').trim())) return [];
  const d = up(i.description);
  // Remote or hosted work is legitimately performed in the vendor's town even when a site is named (Codex on #3071).
  if (has(d, REMOTE_WORDS)) return [];
  // The awarding office can be in a different city from the work site. Only the work description supports this claim.
  const named = siteWords(d, popState, i.awardingOffice ?? '').filter((w) => !popCity.includes(w));
  const state = Object.entries(STATES).find(([name, code]) => d.includes(` ${name} `) && code !== popState
    && !(name === 'VIRGINIA' && d.includes(' WEST VIRGINIA ')) && !STATE_IN_PLACE_NAME(name).test(d));
  if (!named.length && !state) return [];
  const where = state ? `${named[0] ? named[0] + ', ' : ''}${state[0]}` : named[0];
  return [{
    field: 'place_of_performance', status: 'conflict', rule: 'pop_is_vendor_town', recorded: `${i.popCity}, ${popState}`,
    likely: where, confidence: state ? 'high' : 'medium',
    evidence: `The place of performance is the vendor's own ${rcptCity ? `city (${i.recipientCity})` : `state (${rcptState})`}, but the work description names ${where}. For services, the place of performance is where the work is done.`,
  }];
}

// "FOREIGN AWARDEES (UNDISCLOSED)" is USAspending's placeholder for withheld foreign vendors (#3518).
const MASKED = / (MISCELLANEOUS FOREIGN|FOREIGN AWARDEES|UNDISCLOSED|FOREIGN CONTRACTOR CONSOLIDATED|CONSOLIDATED REPORTING|REDACTED DUE TO PII|MULTIPLE RECIPIENTS|PRIVATE INDIVIDUAL|INDIVIDUAL RECIPIENT|UNKNOWN RECIPIENT|NOT AVAILABLE|VARIOUS VENDORS|GPC (CONSOLIDATED|PURCHASES)) /;

export function isMaskedRecipient(name: string | null | undefined): boolean {
  return MASKED.test(up(name));
}

/** 999, 9999… are filler values in FPDS, not counts. Single-award offers above 500 are kept but flagged. */
export function placeholderOfferCount(n: number | null | undefined): boolean {
  return n != null && n >= 999 && /^9+$/.test(String(n));
}

export function checkAwardRecord(i: RecordCheckInput): RecordChecks {
  const issues: RecordCheck[] = [...codeChecks(i), ...placeChecks(i)];
  if (isMaskedRecipient(i.recipientName)) issues.push({
    field: 'recipient', status: 'masked', rule: 'placeholder_recipient', recorded: String(i.recipientName), likely: null, confidence: 'high',
    evidence: 'This is a reporting placeholder, not a company: the vendor who was paid is not in the record. Never treat it as an incumbent or competitor.',
  });
  if (placeholderOfferCount(i.offersReceived)) issues.push({
    field: 'number_of_offers', status: 'placeholder', rule: 'placeholder_offer_count', recorded: String(i.offersReceived), likely: null, confidence: 'high',
    evidence: `${i.offersReceived} is a filler value, not an offer count; the real number of offers is not reported.`,
  });
  const present = (v: string | null | undefined) => !!String(v ?? '').trim();
  // A field counts as checked only when the record gave the check something to compare. A missing value is unknown.
  const checkable: Record<(typeof CHECKED_FIELDS)[number], boolean> = {
    // Every NAICS check that compares codes needs the PSC (Reviewer A on #3071). The utility checks also run without a
    // PSC and still report a conflict, but naics is listed as checked only when every NAICS check could run.
    naics: present(i.naicsCode) && present(i.pscCode) && present(i.description),
    psc: present(i.pscCode) && present(i.description),
    // The vendor-town check compares the PoP to the recipient's city, or to the recipient's state against the PoP state,
    // and needs a work description. The awarding office alone does not establish where work occurs.
    place_of_performance: present(i.popCity) && (present(i.recipientCity) || (present(i.recipientState) && present(i.popState)))
      && present(i.description),
    recipient: present(i.recipientName),
    number_of_offers: i.offersReceived != null,
  };
  return {
    version: RECORD_CHECKS_VERSION,
    checked: CHECKED_FIELDS.filter((f) => checkable[f]),
    not_checked: CHECKED_FIELDS.filter((f) => !checkable[f]),
    passed_through: [...PASSED_THROUGH_FIELDS],
    issues,
  };
}
