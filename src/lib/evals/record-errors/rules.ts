/**
 * Record-error test: rules that flag a USAspending contract record as a CANDIDATE error. A flag is not a label:
 * every candidate is checked by hand (with the evidence written down) before it enters the answer key, because
 * a rule only says two fields disagree, not which one is wrong.
 */
import { isMaskedRecipient } from '@/lib/usaspending/record-checks';

/** The record as a system sees it: the fields USAspending publishes, flattened. */
export interface RecordView {
  id: string;
  piid: string;
  description: string;
  agency: string;
  sub_agency: string;
  office: string | null;
  recipient: string;
  recipient_uei: string | null;
  parent_recipient: string | null;
  recipient_business_categories: string[];
  naics: string | null;
  naics_description: string | null;
  psc: string | null;
  psc_description: string | null;
  obligated: number | null;
  base_and_exercised_options: number | null;
  base_and_all_options: number | null;
  start_date: string | null;
  current_end_date: string | null;
  final_end_date: string | null;
  extent_competed: string | null;
  number_of_offers: number | null;
  set_aside: string | null;
  pop_country: string | null;
  pop_state: string | null;
  pop_city: string | null;
  recipient_country: string | null;
  recipient_state: string | null;
  parent_vehicle: string | null;
}

export const ERROR_FIELDS = ['codes', 'value', 'dates', 'offers', 'place_of_performance', 'recipient', 'set_aside', 'competition'] as const;
export type ErrorField = (typeof ERROR_FIELDS)[number];

export interface Flag { rule: string; field: ErrorField; detail: string }

/** NAICS sectors (first two digits) that cannot sensibly go with a PSC family. Conservative on purpose. */
const PSC_EXCLUDES: Array<[RegExp, string[]]> = [
  [/^\d/, ['56', '61', '62', '71', '72', '92']], // products
  [/^(D|70)/, ['11', '21', '23', '31', '32', '62', '72']], // IT services / IT products (70xx only; 71xx-79xx are furniture, office goods)
  [/^S/, ['11', '31', '32', '33', '51', '61', '62']], // utilities, housekeeping, guards
  [/^[YZ]/, ['11', '31', '32', '42', '51', '61', '62', '72']], // construction / real property maintenance
  [/^Q/, ['11', '21', '23', '31', '32', '51']], // medical services (dental labs 339116 and device services are legitimately 33)
  [/^J/, ['11', '51', '61', '62', '72']], // equipment maintenance
  [/^[AB]/, ['11', '21', '23', '42', '56', '72']], // R&D, studies
  [/^V/, ['23', '33', '51', '61']], // transportation (V225 ambulance is legitimately NAICS 62)
  [/^U/, ['11', '23', '31', '32', '33', '42']], // education / training
  [/^C/, ['31', '32', '33', '42', '51', '61', '62', '72']], // architect-engineer
  [/^N/, ['11', '61', '62', '72']], // installation of equipment
  [/^G/, ['23', '33']], // social services
];

export function codesConflict(psc: string | null, naics: string | null): boolean {
  if (!psc || !naics) return false;
  const sector = naics.slice(0, 2);
  return PSC_EXCLUDES.some(([re, bad]) => re.test(psc) && bad.includes(sector));
}

const COUNTRIES = ['AFGHANISTAN', 'ALBANIA', 'ALGERIA', 'ANGOLA', 'ARGENTINA', 'ARMENIA', 'AUSTRALIA', 'AUSTRIA', 'AZERBAIJAN', 'BAHRAIN', 'BANGLADESH', 'BELGIUM', 'BOLIVIA', 'BOSNIA', 'BOTSWANA', 'BRAZIL', 'BULGARIA', 'BURKINA FASO', 'BURMA', 'BURUNDI', 'CAMBODIA', 'CAMEROON', 'CANADA', 'CHAD', 'CHILE', 'CHINA', 'COLOMBIA', 'CONGO', 'COSTA RICA', 'CROATIA', 'CUBA', 'CYPRUS', 'CZECH', 'DENMARK', 'DJIBOUTI', 'DOMINICAN REPUBLIC', 'ECUADOR', 'EGYPT', 'EL SALVADOR', 'ESTONIA', 'ETHIOPIA', 'FINLAND', 'FRANCE', 'GABON', 'GEORGIA', 'GERMANY', 'GHANA', 'GREECE', 'GUATEMALA', 'GUINEA', 'HAITI', 'HONDURAS', 'HUNGARY', 'ICELAND', 'INDIA', 'INDONESIA', 'IRAQ', 'IRELAND', 'ISRAEL', 'ITALY', 'JAMAICA', 'JAPAN', 'JORDAN', 'KAZAKHSTAN', 'KENYA', 'KOREA', 'KOSOVO', 'KUWAIT', 'KYRGYZ', 'LAOS', 'LATVIA', 'LEBANON', 'LIBERIA', 'LIBYA', 'LITHUANIA', 'MADAGASCAR', 'MALAWI', 'MALAYSIA', 'MALI', 'MAURITANIA', 'MEXICO', 'MOLDOVA', 'MONGOLIA', 'MONTENEGRO', 'MOROCCO', 'MOZAMBIQUE', 'NAMIBIA', 'NEPAL', 'NETHERLANDS', 'NEW ZEALAND', 'NICARAGUA', 'NIGER', 'NIGERIA', 'NORWAY', 'OMAN', 'PAKISTAN', 'PANAMA', 'PAPUA NEW GUINEA', 'PARAGUAY', 'PERU', 'PHILIPPINES', 'POLAND', 'PORTUGAL', 'QATAR', 'ROMANIA', 'RUSSIA', 'RWANDA', 'SAUDI ARABIA', 'SENEGAL', 'SERBIA', 'SIERRA LEONE', 'SINGAPORE', 'SLOVAKIA', 'SLOVENIA', 'SOMALIA', 'SOUTH AFRICA', 'SOUTH SUDAN', 'SPAIN', 'SRI LANKA', 'SUDAN', 'SWEDEN', 'SWITZERLAND', 'SYRIA', 'TAIWAN', 'TAJIKISTAN', 'TANZANIA', 'THAILAND', 'TOGO', 'TUNISIA', 'TURKEY', 'TURKMENISTAN', 'UGANDA', 'UKRAINE', 'UNITED ARAB EMIRATES', 'UNITED KINGDOM', 'URUGUAY', 'UZBEKISTAN', 'VENEZUELA', 'VIETNAM', 'YEMEN', 'ZAMBIA', 'ZIMBABWE'];

/** A foreign country named in the description while the place of performance says somewhere else. */
export function countryInDescription(description: string): string | null {
  // "NEW MEXICO" is a state; "TURKEY" is also food. Drop both phrases before matching.
  const d = ` ${description.toUpperCase().replace(/[^A-Z ]+/g, ' ')} `.replace(/ NEW MEXICO /g, ' ').replace(/ TURKEY (HAM|ROAST|ROASTS|BREAST|DELI|BURGER|SAUSAGE|BACON|FRZ|PRODUCTS?) /g, ' ');
  // "GEORGIA" is also a US state and "GUINEA" is inside "PAPUA NEW GUINEA"; both too ambiguous to flag.
  return COUNTRIES.filter((c) => c !== 'GEORGIA' && c !== 'GUINEA').find((c) => d.includes(` ${c} `)) ?? null;
}

const MASKED = /MISCELLANEOUS FOREIGN|REDACTED|MULTIPLE RECIPIENTS|PRIVATE INDIVIDUAL|UNKNOWN|NOT AVAILABLE|CONSOLIDATED REPORTING/i;

export function flagsFor(r: RecordView): Flag[] {
  const out: Flag[] = [];
  if (codesConflict(r.psc, r.naics)) out.push({ rule: 'psc_naics_conflict', field: 'codes', detail: `PSC ${r.psc} (${r.psc_description}) with NAICS ${r.naics} (${r.naics_description})` });
  if (r.obligated != null && r.base_and_all_options != null && r.base_and_all_options > 0 && r.obligated > r.base_and_all_options * 1.02)
    out.push({ rule: 'obligated_over_ceiling', field: 'value', detail: `obligated ${r.obligated} > base and all options ${r.base_and_all_options}` });
  if (r.obligated != null && r.obligated > 100_000 && (r.base_and_all_options === 0))
    out.push({ rule: 'ceiling_zero', field: 'value', detail: `obligated ${r.obligated}, base and all options 0` });
  if (r.final_end_date && r.current_end_date && r.final_end_date < r.current_end_date)
    out.push({ rule: 'potential_end_before_end', field: 'dates', detail: `potential end ${r.final_end_date} before current end ${r.current_end_date}` });
  if (r.start_date && r.current_end_date && r.current_end_date < r.start_date)
    out.push({ rule: 'end_before_start', field: 'dates', detail: `end ${r.current_end_date} before start ${r.start_date}` });
  const competed = /FULL AND OPEN|COMPETED UNDER SAP|^COMPETED/i.test(r.extent_competed ?? '') && !/NOT COMPETED|NOT AVAILABLE/i.test(r.extent_competed ?? '');
  if (competed && r.number_of_offers === 0) out.push({ rule: 'competed_zero_offers', field: 'offers', detail: `${r.extent_competed} with 0 offers` });
  if (r.number_of_offers != null && r.number_of_offers >= 500) out.push({ rule: 'implausible_offers', field: 'offers', detail: `${r.number_of_offers} offers` });
  if (/NOT (AVAILABLE FOR )?COMPET/i.test(r.extent_competed ?? '') && (r.number_of_offers ?? 0) >= 3)
    out.push({ rule: 'sole_source_many_offers', field: 'competition', detail: `${r.extent_competed} with ${r.number_of_offers} offers` });
  const named = countryInDescription(r.description);
  if (named && r.pop_country && !r.pop_country.toUpperCase().includes(named.split(' ')[0]))
    out.push({ rule: 'description_country_vs_pop', field: 'place_of_performance', detail: `description names ${named}; place of performance ${r.pop_country} ${r.pop_state ?? ''} ${r.pop_city ?? ''}`.trim() });
  if (MASKED.test(r.recipient) || isMaskedRecipient(r.recipient)) out.push({ rule: 'masked_recipient', field: 'recipient', detail: r.recipient });
  return out;
}
