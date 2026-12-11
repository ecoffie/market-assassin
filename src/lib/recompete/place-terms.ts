/**
 * The country or post a contract description names (embassy guard contracts, overseas support), for awards that carry no
 * place-of-performance state. Pure, no IO. A term is only ever a real place, from a closed list:
 *   - a country name anywhere in the text ("THAILAND, LOCAL GUARD PROGRAM");
 *   - a post city from POST_CITIES right after MISSION / EMBASSY / CONSULATE ("LOCAL GUARD SERVICES FOR U.S. MISSION
 *     COPENHAGEN, DENMARK" gives COPENHAGEN and DENMARK; "EMBASSY OF THE UNITED STATES, BERLIN, GERMANY" gives BERLIN and
 *     GERMANY, never UNITED STATES).
 * Words after MISSION that are not on those lists are not places: MISSION SYSTEMS ENGINEERING and US MISSION ASSURANCE
 * ENGINEERING name a program. A city is not mapped to its country: "MISSION BANGKOK" and "THAILAND" share no term, which
 * reads as no match. That fails closed, and it is the point of the rule using this module: a missing match never creates a
 * link, and a city missing from the list is unknown, not a mismatch.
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
  KIEV: 'KYIV', 'N DJAMENA': 'NDJAMENA', 'SAINT PETERSBURG': 'ST PETERSBURG', 'NUR SULTAN': 'ASTANA', RANGOON: 'YANGON',
};


/** Capitals and the other cities that host a US mission or consulate. Upper case, words separated by one space. */
const POST_CITIES = [
  'ABIDJAN', 'ABU DHABI', 'ABUJA', 'ACCRA', 'ADANA', 'ADDIS ABABA', 'ALGIERS', 'ALMATY', 'AMMAN', 'AMSTERDAM', 'ANKARA', 'ANTANANARIVO',
  'ASHGABAT', 'ASMARA', 'ASTANA', 'ASUNCION', 'ATHENS', 'AUCKLAND', 'BAGHDAD', 'BAKU', 'BAMAKO', 'BANDAR SERI BEGAWAN', 'BANGKOK', 'BANGUI',
  'BANJUL', 'BARCELONA', 'BASRA', 'BEIJING', 'BEIRUT', 'BELFAST', 'BELGRADE', 'BELIZE CITY', 'BERLIN', 'BERN', 'BISHKEK', 'BISSAU', 'BOGOTA',
  'BRASILIA', 'BRATISLAVA', 'BRAZZAVILLE', 'BRIDGETOWN', 'BRUSSELS', 'BUCHAREST', 'BUDAPEST', 'BUENOS AIRES', 'BUJUMBURA', 'CAIRO',
  'CALGARY', 'CANBERRA', 'CAPE TOWN', 'CARACAS', 'CASABLANCA', 'CEBU', 'CHANGSHA', 'CHENGDU', 'CHENNAI', 'CHIANG MAI', 'CHISINAU',
  'CIUDAD JUAREZ', 'COLOMBO', 'CONAKRY', 'COPENHAGEN', 'COTONOU', 'CURACAO', 'DAKAR', 'DAMASCUS', 'DAR ES SALAAM', 'DHAKA', 'DILI', 'DJIBOUTI',
  'DOHA', 'DUBAI', 'DUBLIN', 'DUSHANBE', 'DUSSELDORF', 'ERBIL', 'FLORENCE', 'FRANKFURT', 'FREETOWN', 'FUKUOKA', 'GABORONE', 'GENEVA',
  'GUADALAJARA', 'GUANGZHOU', 'GUATEMALA CITY', 'GUAYAQUIL', 'HALIFAX', 'HAMBURG', 'HAMILTON', 'HANOI', 'HARARE', 'HAVANA', 'HELSINKI',
  'HERMOSILLO', 'HO CHI MINH CITY', 'HONG KONG', 'HYDERABAD', 'ISLAMABAD', 'ISTANBUL', 'IZMIR', 'JAKARTA', 'JEDDAH', 'JERUSALEM', 'JOHANNESBURG',
  'KABUL', 'KAMPALA', 'KARACHI', 'KATHMANDU', 'KHARTOUM', 'KIGALI', 'KINGSTON', 'KINSHASA', 'KOLKATA', 'KRAKOW', 'KUALA LUMPUR', 'KUWAIT CITY',
  'KYIV', 'KIEV', 'LAGOS', 'LAHORE', 'LA PAZ', 'LECCE', 'LIBREVILLE', 'LILONGWE', 'LIMA', 'LISBON', 'LJUBLJANA', 'LOME', 'LONDON', 'LUANDA',
  'LUSAKA', 'LUXEMBOURG', 'MADRID', 'MANAGUA', 'MANAMA', 'MANILA', 'MAPUTO', 'MARSEILLE', 'MASERU', 'MATAMOROS', 'MBABANE', 'MELBOURNE',
  'MERIDA', 'MEXICO CITY', 'MILAN', 'MINSK', 'MOGADISHU', 'MONROVIA', 'MONTERREY', 'MONTEVIDEO', 'MONTREAL', 'MOSCOW', 'MUMBAI', 'MUNICH',
  'MUSCAT', 'NAGOYA', 'NAIROBI', 'NAPLES', 'NASSAU', 'NDJAMENA', 'NEW DELHI', 'NIAMEY', 'NICOSIA', 'NOGALES', 'NOUAKCHOTT', 'NUEVO LAREDO',
  'OSAKA', 'OSLO', 'OTTAWA', 'OUAGADOUGOU', 'PANAMA CITY', 'PARAMARIBO', 'PARIS', 'PERTH', 'PESHAWAR', 'PHNOM PENH', 'PODGORICA', 'PORT AU PRINCE',
  'PORT LOUIS', 'PORT MORESBY', 'PORT OF SPAIN', 'PORTO ALEGRE', 'PRAGUE', 'PRAIA', 'PRETORIA', 'PRISTINA', 'QUEBEC', 'QUITO', 'RABAT',
  'RANGOON', 'RECIFE', 'REYKJAVIK', 'RIGA', 'RIO DE JANEIRO', 'RIYADH', 'ROME', 'SAN JOSE', 'SAN SALVADOR', 'SANTO DOMINGO', 'SANTIAGO',
  'SAO PAULO', 'SAPPORO', 'SARAJEVO', 'SEOUL', 'SHANGHAI', 'SHENYANG', 'SINGAPORE', 'SKOPJE', 'SOFIA', 'ST PETERSBURG', 'STOCKHOLM', 'STRASBOURG',
  'SURABAYA', 'SUVA', 'SYDNEY', 'TASHKENT', 'TBILISI', 'TEGUCIGALPA', 'TEL AVIV', 'HAGUE', 'THESSALONIKI', 'TIJUANA', 'TIRANA',
  'TOKYO', 'TORONTO', 'TRIPOLI', 'TUNIS', 'ULAANBAATAR', 'VALLETTA', 'VANCOUVER', 'VIENNA', 'VIENTIANE', 'VILNIUS',
  'VLADIVOSTOK', 'WARSAW', 'WELLINGTON', 'WINDHOEK', 'WUHAN', 'YAOUNDE', 'YEKATERINBURG', 'YEREVAN', 'ZAGREB',
  'ADEN', 'ANDORRA LA VELLA', 'APIA', 'BENGHAZI', 'DHAHRAN', 'DURBAN', 'EDINBURGH', 'GEORGETOWN', 'HONIARA', 'JUBA', 'LUBUMBASHI', 'MAJURO',
  'MALABO', 'MAZATLAN', 'MORONI', 'N DJAMENA', 'NAHA', 'NUKU ALOFA', 'NUR SULTAN', 'PALIKIR', 'PORT VILA', 'SAINT PETERSBURG', 'SANAA',
  'SAO TOME', 'TAIPEI', 'TALLINN', 'VADUZ', 'YANGON', 'ZURICH', 'KOROR',
].sort((a, b) => b.length - a.length);

const PLACE_ALTERNATION = [...COUNTRIES, ...Object.keys(ALIASES)].sort((a, b) => b.length - a.length);
const COUNTRY_RE = new RegExp(`\\b(${PLACE_ALTERNATION.join('|')})\\b`, 'g');
const CITY_START_RE = new RegExp(`^(${POST_CITIES.join('|')})\\b`);
const MISSION_RE = /\b(?:MISSION|EMBASSY|CONSULATE(?: GENERAL)?)[\s,]+(?:(?:OF|TO|IN|AT)\s+)?(?:THE\s+)?([A-Z][A-Z ,]*)/g;
const LEADING_COUNTRY_OF_POST_RE = /^(?:(?:THE\s+)?UNITED STATES(?: OF AMERICA)?|AMERICA|US)\b[ ,]*(?:(?:OF|TO|IN|AT)\s+)?(?:THE\s+)?/;

const canonical = (t: string) => ALIASES[t] ?? t;

/**
 * One normal form for extraction and for mention checks: upper case, IGF tags and "U.S." folded, apostrophes and hyphens
 * read as spaces (COTE D'IVOIRE, PORT-AU-PRINCE), and a spaced dash read as a clause break ("MOROCCO - LOCAL GUARD").
 */
function clean(description: string | null | undefined): string {
  return (description ?? '')
    .toUpperCase()
    .replace(/IGF::[A-Z]+::IGF/g, ' ')
    .replace(/\bU\.\s?S\.?(?=[\s,;:)]|$)/g, 'US')
    .replace(/\s[-\u2013\u2014]+\s/g, '; ')
    .replace(/\bST\.(?=\s)/g, 'ST')
    .replace(/['-]/g, ' ')
    .replace(/[^A-Z0-9,;. ]+/g, ' ')
    .replace(/ {2,}/g, ' ');
}

/** The places a description names, upper case, countries by their full name. Empty when it names none. */
export function placeTerms(description: string | null | undefined): Set<string> {
  const text = clean(description);
  const out = new Set<string>();
  for (const m of text.matchAll(MISSION_RE)) {
    // A clause ends at a period or semicolon; commas separate the city from its country. "EMBASSY OF THE UNITED STATES,
    // BERLIN" is the US's own embassy: the country of the sender is not the place.
    const clause = m[1].split(/[.;]/)[0].replace(LEADING_COUNTRY_OF_POST_RE, '');
    for (const part of clause.split(',').slice(0, 3)) {
      const city = CITY_START_RE.exec(part.trim().replace(/^THE /, ''));
      if (city) out.add(canonical(city[1]));
    }
  }
  for (const m of text.matchAll(COUNTRY_RE)) out.add(canonical(m[1]));
  return out;
}

export type PlaceEvidence = 'match' | 'mismatch' | 'unknown';

const mentions = (text: string, term: string) => new RegExp(`(?:^|[^A-Z0-9])${term}(?:$|[^A-Z0-9])`).test(text);

/**
 * Both descriptions name a place and one names the other's (match); both name places and neither does (mismatch); else
 * unknown. A place is looked for in the other description's whole text, so a clause that runs on into the next sentence
 * ("MISSION MONROVIA WHICH REQUIRES ...") cannot hide a shared city, and a description that names no place of its own can
 * still match one the other states.
 */
export function placeEvidence(a: string | null | undefined, b: string | null | undefined): PlaceEvidence {
  const x = placeTerms(a);
  const y = placeTerms(b);
  const textA = clean(a);
  const textB = clean(b);
  for (const t of x) if (y.has(t) || mentions(textB, t)) return 'match';
  for (const t of y) if (mentions(textA, t)) return 'match';
  return x.size && y.size ? 'mismatch' : 'unknown';
}
