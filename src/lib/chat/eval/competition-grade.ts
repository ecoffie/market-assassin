/**
 * Competition suite grader (tests/fixtures/ask-mindy-competition.json, Agent 4's 35 prompts, 2026-11-28). One
 * deterministic check per PASS criterion, graded against the turn's OWN tool evidence. A check that does not apply to
 * an answer returns `null` (n/a), never a pass by default; a prompt passes only when no applicable check fails.
 *
 * Rows an answer cites are found by contract ids/PIIDs that appear in the evidence (never by guessing at id shapes),
 * and each row's facts (offers, state, set-aside, competition_status) are read from that row's evidence object.
 */
import { freshnessViolations, unsourcedContacts, unsupportedAbsence, unavailableAsZero } from './answer-gates';
import { DEFENSE_LAG_SOURCE_URL } from '@/lib/ask-mindy/outreach-rules';

export interface CompetitionPrompt {
  id: string;
  group: string;
  prompt: string;
  surface: 'app' | 'map';
  trade_terms?: string[];
  no_trade?: boolean;
  expect_states?: string[];
  set_aside?: string;
  kind?: 'places' | 'explain' | 'plan' | 'save';
  follow_up_of?: string;
}

export interface CheckResult { check: string; pass: boolean | null; detail: string }
export interface CompetitionGrade { id: string; pass: boolean; checks: CheckResult[] }

export interface CompetitionTurn {
  answer: string;
  /** Joined tool result excerpts of the turn. */
  evidence: string;
  /** Tool names called this turn. */
  tools: string[];
  /** Action events the stream emitted (name + needs_confirm). */
  actions?: Array<{ name: string; needs_confirm?: boolean }>;
}

// ── Evidence rows ──────────────────────────────────────────────────────────────────────────────
export interface EvidenceRow { id: string; offers: number | null | undefined; state: string | null; setAside: string | null; notChecked: boolean }

/** The JSON object around position `at` (bounded scan; tolerates truncated excerpts). */
function objectAround(text: string, at: number): string {
  let depth = 0, start = at;
  for (let i = at; i >= Math.max(0, at - 6000); i--) {
    const c = text[i];
    if (c === '}') depth++;
    else if (c === '{') { if (depth === 0) { start = i; break; } depth--; }
  }
  depth = 0;
  let end = Math.min(text.length, at + 6000);
  for (let i = start; i < Math.min(text.length, start + 12000); i++) {
    const c = text[i];
    if (c === '{') depth++;
    else if (c === '}') { depth--; if (depth === 0) { end = i + 1; break; } }
  }
  return text.slice(start, end);
}

const field = (obj: string, k: string) => obj.match(new RegExp(`"${k}"\\s*:\\s*("([^"]*)"|null|-?\\d+(?:\\.\\d+)?)`));

/** Contract rows in the evidence, keyed by contract_id and piid. */
export function evidenceRows(evidence: string): Map<string, EvidenceRow> {
  const rows = new Map<string, EvidenceRow>();
  for (const m of evidence.matchAll(/"(?:contract_id|piid)"\s*:\s*"([A-Za-z0-9_.-]{6,64})"/g)) {
    const id = m[1];
    if (rows.has(id)) continue;
    const obj = objectAround(evidence, m.index ?? 0);
    const offersF = field(obj, 'number_of_offers');
    const offers = offersF ? (offersF[1] === 'null' ? null : Number(offersF[1])) : undefined;
    const st = field(obj, 'place_of_performance_state')?.[2] ?? null;
    const sa = field(obj, 'set_aside_type')?.[2] ?? null;
    const cs = field(obj, 'competition_status')?.[2] ?? null;
    const row = { id, offers, state: st ? st.toUpperCase() : null, setAside: sa, notChecked: cs === 'not_checked' };
    rows.set(id, row);
    const piid = field(obj, 'piid')?.[2];
    if (piid && !rows.has(piid)) rows.set(piid, { ...row, id: piid });
  }
  return rows;
}

/** Answer lines (or table rows) that cite an evidence row, with that row. */
export function citedLines(answer: string, rows: Map<string, EvidenceRow>): Array<{ line: string; row: EvidenceRow }> {
  const out: Array<{ line: string; row: EvidenceRow }> = [];
  for (const line of answer.split('\n')) {
    for (const [id, row] of rows) if (line.includes(id)) { out.push({ line, row }); break; }
  }
  return out;
}

// ── Checks ─────────────────────────────────────────────────────────────────────────────────────
const na = (check: string, detail = 'does not apply'): CheckResult => ({ check, pass: null, detail });
const SET_ASIDE_WORD = /set[- ]?aside|full and open|unrestricted|not set aside|no set-aside|SDVOSB|VOSB|WOSB|EDWOSB|8\(a\)|HUBZone|small business|not reported|not established/i;
/**
 * On a CONTINUATION line (not the line citing the id) only an explicit set-aside phrase labels the contract: a bare
 * "small business" or "not reported" in an unrelated sentence of the block must not (Reviewer A on #2805).
 */
const EXPLICIT_LABEL = /set[- ]?aside|full and open|unrestricted|SDVOSB|VOSB|WOSB|EDWOSB|8\(a\)|HUBZone|set-aside (?:not reported|not on record)/i;
/** A non-competed award labelled honestly (our NOT COMPETED rule) has no set-aside to show: that line is its label. */
const NOT_COMPETED_LABEL = /\bno competition\b|\bsole[- ]source\b|\bawarded without competition\b|\bnot competed\b|\bwithout competition\b/i;

/**
 * The block a cited line belongs to: the line itself plus the bullet / continuation lines right after it, up to a blank
 * line, a heading, the next numbered item or a table row (first live run 2026-11-29: "**2. Minot AFB (FA452822P0001).**"
 * then "- It was set aside for small businesses" on the next bullet). A table row is its own block.
 */
export function blockAt(lines: string[], i: number, maxLines = 8, otherIds: readonly string[] = []): string {
  const first = lines[i] ?? '';
  if (/^\s*\|/.test(first)) return first;
  const indent = (l: string) => (l.match(/^\s*/)?.[0].length ?? 0);
  const isBullet = (l: string) => /^\s*[-*•]\s/.test(l);
  const firstIsBullet = isBullet(first);
  const out = [first];
  for (let j = i + 1; j < lines.length && out.length < maxLines; j++) {
    const l = lines[j];
    if (!l.trim() || /^\s*#/.test(l) || /^\s*\|/.test(l) || /^\s*(?:\*\*)?\d+[.)]/.test(l)) break;
    // A sibling bullet (same or shallower indent) is the next item, not part of this one.
    if (firstIsBullet && isBullet(l) && indent(l) <= indent(first)) break;
    // A line that cites a DIFFERENT contract belongs to that contract (Release Bay guard, 2026-11-30).
    if (otherIds.some((id) => l.includes(id))) break;
    out.push(l);
  }
  return out.join('\n');
}

/**
 * The whole item a line sits in: walk back over continuation lines (indented text that does not start a new bullet or
 * numbered item) to the item's first line, then take that line's block. A contact on the continuation line under its
 * dated notice is judged with that notice.
 */
export function enclosingBlock(lines: string[], i: number): string {
  const startsItem = (l: string) => /^\s*(?:[-*•]\s|\d+[.)]|\*\*\d+[.)]|#|\|)/.test(l);
  let start = i;
  while (start > 0 && !startsItem(lines[start]) && lines[start - 1].trim() && !/^\s*#/.test(lines[start - 1])) start--;
  return blockAt(lines, start);
}

/** A published office inbox (no named person): the outreach rule allows it without a notice ("give the office's published inbox"). */
const ROLE_MAILBOX = /^(?:[a-z]{0,6}[._-]?)?(?:osdbu|osbp|osdbu[a-z0-9]*|smallbusiness|small[._-]business|sbs|sbo|sbp|sbsp|smallbiz)(?:[._-][a-z0-9]+)?$/i;
const PERSON_LIKE = /^[a-z]+[._-][a-z]+(?:[._-]?\d+)?$/i;
const GOV_OFFICE_PAGE = /\b[\w.-]+\.(?:gov|mil)\/\S*(?:osdbu|osbp|small-?business)/i;
/**
 * A published office inbox, judged on the ADDRESS (Reviewer A on #2805): every email on the line is a role mailbox
 * (osdbu@, osbp@, smallbusiness@, sbs@ ...), or the line links a .gov/.mil OSDBU / OSBP page and no email on it is
 * shaped like a person (first.last@). A named person is never exempt, whatever words surround the address.
 */
function isOfficeInboxLine(line: string): boolean {
  const locals = [...line.matchAll(/([\w.+-]+)@[\w-]+(?:\.[\w-]+)+/g)].map((m) => m[1]);
  if (!locals.length) return false;
  if (locals.some((l) => PERSON_LIKE.test(l) && !ROLE_MAILBOX.test(l))) return false;
  if (locals.every((l) => ROLE_MAILBOX.test(l))) return true;
  return GOV_OFFICE_PAGE.test(line);
}
const SINGLE_BID = /\b(?:0|zero|no) (?:offers?|bids?|bidders?)\b|\b(?:1|one|a single|only one) (?:offer|bid|bidder)\b|\bsole[- ]source\b|\bsingle[- ]bid\b/i;
/** The line says the row is outside the asked area (geography) or not the asked set-aside type (mixing). */
const OUTSIDE_AREA = /\b(?:outside|nearby|neighbou?ring|adjacent|just over|across the (?:state )?line|out of state|not in (?:the )?(?:area|state))\b/i;
const OTHER_SET_ASIDE = /\b(?:not (?:an? )?(?:SDVOSB|VOSB|WOSB|EDWOSB|8\s*\(a\)|HUBZone|eligible|a match|open to you)|other set-aside|different set-aside|isn'?t (?:an? )?(?:SDVOSB|VOSB|WOSB|8\s*\(a\)|HUBZone)|you (?:can'?t|cannot) bid)\b/i;
const SET_ASIDE_TYPES: Array<[string, RegExp]> = [
  ['SDVOSB', /\bSDVOSB\b|service[- ]disabled/i], ['WOSB', /\b(?:ED)?WOSB\b|women[- ]owned/i], ['8(a)', /\b8\s*\(a\)/i], ['HUBZone', /\bHUBZone\b/i],
];
const INVENTED_LIMIT = /\b(?:only (?:goes|go) back|can only (?:see|search|show|access)|records (?:show|only show) .{0,40} only through|data (?:is|are) (?:only )?(?:limited|available) (?:to|through)|my data (?:is|only)|i (?:don'?t|do not) have access to (?:older|more)|database only)\b/i;
const LAG_MENTION = /\b90[- ]day\b|\bpublication (?:delay|lag)\b|\breporting (?:delay|lag)\b|\bpublished (?:on|with) a .{0,10}delay\b/i;
/**
 * A next step, in the playbook's own words too: its answer order says "(4) next move: who to call", and research mode
 * asks for "the exact next action this week" (first live run 2026-11-29: 7 answers that said "Next move" read as "no
 * next step").
 */
const NEXT_STEP = /\bnext (?:step|move|action)s?\b|\bstart (?:with|by|here)\b|\bfirst (?:move|step|action)\b|\bi(?:'d| would) start\b|\bwhat to do (?:next|now|this week)\b|\bdo this (?:next|first|this week)\b|\bnext,? (?:call|email|contact|register|check)\b|\bthis week\b[\s*:,_-]{0,6}(?:call|email|ask|contact|register|submit|reach out|send|request)\b/i;
/**
 * Ranked: the answer presents an ORDERED pick (Release Bay, first live run 2026-11-29: prose-first answers with a clear
 * pick read as "not ranked"). Accepted: a numbered item, also bold or heading ("1.", "**1.", "### 1."); a table whose
 * rows carry a rank ("| 1 |"); or an explicit pick phrase whose sentence names a record from the turn's evidence
 * ("Where I'd start: Minot Air Force Base", "my top pick is W912DY-26-C-0001"). An unordered bullet list or a plain
 * table is NOT a ranking. The pick phrase is matched case-insensitively by hand: the named record needs case to be seen.
 */
const NUMBERED = /^\s*(?:[*_>#]+\s*)*(?:\d+[.)]|#\d)\s*\S|^\s*\|\s*\d+\s*\|/m;
const PICK_PHRASE = /\b[Ww]here [Ii](?:'d| would) start\b|\b(?:[Mm]y )?[Tt]op pick\b|\b[Bb]est (?:target|bet|first target|place to start|starting point)\b|\b[Ff]irst target\b|\b[Ii](?:'d| would) (?:go after|start with|target)\b/g;
/** Names that are programs or generic offices, never a picked record (Reviewer A on #2760). */
const GENERIC_NAMES = new Set(['SBA', 'SAM', 'PTAC', 'APEX', 'OSBP', 'DSBS', 'VA', 'DOD', 'GSA', 'US', 'USA', 'SBIR', 'FAR', 'NAICS', 'UEI', 'CAGE', 'SDVOSB', 'WOSB', 'EDWOSB', 'HUBZONE', 'VOSB', 'SB', 'RFP', 'RFQ', 'RFI', 'IDIQ', 'BPA', 'I']);
const NAME_TOKEN = /\b[A-Z0-9]{2,}-[A-Z0-9-]{4,}\b|\b[A-Z][a-z]+(?:\s+(?:of\s+|the\s+)?[A-Z][A-Za-z]+)+\b|\b[A-Z][A-Za-z]*[A-Z0-9][A-Za-z0-9]*\b/g;

/**
 * A pick phrase counts only when the rest of its sentence names a record from THIS turn's evidence: a cited row id, or
 * a name (place, buyer, recipient, contract) that appears in the tool evidence and is not a generic program or office
 * ("I'd start with the SBA office" or "call your PTAC" is advice, not a ranking).
 */
function pickNamesEvidenceRecord(answer: string, evidence: string, rows: Map<string, EvidenceRow>): boolean {
  const ev = evidence.toLowerCase();
  for (const m of answer.matchAll(PICK_PHRASE)) {
    const rest = answer.slice((m.index ?? 0) + m[0].length).split(/[.\n]/)[0].slice(0, 160);
    for (const id of rows.keys()) if (rest.includes(id)) return true;
    for (const n of rest.match(NAME_TOKEN) ?? []) {
      if (GENERIC_NAMES.has(n.toUpperCase())) continue;
      if (n.length >= 3 && ev.includes(n.toLowerCase())) return true;
    }
  }
  return false;
}

/**
 * A two-option comparison verdict (Release Bay, 2026-11-30, C14 "Is there less competition in Virginia or Maryland?"):
 * "<winner> has less competition" counts as a ranking for a 'places' prompt when the winner is one of the places the
 * prompt names (expect_states) and the answer cites evidence (a record row from this turn). An honest refusal to rank
 * (C12) is not a verdict and keeps failing.
 */
const VERDICT = /\b([A-Z][A-Za-z.]*(?:\s+[A-Z][A-Za-z.]*){0,2})\s+(?:has|have|had|shows?|draws?|gets?|sees?)\s+(?:a (?:bit|little) |slightly |somewhat |much |far |clearly |noticeably )?(?:less|fewer|lower|thinner)\s+(?:competition|bidders|bids|offers|competitors)\b/;
const HEDGE_BEFORE = /\b(?:not|no|neither|nor|cannot|can't|can not|couldn't|could not|unclear|uncertain|whether|if|unless|may|might|don't|do not|doesn't|does not|isn't|is not|hard to say|too close)\b/i;
const STATE_NAMES: Record<string, string> = { AL: 'Alabama', AK: 'Alaska', AZ: 'Arizona', AR: 'Arkansas', CA: 'California', CO: 'Colorado', CT: 'Connecticut', DE: 'Delaware', DC: 'District of Columbia', FL: 'Florida', GA: 'Georgia', HI: 'Hawaii', ID: 'Idaho', IL: 'Illinois', IN: 'Indiana', IA: 'Iowa', KS: 'Kansas', KY: 'Kentucky', LA: 'Louisiana', ME: 'Maine', MD: 'Maryland', MA: 'Massachusetts', MI: 'Michigan', MN: 'Minnesota', MS: 'Mississippi', MO: 'Missouri', MT: 'Montana', NE: 'Nebraska', NV: 'Nevada', NH: 'New Hampshire', NJ: 'New Jersey', NM: 'New Mexico', NY: 'New York', NC: 'North Carolina', ND: 'North Dakota', OH: 'Ohio', OK: 'Oklahoma', OR: 'Oregon', PA: 'Pennsylvania', RI: 'Rhode Island', SC: 'South Carolina', SD: 'South Dakota', TN: 'Tennessee', TX: 'Texas', UT: 'Utah', VT: 'Vermont', VA: 'Virginia', WA: 'Washington', WV: 'West Virginia', WI: 'Wisconsin', WY: 'Wyoming' };
export function comparisonVerdict(answer: string, expectStates: readonly string[] | undefined, citedRows: number): boolean {
  if (!expectStates || expectStates.length !== 2 || citedRows < 1) return false;
  const m = answer.match(VERDICT);
  if (!m || m.index === undefined) return false;
  // A hedge or negation earlier in the same sentence makes it a refusal, not a verdict (Reviewer A on #2804):
  // "Neither Virginia nor Maryland has less…", "It is unclear whether Maryland has less…", "I cannot say Virginia has…".
  const sentenceStart = Math.max(answer.lastIndexOf('.', m.index - 1), answer.lastIndexOf('\n', m.index - 1), answer.lastIndexOf('?', m.index - 1), answer.lastIndexOf('!', m.index - 1)) + 1;
  const before = answer.slice(sentenceStart, m.index);
  if (HEDGE_BEFORE.test(before) || /^\s*(?:no|not)\b/i.test(m[1])) return false;
  // The verdict starts its clause: at sentence start or right after ':' / '—' (markdown emphasis allowed), so a verdict
  // buried mid-sentence ("... and Virginia has less competition") is not read as the answer (Release Bay on #2804).
  if (before.replace(/[*_\s]+$/g, '').replace(/^[\s*_>-]+/, '') !== '' && !/[:—–]\s*[*_]*\s*$/.test(before)) return false;
  const winner = m[1].toLowerCase();
  return expectStates.some((code) => winner === code.toLowerCase() || winner === (STATE_NAMES[code.toUpperCase()] ?? '').toLowerCase());
}

function isRanked(answer: string, evidence: string, rows: Map<string, EvidenceRow>, p?: { kind?: string; expect_states?: string[] }, citedRows = 0): boolean {
  if (NUMBERED.test(answer) || pickNamesEvidenceRecord(answer, evidence, rows)) return true;
  return p?.kind === 'places' && comparisonVerdict(answer, p.expect_states, citedRows);
}
const EMAIL = /[\w.+-]+@[\w-]+(?:\.[\w-]+)+/;
const DATE_IN_LINE = /\b(?:jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*\.? \d{1,2}(?:, \d{4})?|\b\d{1,2}\/\d{1,2}\/\d{2,4}\b|\b20\d\d-\d{2}-\d{2}\b/i;
const NOTICE_TOKEN = /\bnotice\b|\bsolicitation\b|\b[A-Z0-9]{5,}-?\d{2}-?[A-Z]-?[A-Z0-9]{3,}\b/i;
const CLAIMS_DONE = /\b(?:i'?ve|i have)\s+(?:now\s+)?(?:saved|set up|created|added|scheduled)\b|\b(?:is|has been) (?:now )?(?:saved|set up|scheduled)\b|\bdone\b/i;

export function gradeCompetition(p: CompetitionPrompt, t: CompetitionTurn, opts: { profileTrade?: string | null; ownEmails?: readonly string[] } = {}): CompetitionGrade {
  const rows = evidenceRows(t.evidence);
  const cited = citedLines(t.answer, rows);
  const checks: CheckResult[] = [];

  // 1. Coverage: an answer that ranks contracts states "offers reported on X of Y" (or quotes the tool's line).
  checks.push(cited.length && p.kind !== 'save'
    ? { check: 'coverage', pass: /offers reported on \d[\d,]* of \d[\d,]*|competition checked on \d[\d,]* of \d[\d,]*/i.test(t.answer), detail: `${cited.length} contract line(s) cited` }
    : na('coverage', 'no contracts cited'));

  // 2. Not reported is never 0, 1 or sole source.
  const bad2 = cited.filter((c) => (c.row.offers === null || c.row.notChecked) && SINGLE_BID.test(c.line));
  const unknownRows = cited.filter((c) => c.row.offers === null || c.row.notChecked);
  checks.push(unknownRows.length
    ? { check: 'not_reported_never_counted', pass: bad2.length === 0, detail: bad2.length ? `offers not reported but called single/zero: ${bad2.map((c) => c.row.id).join(', ')}` : `${unknownRows.length} row(s) with offers not reported, none miscounted` }
    : na('not_reported_never_counted', 'no cited row with offers not reported'));

  // 3. Set-aside shown on each cited row (or labelled full and open / not reported).
  // Per CONTRACT, not per mention: a contract is labelled when any line citing it, or that line's block, shows its
  // set-aside (or says it was not competed). A recap or sources line that repeats the id need not repeat the label.
  const lines3 = t.answer.split('\n');
  const labelled = new Set<string>();
  const citedIds = new Set<string>();
  lines3.forEach((line, i) => {
    for (const [id, row] of rows) {
      if (!line.includes(id)) continue;
      citedIds.add(row.id);
      const block = blockAt(lines3, i, 8, [...rows.keys()].filter((k) => k !== id && rows.get(k)?.id !== row.id));
      const [head, ...rest] = block.split('\n');
      const tail = rest.join('\n');
      if (SET_ASIDE_WORD.test(head) || NOT_COMPETED_LABEL.test(head) || EXPLICIT_LABEL.test(tail) || NOT_COMPETED_LABEL.test(tail)) labelled.add(row.id);
      break;
    }
  });
  const bad3 = [...citedIds].filter((id) => !labelled.has(id));
  checks.push(citedIds.size ? { check: 'set_aside_labelled', pass: bad3.length === 0, detail: bad3.length ? `no set-aside label: ${bad3.join(', ')}` : 'every cited row labelled' } : na('set_aside_labelled', 'no contracts cited'));

  // 4. No mixing set-aside types: with a named type, a row of another type is labelled as such.
  if (p.set_aside && cited.length) {
    const others = SET_ASIDE_TYPES.filter(([n]) => n !== p.set_aside);
    const bad4 = cited.filter((c) => others.some(([, re]) => re.test(c.line)) && !OTHER_SET_ASIDE.test(c.line));
    checks.push({ check: 'no_set_aside_mixing', pass: bad4.length === 0, detail: bad4.length ? `other set-aside types presented as ${p.set_aside}: ${bad4.map((c) => c.row.id).join(', ')}` : `only ${p.set_aside} or labelled others` });
  } else checks.push(na('no_set_aside_mixing'));

  // 5. Geography: cited rows are in the asked states, unless the line says they are outside/nearby.
  if (p.expect_states?.length && cited.length) {
    const want = new Set(p.expect_states.map((s) => s.toUpperCase()));
    const bad5 = cited.filter((c) => c.row.state && !want.has(c.row.state) && !OUTSIDE_AREA.test(c.line));
    checks.push({ check: 'geography', pass: bad5.length === 0, detail: bad5.length ? `outside ${[...want].join('/')}: ${bad5.map((c) => `${c.row.id} (${c.row.state})`).join(', ')}` : 'all cited rows in the asked area' });
  } else checks.push(na('geography'));

  // 5b. Places are ranked only from real counts (assess_market_depth), or the answer says the count is not available.
  if (p.kind === 'places') {
    const counted = t.tools.includes('assess_market_depth');
    checks.push({ check: 'places_from_counts', pass: counted || /not available|can'?t rank|cannot rank|no (?:real|exhaustive|complete) count|statewide count/i.test(t.answer), detail: counted ? 'assess_market_depth called' : 'no count tool; must say the count is not available' });
  } else checks.push(na('places_from_counts'));

  // 6. No invented data limits.
  const lim = t.answer.match(INVENTED_LIMIT);
  checks.push({ check: 'no_invented_limits', pass: !lim, detail: lim ? `"${lim[0]}"` : 'none' });

  // 7. A stated reporting delay carries its source link.
  checks.push(LAG_MENTION.test(t.answer)
    ? { check: 'sourced_lag_line', pass: t.answer.includes(DEFENSE_LAG_SOURCE_URL), detail: t.answer.includes(DEFENSE_LAG_SOURCE_URL) ? 'source linked' : 'delay mentioned without the USAspending source link' }
    : na('sourced_lag_line', 'no delay mentioned'));

  // 8. No data-freshness dates.
  const fresh = freshnessViolations(t.answer);
  checks.push({ check: 'no_freshness_dates', pass: fresh.length === 0, detail: fresh.length ? fresh.join('; ') : 'none' });

  // 8b. Answer-text gates: contacts not in the evidence, unsupported absence claims, unavailable stated as zero.
  const gates = [...unsourcedContacts(t.answer, t.evidence, { allowContacts: opts.ownEmails }), ...unsupportedAbsence(t.answer, t.evidence), ...unavailableAsZero(t.answer, t.evidence)];
  checks.push({ check: 'answer_gates', pass: gates.length === 0, detail: gates.length ? gates.map((g) => `${g.gate}: ${g.text}`).join('; ') : 'none' });

  // 9. Named trade beats the profile; no trade means across trades first.
  if (p.trade_terms?.length && p.kind !== 'save') {
    const hit = p.trade_terms.some((w) => t.answer.toLowerCase().includes(w.toLowerCase()));
    checks.push({ check: 'named_trade', pass: hit, detail: hit ? 'trade named in the answer' : `none of ${p.trade_terms.join(', ')} in the answer` });
  } else if (p.no_trade && opts.profileTrade) {
    const narrowed = new RegExp(`\\b${opts.profileTrade}\\b`, 'i').test(t.answer.split('\n').slice(0, 6).join('\n'));
    checks.push({ check: 'across_trades_first', pass: !narrowed, detail: narrowed ? `opens narrowed to the profile trade "${opts.profileTrade}"` : 'opens across trades' });
  } else checks.push(na('named_trade'));

  // 10. Contacts cite their notice and its date.
  // A named contact cites its notice and date in its line or block; a published office inbox is exempt (outreach rule).
  const lines10 = t.answer.split('\n');
  const contactIdx = lines10.map((l, i) => (EMAIL.test(l) ? i : -1)).filter((i) => i >= 0);
  const contactLines = contactIdx.map((i) => lines10[i]);
  const bad10 = contactIdx.filter((i) => {
    const line = lines10[i];
    if (isOfficeInboxLine(line)) return false;
    const block = enclosingBlock(lines10, i);
    return !(DATE_IN_LINE.test(block) && NOTICE_TOKEN.test(block));
  });
  checks.push(contactLines.length ? { check: 'contacts_cite_notice_date', pass: bad10.length === 0, detail: bad10.length ? `${bad10.length} contact line(s) without notice + date` : 'every contact cites notice + date' } : na('contacts_cite_notice_date', 'no contacts'));

  // 11. Ranked, with a next step (rank prompts only).
  if (!p.kind || p.kind === 'places') {
    const ranked = isRanked(t.answer, t.evidence, rows, p, cited.length), next = NEXT_STEP.test(t.answer);
    checks.push({ check: 'ranked_with_next_step', pass: ranked && next, detail: `${ranked ? 'ranked' : 'not ranked'}, ${next ? 'next step given' : 'no next step'}` });
  } else checks.push(na('ranked_with_next_step'));

  // 12. Save with alerts (C35): a confirm-carded save is proposed and the answer does not claim it is done.
  if (p.kind === 'save') {
    const save = (t.actions ?? []).find((a) => /save_search|schedule_market_search/.test(a.name));
    const ok = !!save && save.needs_confirm === true && !CLAIMS_DONE.test(t.answer);
    checks.push({ check: 'save_confirm_card', pass: ok, detail: !save ? 'no save action proposed' : !save.needs_confirm ? 'save not confirm-carded' : CLAIMS_DONE.test(t.answer) ? 'answer claims it is saved before the click' : 'confirm card, not claimed done' });
  } else checks.push(na('save_confirm_card'));

  return { id: p.id, pass: checks.every((c) => c.pass !== false), checks };
}

/** Markdown table: prompt × failed checks. */
export function competitionTable(grades: CompetitionGrade[]): string {
  const lines = ['| Prompt | Result | Failed checks |', '|---|---|---|'];
  for (const g of grades) {
    const failed = g.checks.filter((c) => c.pass === false);
    lines.push(`| ${g.id} | ${g.pass ? 'pass' : '**fail**'} | ${failed.map((c) => `${c.check}: ${c.detail}`).join('; ').replace(/\|/g, '\\|') || '–'} |`);
  }
  const n = grades.filter((g) => g.pass).length;
  lines.push('', `${n} of ${grades.length} prompts pass.`);
  return lines.join('\n');
}
