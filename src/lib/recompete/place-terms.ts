/**
 * The country or mission a contract description names (embassy guard contracts, overseas support), for awards that carry
 * no place-of-performance state. Pure, no IO. Two sources:
 *   - the clause after a diplomatic post (US / AMERICAN MISSION, EMBASSY, CONSULATE: "LOCAL GUARD SERVICES FOR U.S. MISSION
 *     COPENHAGEN, DENMARK" gives COPENHAGEN and DENMARK), or a bare MISSION followed by a "city, country" pair. A bare
 *     MISSION with no country is not a place: MISSION SYSTEMS ENGINEERING is a program, not a location;
 *   - a country name anywhere in the text ("THAILAND, LOCAL GUARD PROGRAM").
 * A city is not mapped to its country: "MISSION BANGKOK" and "THAILAND" share no term, which reads as no match. That
 * fails closed, and it is the point of the rule using this module: a missing match never creates a link.
 */

const COUNTRIES = [
  'AFGHANISTAN', 'ALBANIA', 'ALGERIA', 'ANGOLA', 'ARGENTINA', 'ARMENIA', 'AUSTRALIA', 'AUSTRIA', 'AZERBAIJAN', 'BAHAMAS', 'BAHRAIN',
  'BANGLADESH', 'BARBADOS', 'BELARUS', 'BELGIUM', 'BELIZE', 'BENIN', 'BHUTAN', 'BOLIVIA', 'BOSNIA', 'BOTSWANA', 'BRAZIL', 'BRUNEI',
  'BULGARIA', 'BURKINA FASO', 'BURMA', 'BURUNDI', 'CAMBODIA', 'CAMEROON', 'CANADA', 'CAPE VERDE', 'CENTRAL AFRICAN REPUBLIC', 'CHAD',
  'CHILE', 'CHINA', 'COLOMBIA', 'COMOROS', 'CONGO', 'COSTA RICA', 'COTE D IVOIRE', 'CROATIA', 'CUBA', 'CYPRUS', 'CZECH REPUBLIC',
  'DENMARK', 'DJIBOUTI', 'DOMINICAN REPUBLIC', 'ECUADOR', 'EGYPT', 'EL SALVADOR', 'EQUATORIAL GUINEA', 'ERITREA', 'ESTONIA',
  'ESWATINI', 'ETHIOPIA', 'FIJI', 'FINLAND', 'FRANCE', 'GABON', 'GAMBIA', 'GEORGIA', 'GERMANY', 'GHANA', 'GREECE', 'GUATEMALA',
  'GUINEA', 'GUYANA', 'HAITI', 'HONDURAS', 'HONG KONG', 'HUNGARY', 'ICELAND', 'INDIA', 'INDONESIA', 'IRAQ', 'IRELAND', 'ISRAEL',
  'ITALY', 'IVORY COAST', 'JAMAICA', 'JAPAN', 'JORDAN', 'KAZAKHSTAN', 'KENYA', 'KOREA', 'KOSOVO', 'KUWAIT', 'KYRGYZSTAN', 'LAOS',
  'LATVIA', 'LEBANON', 'LESOTHO', 'LIBERIA', 'LIBYA', 'LITHUANIA', 'LUXEMBOURG', 'MACEDONIA', 'MADAGASCAR', 'MALAWI', 'MALAYSIA',
  'MALI', 'MALTA', 'MAURITANIA', 'MAURITIUS', 'MEXICO', 'MOLDOVA', 'MONGOLIA', 'MONTENEGRO', 'MOROCCO', 'MOZAMBIQUE', 'NAMIBIA',
  'NEPAL', 'NETHERLANDS', 'NEW ZEALAND', 'NICARAGUA', 'NIGER', 'NIGERIA', 'NORWAY', 'OMAN', 'PAKISTAN', 'PANAMA', 'PAPUA NEW GUINEA',
  'PARAGUAY', 'PERU', 'PHILIPPINES', 'POLAND', 'PORTUGAL', 'QATAR', 'ROMANIA', 'RUSSIA', 'RWANDA', 'SAUDI ARABIA', 'SENEGAL',
  'SERBIA', 'SIERRA LEONE', 'SINGAPORE', 'SLOVAKIA', 'SLOVENIA', 'SOMALIA', 'SOUTH AFRICA', 'SOUTH SUDAN', 'SPAIN', 'SRI LANKA',
  'SUDAN', 'SURINAME', 'SWEDEN', 'SWITZERLAND', 'SYRIA', 'TAIWAN', 'TAJIKISTAN', 'TANZANIA', 'THAILAND', 'TIMOR LESTE', 'TOGO',
  'TRINIDAD', 'TUNISIA', 'TURKEY', 'TURKMENISTAN', 'UGANDA', 'UKRAINE', 'UNITED ARAB EMIRATES', 'UNITED KINGDOM', 'URUGUAY',
  'UZBEKISTAN', 'VENEZUELA', 'VIETNAM', 'YEMEN', 'ZAMBIA', 'ZIMBABWE',
];

/** Spellings that name the same place. */
const ALIASES: Record<string, string> = {
  UK: 'UNITED KINGDOM', 'GREAT BRITAIN': 'UNITED KINGDOM', ENGLAND: 'UNITED KINGDOM', UAE: 'UNITED ARAB EMIRATES',
  'SOUTH KOREA': 'KOREA', 'REPUBLIC OF KOREA': 'KOREA', TURKIYE: 'TURKEY', CZECHIA: 'CZECH REPUBLIC',
};

/** Words that end a mission clause: the next words describe the work, not the place. */
const CLAUSE_STOP = new Set(
  ('LOCAL GUARD GUARDS SERVICE SERVICES SECURITY PROGRAM CONTRACT CONTRACTS FOR AND WITH THE OF TO IN AT IS ARE BASE OPTION YEAR YEARS ' +
    'PERIOD PURCHASE AWARD CONTINUATION THIS FOLLOWING MANNED PROTECTION SURVEILLANCE DETECTION RESIDENTIAL WHICH THAT WHO WHERE WHEN WILL ' +
    'SHALL MUST REQUIRES REQUIRED PROVIDES PROVIDE ON BEHALF BY FROM UNDER AS OR A AN').split(' '),
);

const PLACE_ALTERNATION = [...COUNTRIES, ...Object.keys(ALIASES)].sort((a, b) => b.length - a.length);
const COUNTRY_RE = new RegExp(`\\b(${PLACE_ALTERNATION.join('|')})\\b`, 'g');
const MISSION_RE = /\b((?:(?:US|AMERICAN|UNITED STATES)\s+)*)(MISSION|EMBASSY|CONSULATE(?: GENERAL)?)\s+(?:(?:OF|TO|IN|AT)\s+)?(?:THE\s+)?([A-Z][A-Z ,'-]*)/g;

const canonical = (t: string) => ALIASES[t] ?? t;
const COUNTRY_START_RE = new RegExp(`^\\s*(?:${PLACE_ALTERNATION.join('|')})\\b`);
const startsWithCountry = (clausePart: string) => COUNTRY_START_RE.test(clausePart.replace(/-/g, ' '));

function clean(description: string | null | undefined): string {
  return (description ?? '')
    .toUpperCase()
    .replace(/IGF::[A-Z]+::IGF/g, ' ')
    .replace(/\bU\.\s?S\.?(?=[\s,;:)]|$)/g, 'US')
    .replace(/[^A-Z0-9,;.' -]+/g, ' ');
}

/** The places a description names, upper case, countries by their full name. Empty when it names none. */
export function placeTerms(description: string | null | undefined): Set<string> {
  const text = clean(description);
  const out = new Set<string>();
  for (const m of text.matchAll(MISSION_RE)) {
    // MISSION is also ordinary vocabulary ("MISSION SYSTEMS ENGINEERING"). A clause names a place when it is a diplomatic
    // post (US MISSION, AMERICAN MISSION, EMBASSY, CONSULATE) or a city followed by its country ("MISSION COPENHAGEN,
    // DENMARK"). A country on its own is found by the scan below.
    const diplomatic = m[1].trim() !== '' || m[2] !== 'MISSION';
    const [city, country] = m[3].split(/[.;]/)[0].split(',');
    if (!diplomatic && (country === undefined || !startsWithCountry(country))) continue;
    // A clause ends at a period or semicolon; a comma separates the city from its country.
    for (const part of [city, ...(country === undefined ? [] : [country])]) {
      const words: string[] = [];
      for (const w of part.trim().split(/\s+/)) {
        if (!w || CLAUSE_STOP.has(w) || words.length >= 3) break;
        words.push(w);
      }
      if (words.length) out.add(canonical(words.join(' ')));
    }
  }
  for (const m of text.replace(/-/g, ' ').matchAll(COUNTRY_RE)) out.add(canonical(m[1]));
  return out;
}

export type PlaceEvidence = 'match' | 'mismatch' | 'unknown';

const mentions = (text: string, term: string) => new RegExp(`(?:^|[^A-Z0-9])${term}(?:$|[^A-Z0-9])`).test(text);

/**
 * Both descriptions name a place and one names the other's (match); both name places and neither does (mismatch); else
 * unknown. A place is looked for in the other description's whole text, so a clause that runs on into the next sentence
 * ("MISSION MONROVIA WHICH REQUIRES ...") cannot hide a shared city.
 */
export function placeEvidence(a: string | null | undefined, b: string | null | undefined): PlaceEvidence {
  const x = placeTerms(a);
  const y = placeTerms(b);
  const textA = clean(a).replace(/-/g, ' ');
  const textB = clean(b).replace(/-/g, ' ');
  if (!x.size || !y.size) {
    for (const t of x) if (mentions(textB, t)) return 'match';
    for (const t of y) if (mentions(textA, t)) return 'match';
    return 'unknown';
  }
  for (const t of x) if (y.has(t) || mentions(textB, t)) return 'match';
  for (const t of y) if (mentions(textA, t)) return 'match';
  return 'mismatch';
}
