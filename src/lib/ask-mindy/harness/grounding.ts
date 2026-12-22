/**
 * Grounding checks beyond the name check (names.ts), calibrated on saved B/R transcripts (never V1-V8 or held-out sets):
 *  - acronyms that name an organisation no tool result mentions,
 *  - a generic office type ("Small Business Office") tied to a specific place no record names it for,
 *  - people named in a contact context who are in no evidence,
 *  - order-free grounding for office and installation names: SAM writes "ENGINEER DISTRICT FORT WORTH" for what an
 *    answer calls "Fort Worth District" (the Fort Worth root cause).
 * Each finding goes through the existing claim-fix rewrite.
 */

const CORP_SUFFIX = /^(llc|l l c|inc|incorporated|corp|corporation|co|company|ltd|llp|lp|pllc|pc|jv)$/;
const ORG_TAIL = /^(llc|inc|incorporated|corp|corporation|company|ltd|llp|pllc|jv|group|services|solutions|technologies|systems|associates|partners|enterprises|contractors|construction|industries|consulting|international|district|command|center|centre|base|station|office|division|directorate|program|programme|laboratory|lab|yard|depot|arsenal|activity|facility|hospital|agency|administration|service|installation|squadron|wing|brigade|battalion|garrison|region|headquarters|institute|bureau|corps|works)$/;
/** Words that alone never make a name specific ("Contracting Office", "Small Business Programs"). */
const GENERIC = new Set(('the of and for in at on to a an & contracting contract contracts office offices small business programs program federal government '
  + 'district command center base regional region local field acquisition procurement services service systems solutions support group division '
  + 'directorate agency administration department national us u s united states facility facilities installation station headquarters hq '
  + 'next steps risk risks answer evidence sources summary recommendation recommendations what why how where who when open coming back soon '
  + 'set aside set-aside sources sought key notes total incumbent incumbents prime vendor vendors buyer buyers market markets opportunity opportunities '
  + 'north south east west northern southern eastern western central new medical health care construction engineering technical professional '
  + 'schedule schedules style bpa bpas idiq idiqs task order orders vehicle vehicles '
  + 'contractors contractor partners partner teaming your our needs relevance reserve installations large full both awarded representative representatives '
  + 'liaison manager project officer dod osbp osbps sbl sblo sblos area other consulting janitorial landscaping mechanical hvac ac conditioning minor scale '
  + 'verification first industry day days specialist specialists team teams public works '
  + 'grounds electrical owned work buying hosting leading peer commercial institutional building point contact small-scale sdvosb sdvosbs wosb hubzone sbo sbos '
  + 'management maintenance operations logistics information technology security defense army navy air force marine corps').split(/\s+/));

/** Lower case, apostrophes and abbreviation dots dropped ("L.L.C." -> "llc"), every other mark a space (JSON quotes too). */
const norm = (s: string) => s.toLowerCase().replace(/['’]/g, '').replace(/\b([a-z])\.(?=[a-z]\.)/g, '$1').replace(/\b([a-z])\.(?![a-z])/g, '$1')
  .replace(/&/g, ' and ').replace(/[^a-z0-9]+/g, ' ').replace(/\blimited liability company\b/g, 'llc').replace(/\bl l c\b/g, 'llc').replace(/\bsvcs\b/g, 'services').replace(/\bsvc\b/g, 'service').replace(/\blab\b/g, 'laboratory').trim();


/**
 * Evidence split into short fields (a line, one JSON object, one JSON value, a table cell), normalised, with the
 * abbreviations SAM and FPDS use in office names spelled out ("ENDIST FT WORTH" -> "engineer district fort worth").
 */
export function evidenceFields(evidence: string): string[] {
  return joinJsonLines(evidence)
    .split(/\n|\}\s*,?\s*\{|"\s*[,:]\s*"|\t|\|/)
    .map((f) => ` ${expandOfficeAbbrev(norm(f))} `)
    .filter((f) => f.trim());
}
/**
 * Line breaks inside a balanced {...} become spaces, so a pretty-printed JSON object stays one record. A brace that
 * never closes (prose, a cut-off result) leaves its text as it was.
 */
function joinJsonLines(evidence: string): string {
  let out = '';
  let buf = '';
  let depth = 0;
  let inStr = false;
  for (let i = 0; i < evidence.length; i++) {
    const c = evidence[i];
    if (depth === 0) {
      if (c === '{') { depth = 1; buf = c; inStr = false; } else out += c;
      continue;
    }
    buf += c;
    if (inStr) {
      if (c === '\\') { buf += evidence[++i] ?? ''; } else if (c === '"') inStr = false;
    } else if (c === '"') inStr = true;
    else if (c === '{') depth++;
    else if (c === '}' && --depth === 0) { out += buf.replace(/\s*\n\s*/g, ' '); buf = ''; }
  }
  return out + buf;
}
const expandOfficeAbbrev = (t: string) => t.replace(/\bendist\b/g, 'engineer district').replace(/(?<!\d )\bft\b(?= [a-z])/g, 'fort');
/** Joining words; every other word of the name, office-type words included, must be in the field. */
const ORDER_FREE_SKIP = new Set(['the', 'of', 'and', 'for', 'a', 'an', 'at', 'in', 'on', 'to', 'us', 'u', 's']);
/** Words that make a name an office or installation, where SAM's reordered spelling is the same office. */
const OFFICE_WORD = /^(fort|camp|district|division|office|command|garrison|directorate|squadron|wing|station|depot|arsenal|region|engineer|engineers)$/;
/** Words that make a name a company's, whatever office word it also holds. */
export const COMPANY_TAIL = /^(group|services|solutions|technologies|systems|associates|partners|enterprises|contractors|construction|industries|consulting|international)$/;
/** Longest field that counts as one office record: a description paragraph is not a name, even if it holds the words. */
const MAX_FIELD_CHARS = 120;

/**
 * Order-free grounding for an office name: every word of the name (joining words aside) is in ONE short evidence
 * field, in any order. SAM writes "US ARMY ENGINEER DISTRICT FORT WORTH" for what an answer calls "Fort Worth
 * District". Needs two or more words, at least one of them specific, so generic words alone never ground a name.
 */
export function groundedOrderFree(name: string, fields: string[]): boolean {
  const words = expandOfficeAbbrev(norm(name)).split(' ').filter((w) => w && !ORDER_FREE_SKIP.has(w));
  // Office names only: "River Stone LLC" and "Stone River LLC" can be different companies, so word order counts there.
  if (!words.some((w) => OFFICE_WORD.test(w)) || words.some((w) => CORP_SUFFIX.test(w) || COMPANY_TAIL.test(w))) return false;
  if (words.length < 2 || words.every((w) => GENERIC.has(w))) return false;
  return fields.some((f) => f.length <= MAX_FIELD_CHARS + 2 && words.every((w) => f.includes(` ${w} `)));
}

/** A place-and-office name written in lower case ("the fort bliss garrison"), which the Title-Case scan cannot see. */
const LOWER_PLACE_OFFICE = /(?<![A-Za-z])((?:fort|camp)\s+[a-z]+(?:\s+[a-z]+)?\s+(?:district|garrison))\b/g;

/** Place-and-office names written in lower case, which a Title-Case scan cannot see. */
export function lowerPlaceOfficeNames(answer: string): string[] {
  return [...answer.matchAll(LOWER_PLACE_OFFICE)].map((m) => m[1]);
}

/** Acronyms that are vocabulary, not a claim about a specific organisation, vehicle or person. */
const ACRONYM_VOCAB = new Set(('naics psc sam uei cage far dfars rfp rfq rfi rfps sow pws idiq bpa bpas gwac gwacs sdvosb vosb wosb edwosb hubzone '
  + 'sb sbs sba 8a fy pop poc pocs co ko cor tbd usd it ai hvac pdf url llc inc us usa dc pm am et est cst pst faq id ids tos '
  + 'na n a tba ok vs eg ie etc aka jv mas sap sat ffp t m cpff tm ceo cfo cto ein duns sbir sttr cmmc fedramp nist pii '
  + 'ndaa gao ig oig fpds usaspending api csv json kpi roi q1 q2 q3 q4 ft afb mil gov hq utc asap tv usb qr crm po pdf ppt xls '
  + 'sblo sblos sbl sbls sbs sdb sdbs ada cac milcon idv idvs sop sops fcl pc ac mb gb kb em cs mat doc docs tam emi cpars ppirs pmp osd ptac apex '
  + 'clin clins piid ato ifb omb ussf sf dd edt cdt pdt mdt mst pt ii iii iv vi vii viii '
  // Cabinet departments and large federal agencies: naming one is not a specific-office claim.
  + 'dod dos doe doj dot dhs hhs hud doi dol usda va ed epa gsa nasa nsf nih cdc fda faa noaa nps usps opm ssa sec ftc fcc irs dla disa '
  + 'osha fema usace navfac afcec uscg usmc usaf usn cbp uscis ice tsa fbi dea atf bop usms '
  // US state and territory codes.
  + 'al ak az ar ca co ct de fl ga hi id il in ia ks ky la me md ma mi mn ms mo mt ne nv nh nj nm ny nc nd oh ok or pa ri sc sd tn tx ut vt va wa wv wi wy pr gu vi').split(/\s+/));
/** Ordinary words written in capitals for emphasis ("START HERE"), not acronyms. */
const SHOUTED = /^(a|an|and|are|at|be|but|by|can|do|for|from|go|here|how|if|in|is|it|no|not|now|of|on|or|see|so|start|stop|than|that|the|then|this|to|up|we|what|when|where|who|why|will|with|would|yet|you|your|money|must|only|all|new|note|tip|key|step|warning|important|action|next|done|yes|limited|llc|inc|corp|contact|contacts|source|sources|summary|notes|overview|details|detail|results|result|answer|findings|caveat|caveats|steps|budget|award|awards|agency|office|offices|open|closed|active|pending|total|totals|data|method|risks|risk|actions|options|today|update|status|why|faq|tl|dr|bottom|line|first|last|best|top|bid|bids|tips|plan|next|verdict|context|high|low|medium|priority|critical|urgent|item|items|record|records|found|none|missing|unknown|recommended|recommendation)$/;

/** Acronyms (2-7 capitals, digits allowed after the first letter) the answer states that are not in the evidence. */
export function ungroundedAcronyms(answer: string, evidence: string): string[] {
  // Every evidence token, and every run of its hyphen/slash parts ("DOE-OREM" gives doe, orem, doeorem; "RCO-HI-SS-1" gives rcohi).
  const ev = new Set<string>();
  for (const w of evidence.match(/[A-Za-z0-9][A-Za-z0-9&+_/-]*/g) ?? []) {
    const parts = w.toLowerCase().split(/[-_/]+/).map((x) => x.replace(/[&+]/g, '')).filter(Boolean);
    for (let i = 0; i < parts.length; i++) for (let j = i + 1; j <= Math.min(parts.length, i + 3); j++) ev.add(parts.slice(i, j).join(''));
  }
  // Acronyms the evidence writes only as plurals ("OSBPs", "DPWs") ground the singular. Only a capitals run with a
  // lowercase "s" counts, so an ordinary word ("gas") never grounds "GA".
  for (const m of evidence.matchAll(/(?<![\w@.-])([A-Z][A-Z0-9]{1,6})s(?!\w)/g)) ev.add(m[1].toLowerCase());
  const out = new Set<string>();
  const text = answer.replace(/\]\([^)]*\)/g, ' ').replace(/https?:\/\/\S+/g, ' ');
  // An optional lowercase plural ("OSBPs", "DPWs") is part of the match, so a plural never slips past the check.
  for (const m of text.matchAll(/(?<![\w@.-])([A-Z][A-Z0-9]{1,6}(?:[&+-][A-Z0-9]{1,4})?)(s?)\+?(?![\w@]|\.\w|-[A-Z0-9])/g)) {
    const raw = m[1];
    const plural = m[2] === 's';
    const key = raw.toLowerCase().replace(/[&+-]/g, '');
    if (!/[A-Z].*[A-Z]/.test(raw) || /^\d/.test(key)) continue; // one capital and digits is a code, not an acronym
    if (/\d/.test(raw)) continue; // codes (W912EQ, FY2026, OSHA-30) are ids or figures, checked elsewhere
    if (/^X+$/.test(raw) || SHOUTED.test(key)) continue; // placeholders and emphasis
    if (ACRONYM_VOCAB.has(key) || ev.has(key) || (plural && ev.has(`${key}s`))) continue;
    // A plural or possessive of an acronym in the evidence ("OSBPS").
    if (key.endsWith('s') && ev.has(key.slice(0, -1))) continue;
    out.add(plural ? `${raw}s` : raw);
  }
  return [...out];
}

/** Office types that are generic until a tool result names the specific one. */
const GENERIC_OFFICE = /\b(small[\s-]+business\s+(?:office|programs?\s+office)|office\s+of\s+small(?:\s+and\s+disadvantaged)?[\s-]+business\s+(?:programs|utilization)|directorate\s+of\s+(?:public\s+works|contracting)|department\s+of\s+public\s+works|installation\s+management\s+command|army\s+contracting\s+command|mission\s+and\s+installation\s+contracting\s+command|installation\s+contracting\s+office|network\s+contracting\s+office|regional\s+contracting\s+office)\b/gi;
/** A generic office tied to a specific place or agency in the same phrase: "<Place> Small Business Office", "Small Business Office at <Place>". */
// Numbers are part of a place ("Air Force Plant 42"), so another numbered installation never grounds it.
const TIED = /([A-Z][\w.'’-]*(?:[ \t\u202f]+(?:[A-Z][\w.'’-]*|\d+[A-Z]?)){0,3})[ \t\u202f]*:?[ \t\u202f]*$/; // "Fort Bragg: Small Business Office" too
/** A place or agency word that, alone, names a whole department, not one office ("Army small business office"). */
const AGENCY_ONLY = /^(?:us )?(army|navy|air force|marine corps|coast guard|space force|army corps(?: of engineers)?|usace|va|dod|doe|gsa|dla|nasa|dhs|usda|sba|hhs|hud|dos|doj|doi|dol|dot|epa|federal|agency|mindy|i|veterans affairs|defense|homeland security|energy|state|interior|agriculture|commerce|labor|transportation|treasury|justice|education|health and human services|housing and urban development)(?:['’]s)?(?:[ -]wide)?$/i;
/** A place with its abbreviation dots dropped ("U.S. Army" -> "US Army"), for the AGENCY_ONLY test. */
const undot = (p: string) => p.trim().replace(/(?<![A-Za-z]{2})\./g, '');
/** A Title-Case word after an office that is a term, a code or an instruction, never a place ("for NAICS 561720", "- Request"). */
const NOT_PLACE_START = /^(request|schedule|submit|share|send|prepare|introduce|follow|set|book|bring|ask|offer|provide|register|attend|review|confirm|explain|mention|include|reference|highlight|phase|tier|part|section|step|option|fy\d*|q[1-4])$/i;
/** A label before a colon is a place only when it looks like one ("Fort Bragg:", not "Primary Target:"). */
const PLACE_LIKE = /^(?:fort|ft\.?|camp|naval|joint|marine corps base|nas|mcb|jbsa)\b|\b(?:base|afb|sfb|nas|mcb|district|garrison|station|yard|depot|arsenal|installation|center|command)$/i;

/** A service word that can start a full installation name ("Marine Corps Base Camp Lejeune", "Air Force Plant 42"). */
const SERVICE_START = /^(fort|ft|camp|army|navy|air|marine)\b/i;

/** Words that report something as absent from the search results, not as existing. */
const MISSING_FROM_RESULTS = /\b(?:(?:was|were|is|are)\s+not\s+(?:returned|found|listed|named|identified|available|in\s+the\s+(?:results|tool\s+results|data))|(?:did\s+not|didn['’]t|does\s+not|doesn['’]t|do\s+not|don['’]t|could\s+not|couldn['’]t)\s+(?:return|find|list|name|identify|show|come\s+back|appear|include|contain|mention)|no\s+(?:results?|records?|contacts?|match(?:es)?)\b|\bno\b[^!?\n]{0,60}\b(?:was|were|is|are)\s+(?:found|returned|listed|in\s+the\s+(?:results|tool\s+results|records|data))|not\s+returned|came\s+back\s+empty|none\s+(?:was|were)\s+returned)/i;

/**
 * Where a clause ends: sentence punctuation at the end of a token (so "SAM.gov" and the first dot of "U.S." do not end
 * one, and "Ft." / "U.S." / "D.C." never do), a line break, ";", a dash, or a joining word that starts a new statement.
 */
const CLAUSE_END = String.raw`(?<!\b(?:Ft|St|Mt|Jr|Sr|Dr|U\.S|D\.C))[.!?](?=\s|$)|\n|;|[—–]|,?\s+(?:but|while|although|though|however|yet|whereas)\b|,\s+(?:so|and)\b`;
const CLAUSE_HEAD = new RegExp(String.raw`^[\s\S]*(?:${CLAUSE_END})\s*`, 'i');
const CLAUSE_TAIL = new RegExp(String.raw`(?:${CLAUSE_END})[\s\S]*$`, 'i');

/** Generic office types the answer presents as a specific office that no evidence names. */
export function ungroundedOffices(answer: string, evidence: string): string[] {
  const records = joinJsonLines(evidence).split(/\n|\}\s*,?\s*\{|\[\s*\{/).map((r) => ` ${expandOfficeAbbrev(norm(r))} `);
  const out = new Set<string>();
  // Markdown emphasis and links ("**Fort Bragg**", "[Fort Bragg](url)") must not hide the place an office is tied to.
  answer = answer.replace(/\[([^\]]*)\]\([^)]*\)/g, '$1').replace(/[*_`]+/g, '');
  for (const m of answer.matchAll(GENERIC_OFFICE)) {
    const office = m[1];
    // A sentence that reports the office as missing from the results ("... was not returned", "no small business office
    // came back for ...") states a gap, not an office: the rewrite must not remove an accurate limitation.
    const at = m.index ?? 0;
    // Only the office's own clause counts: "The phone number was not returned, but the Fort Bragg small business office
    // can help" is a gap about the phone and a claim about the office.
    const clause = answer.slice(Math.max(0, at - 300), at).replace(CLAUSE_HEAD, '')
      + answer.slice(at, at + 300).replace(CLAUSE_TAIL, '');
    if (MISSING_FROM_RESULTS.test(clause)) continue;
    // The place before the office stays in the office's own sentence ("... Fort Bragg. Small Business Office contacts"
    // ties nothing); "Ft." and "U.S." are not a sentence end.
    const before = answer.slice(Math.max(0, (m.index ?? 0) - 40), m.index ?? 0)
      .replace(/^[\s\S]*(?<!\b(?:Ft|St|Mt|Jr|Sr|Dr|U\.S))[.!?]\s+/, '');
    // The place after the office ends with its sentence ("... at Fort Bragg. Email them"); "Ft." and "U.S." are not an end.
    const after = answer.slice((m.index ?? 0) + office.length, (m.index ?? 0) + office.length + 80)
      .replace(/(?<!\b(?:Ft|St|Mt|Jr|Sr|Dr|U\.S))[.!?](?=\s|$)[\s\S]*$/, '');
    // "the agency's small business office" / "a Directorate of Public Works" is advice about a kind of office, not a claim.
    if (/\b(?:[Tt]he|[Aa]n?|[Ii]ts|[Tt]heir|[Ee]ach|[Aa]ny|[Tt]hat|[Tt]his)\s+(?:[a-z][\w’']*\s+){0,2}$/.test(before) && !/^\s*(?:(?:at|for|of|in)\s+(?:the\s+)?|,\s+|[–-]\s+)[A-Z]/.test(after)) continue;
    // A letter's salutation ("Dear Small Business Office") addresses a kind of office; it names none.
    if (/\b(?:dear|hello|hi|to|attn:?)[ \t\u202f]*$/i.test(before)) continue;
    // Drop sentence words in front of the place ("Contact Fort Bragg ...", "The Fort Bragg ...") so the place is still checked.
    let tiedBefore = before.match(TIED)?.[1]?.replace(/^(?:dear|hello|hi|to|attn)[ \t\u202f]+/i, '');
    while (tiedBefore && /\s/.test(tiedBefore) && NOT_FIRST.test(tiedBefore.split(/\s+/)[0]) && !SERVICE_START.test(tiedBefore)) tiedBefore = tiedBefore.replace(/^\S+\s+/, '');
    // A lone instruction word ("Contact Small Business Office at Fort Bragg") is no place: read the place after the office.
    if (tiedBefore && !/\s/.test(tiedBefore.trim()) && NOT_FIRST.test(tiedBefore.trim()) && !/^(fort|ft|camp)$/i.test(tiedBefore.trim())) tiedBefore = undefined;
    // A colon label is a place only when it looks like one ("Fort Bragg:", not "Primary Target:").
    const label = /:[ \t\u202f]*$/.test(before);
    // A whole agency or a too-short word in front ("the USACE Small Business Office at Fort Bragg") is not the place:
    // read the place after the office instead.
    if (tiedBefore && (undot(tiedBefore).length < 3 || AGENCY_ONLY.test(undot(tiedBefore)) || (label && !PLACE_LIKE.test(tiedBefore.trim())))) tiedBefore = undefined;
    const am = tiedBefore ? undefined : after.match(/^[ \t\u202f]*(?:(at|for|of|in)[ \t\u202f]+(?:the[ \t\u202f]+)?|(,|–|-)[ \t\u202f]+)((?:Fort|Ft\.?|Camp|[A-Z][\w.'’-]*)(?:[ \t\u202f]+(?:[A-Z][\w.'’-]*|\d+[A-Z]?\b)){0,5})/);
    let afterPlace = am?.[3]?.replace(/[.'’-]+$/, '');
    if (afterPlace) {
      const first = afterPlace.split(/\s+/)[0];
      // A term, code or instruction is not a place ("for NAICS 561720", "for SDVOSB set-asides", "in Q4", "- Request").
      // Only a capitals term counts: a Title-Case place prefix ("Ft. Bragg", "New York") stays a place.
      if (/\d/.test(first) || (/^[A-Z&]+$/.test(first) && (ACRONYM_VOCAB.has(norm(first)) || SHOUTED.test(norm(first)))) || NOT_PLACE_START.test(first)) afterPlace = undefined;
      // After a comma or dash, one lone word is too weak to be a place, and a person's name (e.g. "DHS small business office, Dina Thompson, Director") is never a place.
      else if (am?.[2] && !/\s/.test(afterPlace) && !/^(fort|ft|camp)/i.test(afterPlace)) afterPlace = undefined;
      else if (am?.[2] && !PLACE_LIKE.test(afterPlace)) {
        const afterMatchTail = after.slice((am.index ?? 0) + am[0].length);
        const roleFollows = /^[ \t\u202f]*(?:,|[-–]|\()[ \t\u202f]*(?:director|deputy|chief|acting|specialist|officer|liaison|manager|coordinator|president|advisor|adviser|poc|representative|lead)\b(?!\s*:)/i.test(afterMatchTail);
        const second = afterPlace.split(/\s+/)[1] ?? '';
        const geoSecond = /^[A-Z]{2,3}$/.test(second) || /^(?:beach|city|county|arbor|reed|park|springs|valley|harbor|island|falls|heights|hills|point|bay|creek|ridge|view|plains|haven|town|burg|ville|port)$/i.test(second);
        if (roleFollows || (FIRST_NAMES.has(first.toLowerCase()) && !geoSecond)) afterPlace = undefined;
      }
    }
    const place = tiedBefore || afterPlace;
    // An office named only by its type ("the Office of Small Business Programs") makes no claim about which one; tied to a
    // place or agency ("Fort Bragg Small Business Office", "Small Business Office at Fort Bragg") it does.
    // A bare service ("Army", "Air Force") is AGENCY_ONLY; a full installation that starts with one is a place.
    if (!place || place.length < 3 || AGENCY_ONLY.test(undot(place)) || (NOT_FIRST.test(place.split(/\s+/)[0]) && !(SERVICE_START.test(place) && /\s/.test(place.trim())))) continue;
    // The evidence names this office for this place: both inside ONE record (a line, or one object of a JSON array), so a
    // neighbouring record for another installation never grounds it. A possessive ("Fort Bragg's") is the same place.
    const o = norm(office), pl = expandOfficeAbbrev(norm(place.replace(/['’]s$/i, '')));
    // SAM's reordered spelling ("ENGINEER DISTRICT FORT WORTH" for "Fort Worth District") is the same place when the
    // place is an installation or office name: every word of it in that same record, in any order.
    const plWords = pl.split(' ').filter((w) => w && !ORDER_FREE_SKIP.has(w));
    const orderFree = plWords.length >= 2 && plWords.some((w) => OFFICE_WORD.test(w)) && !plWords.some((w) => CORP_SUFFIX.test(w) || COMPANY_TAIL.test(w));
    if (records.some((r) => r.includes(` ${o} `) && (r.includes(` ${pl} `) || (orderFree && plWords.every((w) => r.includes(` ${w} `)))))) continue;
    out.add(tiedBefore ? `${place} ${office}` : `${office} at ${place}`);
  }
  return [...out];
}

/** Words that start a Title-Case run but are not a first name. */
const NOT_FIRST = /^(the|a|an|named|specific|your|our|their|contact|call|email|reach|ask|meet|attend|visit|send|use|check|review|register|small|business|office|army|navy|air|marine|fort|camp|ft|u|us|usa|dept|department|director|deputy|chief|acting|program|contracting|officer|specialist|manager|liaison|mr|ms|mrs|dr|sir|next|key|lead|step|steps|why|what|how|where|who|when|open|coming|total|source|sources|note|notes|phone|tel|website|location|date|time|title|name|role|agency|buyer|vendor|incumbent|prime|award|awards|contract|contracts|event|events|industry|day|monday|tuesday|wednesday|thursday|friday|saturday|sunday|january|february|march|april|may|june|july|august|september|october|november|december)$/i;

/** Common US first names: a contact-line Title-Case pair counts as a person only when it starts with one. */
const FIRST_NAMES = new Set(('james john robert michael mike william bill david dave richard rick joseph joe thomas tom charles chris christopher daniel dan matthew matt '
  + 'anthony tony mark donald don steven steve paul andrew andy joshua kenneth ken kevin brian george timothy tim ronald ron edward ed jason jeffrey jeff ryan '
  + 'jacob gary nicholas nick eric jonathan stephen larry justin scott brandon benjamin ben samuel sam gregory greg frank alexander alex raymond patrick pat '
  + 'jack dennis jerry tyler aaron jose adam henry nathan douglas doug zachary peter pete kyle walter ethan jeremy harold keith christian roger noah gerald carl '
  + 'terry sean austin arthur lawrence jesse dylan bryan joe jordan billy bruce albert willie gabriel logan alan juan wayne roy ralph randy eugene vincent russell '
  + 'elijah louis bobby philip phil johnny mary patricia jennifer linda elizabeth liz barbara susan jessica sarah karen nancy lisa betty margaret sandra ashley '
  + 'kimberly kim emily donna michelle dorothy carol amanda melissa deborah stephanie rebecca sharon laura cynthia kathleen amy shirley angela helen anna brenda '
  + 'pamela nicole emma samantha katherine kate christine debra rachel catherine carolyn janet ruth maria heather diane virginia julie joyce victoria olivia '
  + 'kelly christina lauren joan evelyn judith megan cheryl andrea hannah martha jacqueline frances gloria ann teresa kathryn sara janice jean alice madison doris '
  + 'abigail julia judy grace denise amber marilyn beverly danielle theresa sophia marie diana brittany natalie isabella charlotte rose alexis kayla jane '
  + 'daphne tanya tonya monica wanda yolanda latoya keisha darnell tyrone marcus terrence derrick').split(/\s+/));

/** A surname: "Smith", "Doe-Smith", "McDonald", "O'Brien" / "O’Brien". Mc and O' come first so "Mc" is never the whole surname. */
const SURNAME = String.raw`(?:Mc[A-Z][a-z]+|[A-Z]['’][A-Z][a-z]+|[A-Z][a-z]+(?:-[A-Z][a-z]+)?)(?![A-Za-z])`;
/** Words after a name that are a role, a pronoun or a term, never the third part of the name ("John Smith Senior Buyer"). */
const NOT_SURNAME = /^(senior|junior|branch|executive|advisor|adviser|outreach|primary|alternate|lead|supervisory|principal|assistant|associate|he|she|they|his|her|their|is|was|will|can|at|rate|rates|period|periods|up|space|force|base|card|order|orders|plan|plans)$/i;

/** People named in a contact context ("Contact: John Doe", "John Doe, Small Business Specialist") who are in no evidence. */
/** First and last name together in normalised evidence: "first [middle] last", or "last first [middle]" as contact records list them. */
function personInEvidence(first: string, last: string, ev: string): boolean {
  return new RegExp(` ${first} (?:\\S+ )?${last} `).test(ev) || ev.includes(` ${last} ${first} `);
}

export function ungroundedPeople(answer: string, evidence: string): string[] {
  // A name suffix (Jr., Sr., II-IV) is never the surname: dropped on both sides, so "John Doe Jr." is checked as
  // John Doe and "John Smith Jr." in the evidence never grounds him.
  // One record at a time (a line, or one JSON object): a first name in one record and a surname in the next are no person.
  const evs = joinJsonLines(evidence).split(/\n|\}\s*,?\s*\{|\[\s*\{/).map((r) => ` ${norm(r)} `.replace(/ (?:jr|sr|ii|iii|iv)(?= )/g, ''));
  const inEv = (needle: string) => evs.some((r) => r.includes(needle));
  const personIn = (first: string, last: string) => evs.some((r) => personInEvidence(first, last, r));
  const out = new Set<string>();
  // Markdown emphasis and links ("John **Doe**", "[John Doe](mailto:...)") must not split a name.
  answer = answer.replace(/\[([^\]]*)\]\([^)]*\)/g, '$1').replace(/[*_`]+/g, '')
    .replace(/,?[ \t]+(?:Jr|Sr)\.?(?![\w])|[ \t]+(?:II|III|IV)\b/g, ',');
  // A lookahead so candidates overlap: "Contact John Doe" must still try "John Doe" after "Contact John" fails.
  const person = new RegExp(String.raw`\b(?=([A-Z][a-z]+(?:\s+[A-Z]\.?)?\s+${SURNAME}))`, 'g');
  const three = new RegExp(String.raw`\b(?=(([A-Z][a-z]+)\s+([A-Z][a-z]+)\s+(${SURNAME})))`, 'g');
  for (const line of answer.split(/\n/)) {
    if (!/(@|\(\d{3}\)|\d{3}[-.]\d{3}[-.]\d{4}|\bcontact\b|\bcall\b|\breach out\b|\bwrite to\b|\bpoc\b|\bspecialist\b|\bdirector\b|\bofficer\b|\bliaison\b|\bmanager\b|\bchief\b|\bmeet\b|\bask for\b|\bemail\b)/i.test(line)) continue;
    // A full three-part name ("John Michael Smith") that the evidence holds as one person covers its own words, so the
    // overlapping pairs inside it ("Michael Smith") are not checked as separate people.
    const covered: Array<[number, number]> = [];
    for (const t of line.matchAll(three)) {
      if (!FIRST_NAMES.has(t[2].toLowerCase())) continue;
      const [f, mid, l] = [t[2], t[3], t[4]].map((w) => norm(w));
      const span: [number, number] = [t.index ?? 0, (t.index ?? 0) + t[1].length];
      if (personIn(f, l) || inEv(` ${l} ${f} ${mid} `)) { covered.push(span); continue; }
      // A role or pronoun after "First Last" is not a third name part: the pair is checked on its own below.
      if (NOT_SURNAME.test(t[4])) continue;
      // An unsupported full name is checked whole ("John Quincy Smith" is not grounded by "John Quincy Jones").
      if (NOT_FIRST.test(t[4]) || NOT_FIRST.test(t[3]) || GENERIC.has(l) || ORG_TAIL.test(l)) continue;
      out.add(t[1]);
      covered.push(span);
    }
    for (const m of line.matchAll(person)) {
      if (covered.some(([a, b]) => (m.index ?? 0) >= a && (m.index ?? 0) < b)) continue;
      const name = m[1];
      const parts = name.split(/\s+/);
      if (!FIRST_NAMES.has(parts[0].toLowerCase()) || NOT_FIRST.test(parts[0]) || NOT_FIRST.test(parts[parts.length - 1]) || NOT_SURNAME.test(parts[parts.length - 1]) || GENERIC.has(norm(parts[parts.length - 1])) || ORG_TAIL.test(norm(parts[parts.length - 1]))) continue;
      const n = norm(name).split(' ').filter((w) => w.length > 1);
      // The person is in the evidence as one name: first and last together (a middle name or initial may differ),
      // or "Last, First" as contact records list them. Names from two different records never combine.
      // The whole surname counts: "Doe-Smith" is not "Smith" with a middle name "Doe".
      const last = norm(parts[parts.length - 1]);
      if (inEv(` ${n.join(' ')} `) || (n.length >= 2 && personIn(norm(parts[0]), last))) continue;
      out.add(name);
    }
  }
  return [...out];
}

export const BAD_OFFICE = 'office not named in the tool results: ';
export const BAD_ACRONYM = 'acronym not in the tool results: ';
export const BAD_PERSON = 'person not in the tool results: ';

/** Every finding of these checks, as claim-fix violations. */
export function groundingViolations(answer: string, grounding: string): string[] {
  return [
    ...ungroundedOffices(answer, grounding).map((n) => `${BAD_OFFICE}${n}`),
    ...ungroundedAcronyms(answer, grounding).map((n) => `${BAD_ACRONYM}${n}`),
    ...ungroundedPeople(answer, grounding).map((n) => `${BAD_PERSON}${n}`),
  ];
}
