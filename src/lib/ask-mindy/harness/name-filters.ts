/**
 * False-alarm filters for the name-family claim checks (names.ts, grounding.ts), from the P4d fact-checker study
 * (docs/research/hf-specialist-models/p4d-plan.md). A flag is dropped only when the flagged text is not a name at all,
 * or is grounded in a way the exact-match checks miss:
 *   category  a phrase made only of kind-of-work or document words with no organisation head ("Facilities Support
 *             Services", "Key Product Service Codes") is a description, not a name;
 *   title     a document title: opens with a document word, the rest grounded or generic ("Market Report for <customer>");
 *   orderfree every word of the name sits in one short tool-result field, in any order (a reworded notice title:
 *             "O&M Services for TSIF & Freedom Center"); never for a company (a legal suffix, or an ending in grounding.ts COMPANY_TAIL);
 *   (title applies to name flags only, orderfree to name and office flags; person flags keep their own rules)
 *   shout     in a heading or a line with no lower-case letter, an all-caps word inside a run of three or more
 *             is emphasis, not an acronym ("ONE QUESTION TO SHARPEN THE HUNT");
 *   alias     an installation renamed in 2023 or 2025 is the same place under either name (Fort Liberty = Fort Bragg);
 *             never for a company name ("Fort Bragg Services LLC" is not "Fort Liberty Services LLC").
 * Measured on archived answers (P4d): same answers caught (build 38/43, held back 32/32); false alarms on clean answers
 * 33.2% -> 20.5% (build, 68 -> 42 of 205) and 42.1% -> 38.3% (held back, 45 -> 41 of 107) after the review safety fixes
 * (study numbers before them: 20.0% and 34.6%). Code only, no model; identifier and vehicle flags untouched.
 */

import { COMPANY_TAIL } from './grounding';
import { COMPANY_SUFFIX, TAIL_TOKEN } from './names';

const norm = (s: string) => s.toLowerCase().replace(/['’]s\b/g, '').replace(/[^a-z0-9&]+/g, ' ').trim();
/** Company suffixes from names.ts, normalised to single words (L.L.C is caught by the 'l l c' test). */
const COMPANY_WORDS = new Set(COMPANY_SUFFIX.map((w) => w.toLowerCase()).filter((w) => /^[a-z]+$/.test(w)));
const LINK = new Set(['of', 'and', 'the', 'for', 'a', 'an', '&', 'to', 'at', 'in', 'on']);
/** Organisation heads: a phrase ending in one of these names an office, unit, installation or program, so it is never
 *  a mere description. Covers every organisation word in names.ts (Codex P2 on #3489: Federal Training Base). */
const HEAD = new Set(['base', 'installation', 'program', 'programme', 'camp', 'yard', 'region', 'laboratories', 'service',
  'command', 'district', 'office', 'center', 'centre', 'agency', 'directorate', 'division', 'garrison',
  'station', 'depot', 'arsenal', 'shipyard', 'wing', 'squadron', 'bureau', 'administration', 'department', 'corps',
  'activity', 'laboratory', 'lab', 'hospital', 'institute', 'llc', 'inc', 'corp', 'company', 'ltd', 'llp', 'group', 'team']);
/** Kind-of-work and document words: what a description or title is made of. */
const CATEGORY = new Set(('services service support facilities facility maintenance operations operation management ' +
  'consulting janitorial custodial professional technical program engineering base installation installations readiness codes code ' +
  'product key other admin administrative buildings building repair integrated delivery systems system o&m om general ' +
  'research deep dive contract contracts construction grounds landscaping security environmental design build community ' +
  'living medical logistics training equipment range information technology it hvac keeping running introduction ' +
  'capability statement market report overview summary plan action next steps opportunities opportunity area local ' +
  'federal government small business specific related mission critical o m bos fm mep').split(' '));
/** Every legal-suffix spelling the name checks know (names.ts LEGAL_SUFFIX + long forms): word order names a company. */
/** Words that make a phrase a document or section title. */
const DOC = new Set(['report', 'statement', 'introduction', 'overview', 'summary', 'plan', 'capability', 'brief', 'proposal', 'letter', 'email']);
const LEGAL = new Set(['llc', 'l l c', 'inc', 'incorporated', 'corp', 'corporation', 'company', 'co', 'ltd', 'limited', 'llp', 'lp', 'pllc', 'jv', 'pc']);
/** Installations renamed in 2023 and (most) renamed back in 2025: one place, either name is a correct name. */
const ALIASES: string[][] = [
  ['fort liberty', 'fort bragg'], ['fort cavazos', 'fort hood'], ['fort gregg adams', 'fort lee'], ['fort novosel', 'fort rucker'],
  ['fort barfoot', 'fort pickett'], ['fort johnson', 'fort polk'], ['fort walker', 'fort a p hill'], ['fort eisenhower', 'fort gordon'],
  ['fort moore', 'fort benning'],
];
/** Words that open a place name; the word after them belongs to them, never to another place in the same field. */
const PLACE_PREFIX = new Set(['fort', 'camp', 'joint', 'naval', 'marine', 'mount', 'port', 'lake']);
const FLAG = /^(name|acronym|person|office)[^:]*: (.*)$/;
const MAX_FIELD = 200;

// A sentence end: '.', '!' or '?' then a space, except after an initial or a short abbreviation ("U.S. Army", "Ft. Bragg",
// "St. Louis") that is part of one name (Codex review of #3489: "Vega Research Center. Orion Training Center").
const SENTENCE_END = /(?<!\b(?:[A-Z]|Ft|St|Mt|Dept|Inc|Co|Corp|Jr|Sr|No|Bldg|Ave|Blvd|Rd|Dr|Mr|Ms|Mrs|Gen|Col|Lt|Capt|Maj|Sgt|Cmdr|Adm))[.!?]\s+/;
function fieldsOf(evidence: string): string[] {
  return evidence.split(new RegExp(`\\n|;|,|"\\s*[,:]\\s*"|\\t|\\||\\}\\s*,?\\s*\\{|${SENTENCE_END.source}`)).map((f) => ` ${norm(f)} `).filter((f) => f.trim() && f.length <= MAX_FIELD + 2);
}

const esc = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
/** Role words that name an entity holding, winning or sharing the work; one list for both sides of the name. */
const ROLE = '(?:current\\s+|incumbent\\s+)?(?:incumbent|prime(?:\\s+contractor)?|awardee|contractor|subcontractor|sub|teaming\\s+partner|partner|vendor|holder|winner)';
/** The answer states the name as a company that holds or won work ("X is the incumbent", "awarded to X"): then
 *  kind-of-work words are a company's name, not a description (Codex P2 on #3489: Integrated Technical Services). */
function claimedAsCompany(name: string, answer: string): boolean {
  const n = esc(name.trim()).replace(/\s+/g, '\\s+');
  // "X is the incumbent", "X won ...", and verbless "X (incumbent)", "X — incumbent", "X: prime" (Neon review of #3489)
  const after = new RegExp(`${n}\\W{0,3}\\s+(?:is|was|are|were|remains|has been)\\s+(?:the\\s+|an?\\s+)?${ROLE}\\b|${n}\\W{0,3}\\s+(?:holds|held|won|wins|owns)\\b|${n}\\s*(?:\\(|[—–:]|\\s-)\\s*(?:the\\s+|an?\\s+)?${ROLE}\\b`, 'i');
  // "Vendor: X", "the incumbent is X", "awarded to X", "team with X"
  const before = new RegExp(`\\b(?:${ROLE}|awarded to|held by|won by|went to|team with|partner with)\\W{0,3}\\s*(?:is\\s+|was\\s+)?${n}`, 'i');
  // Read the answer as plain text: "[X](url) is the incumbent" and "**X**" are the same claim (Codex review of #3489).
  const plain = answer.replace(/\[([^\]]*)\]\([^)]*\)/g, '$1').replace(/[*_`]+/g, '');
  return after.test(plain) || before.test(plain);
}

/** The name's words sit together in the field, in any order, with nothing between them but link and kind-of-work
 *  words (at most three of those): a reworded title ("O&M Services for TSIF & Freedom Center"), never words gathered
 *  from across a sentence ("Vega Training Center supports the Orion mission" does not ground "Orion Training Center";
 *  Codex review of #3489). Fields are at most 200 characters, so the brute-force scan is cheap. */
function tightRun(words: string[], field: string): boolean {
  const toks = field.trim().split(' ');
  // A place keeps its prefix next to its own word: "Camp Bragg" is not grounded by "Fort Bragg / Camp Lejeune" in one
  // field (Neon review of #3489). words keeps the name's order, so words[0] is its first word.
  if (words.length > 1 && PLACE_PREFIX.has(words[0]) && !` ${field.trim()} `.includes(` ${words[0]} ${words[1]} `)) return false;
  const want = new Set(words);
  for (let a = 0; a < toks.length; a++) {
    if (!want.has(toks[a])) continue;
    const seen = new Set<string>(); let extra = 0;
    for (let b = a; b < toks.length; b++) {
      const t = toks[b];
      // "X Center and Y Center" lists two entities: a conjunction right after an organisation head ends the run
      // (Codex review of #3489: "Vega Research Center and Orion Training Center" does not ground "Orion Research Center").
      // A conjunction after a word that is not part of the name ends the run too (Neon review of #3489: "Vega Research
      // Facility and Orion Training Center"); only one joining two of the name's own words runs on ("TSIF & Freedom Center").
      if (b > a && (t === 'and' || t === '&' || t === 'or') && (HEAD.has(toks[b - 1]) || !want.has(toks[b - 1]))) break;
      if (want.has(t)) seen.add(t);
      else if ((LINK.has(t) || CATEGORY.has(t)) && extra < 3) extra++;
      else break;
      if (seen.size === want.size) return true;
    }
  }
  return false;
}

/** Why a flag is a false alarm, or null to keep it. */
export function falseNameFlag(flag: string, answer: string, evidence: string, grounding: string, fields?: string[]): string | null {
  const m = FLAG.exec(flag);
  if (!m) return null;
  const name = m[2];
  const words = norm(name).split(' ').filter((w) => w && !LINK.has(w));
  if (!words.length) return null;
  // Trim trailing status / state / work-tag / record-id tokens first, as names.ts pieces() does: "Fort Liberty Services
  // SDVOSB" is still a company, and "Federal Training Base HVAC" still ends in an organisation head (Codex review of #3489).
  const raw = name.trim().split(/\s+/);
  while (raw.length > 1 && TAIL_TOKEN(raw[raw.length - 1])) raw.pop();
  const core = norm(raw.join(' ')).split(' ').filter((w) => w && !LINK.has(w));
  const last = core[core.length - 1] ?? words[words.length - 1];
  if (words.every((w) => CATEGORY.has(w)) && !HEAD.has(last) && !claimedAsCompany(name, answer)) return 'category';
  const gn = ` ${norm(grounding)} `;
  // A company: word order and full spelling tell companies apart, so neither orderfree nor alias applies (Codex).
  // A company is any name with a legal word or ending in a company suffix from grounding.ts or names.ts (Codex P2: Holdings).
  const company = core.some((w) => LEGAL.has(w)) || COMPANY_TAIL.test(last) || COMPANY_WORDS.has(last) || /\bl l c\b/.test(norm(name));
  // Only a name flag is exempted below: person and office flags keep their own same-record rules (Codex review of
  // #3489: "John Doe" from two contacts in one field; "Small Business Office at Fort Bragg" from two records).
  const isName = m[1] === 'name';
  const parts = name.split(/\s+(?:for|of|at)\s+/i);
  const generic = (p: string) => norm(p).split(' ').filter((w) => w && !LINK.has(w)).every((w) => CATEGORY.has(w));
  // A description has no organisation head: "Federal Training Base" inside a title is still a place to ground (Codex).
  const descriptive = (p: string) => {
    const r = p.trim().split(/\s+/); while (r.length > 1 && TAIL_TOKEN(r[r.length - 1])) r.pop();
    const ws = norm(r.join(' ')).split(' ').filter((w) => w && !LINK.has(w));
    return generic(p) && !HEAD.has(ws[ws.length - 1]);
  };
  const docTitle = (p: string) => generic(p) && norm(p).split(' ').some((w) => DOC.has(w));
  // A document title: it opens with a document word ("Market Report for <customer>"), the rest grounded or generic.
  // At most one named part: two separately grounded entities ("Contracting Division of Fort Bragg") may come from
  // different records, so the pair is never excused (Neon review of #3489).
  // One grounded organisation whose name holds "of" ("Office of Naval Research") is one part (Codex review of #3508).
  const rest = parts.slice(1);
  const whole = name.replace(/^.*?\s+(?:for|of|at)\s+/i, '');
  if (isName && parts.length > 1 && docTitle(parts[0]) && (gn.includes(` ${norm(whole)} `)
    || (rest.filter((p) => !descriptive(p)).length <= 1 && rest.every((p) => descriptive(p) || gn.includes(` ${norm(p)} `))))) return 'title';
  // A field is cut at ';' and ',' (fieldsOf) so words from two listed entries never combine (Codex: "Orion Training Program; Vega Research
  // Program" does not ground "Orion Research Program"). A program is a named thing, so word order counts there too.
  const program = last === 'program' || last === 'programme';
  if ((isName || m[1] === 'office') && words.length >= 2 && !company && !program
    && (fields ?? fieldsOf(evidence)).some((f) => tightRun(words, f))) return 'orderfree';
  if (m[1] === 'acronym' && /^[A-Z0-9&]+$/.test(name)) {
    // Only a line with no lower-case letter is emphasis, heading or not: "### Contact the USACE NWD POC" is prose (Codex, Neon).
    const shouted = answer.split('\n').filter((l) => !/[a-z]/.test(l));
    const runs = shouted.flatMap((l) => l.match(/(?:\b[A-Z]{2,}\b[ \t]+){2,}\b[A-Z]{2,}\b/g) ?? []);
    // Every use must be emphasis: a heading never excuses the same acronym in a claim elsewhere (Codex review of #3489).
    const count = (t: string) => (t.match(new RegExp(`\\b${esc(name)}\\b`, 'g')) ?? []).length;
    const inRuns = runs.reduce((k, r) => k + count(r), 0);
    if (inRuns > 0 && inRuns === count(answer)) return 'shout';
  }
  // Word-bounded: "fort lee" never matches inside "fort leeds" (Max review of #3489).
  const n = ` ${norm(name)} `;
  if (!company) for (const set of ALIASES) for (const a of set) {
    if (n.includes(` ${a} `) && set.some((b) => b !== a && gn.includes(n.replace(` ${a} `, ` ${b} `)))) return 'alias';
  }
  return null;
}

/** The name-family flags minus the false alarms above. `evidence` = tool results; `grounding` = evidence + own words. */
export function dropFalseNameFlags(flags: string[], answer: string, evidence: string, grounding: string): string[] {
  if (!flags.length) return flags;
  const fields = fieldsOf(evidence);
  return flags.filter((f) => !falseNameFlag(f, answer, evidence, grounding, fields));
}
