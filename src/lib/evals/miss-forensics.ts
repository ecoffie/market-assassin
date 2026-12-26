/**
 * Miss forensics: for each record a reference answer cites, did the candidate EVER retrieve it, in ANY run?
 *
 * Why this exists (docs/agents/known-traps.md, T9 summary-claims-unchecked): a per-run diff
 * (scripts/eval/app-arm/coverage-diff.mts) labels a record "never retrieved" in every run that lacks it, and its totals
 * add those labels up across runs. Read as a summary, "113 never retrieved" became "Haiku never found the Tampa VA
 * janitorial contract". The forensics then showed that some runs did retrieve it and just left it out of the plan.
 * This helper answers per record, across every run, and refuses to call a record never found when any run retrieved it.
 *
 * Pure: no I/O. Inputs are saved trace text (answers and tool-result excerpts), so it works offline on any run dir.
 */
import { normalizeRecordId } from '../records/record-keys';

/**
 * Record ids: a letter-and-digit token of 8 to 40 characters with at least 3 digits and 2 letters (80KSC024FA110,
 * 70RTAC26R00000007, PANMCC-27-P-0000061064). Dollar figures, dates and NAICS codes have no letters. Reports,
 * Federal Register entries and standards (GAO-26-107850, NIST-800-171) are not records.
 */
const ID = /(?<![A-Za-z0-9_-])(?=[A-Z0-9_-]*\d[A-Z0-9_-]*\d[A-Z0-9_-]*\d)(?=[A-Z0-9_-]*[A-Z][A-Z0-9_-]*[A-Z])[A-Z0-9][A-Z0-9_-]{6,38}[A-Z0-9](?![A-Za-z0-9_-])/g; // trap-ok: this IS the shared record-id rule (T9)
/** A SAM notice id: 32 hex characters, usually lowercase (d9996c25cfa144eda9a9ad2eeec90cb8; Codex on #3547). */
const NOTICE_HEX = /(?<![A-Za-z0-9_-])[0-9a-f]{32}(?![A-Za-z0-9_-])/gi;
const NOT_RECORD = /^(?:GAO|FR|NIST|ISO|IEC|FAR|DFARS|RFO|MIL|FIPS|SP|NFPA|ASTM|ANSI|IEEE|UFC|OSHA|PL|HR|EO|OMB)[-_]/;
/** A date or fiscal-year token that the id pattern can still reach (FY2026-Q3, 2026-12-01T00Z). */
// An ISO timestamp needs a real month/day and the T: a 32-hex SAM notice id can start with 8 digits (Neon on #3547).
export const DATE_LIKE = /^(?:FY\d{2,4}(?:Q\d)?|(?:19|20)\d{2}(?:0[1-9]|1[0-2])(?:0[1-9]|[12]\d|3[01])T\d{2,6}(?:\d{2})?Z?|Q\d(?:FY)?\d{2,4})$/;
/** A value under a UEI / DUNS / CAGE key in tool-result text: `"recipient_uei": "ZCCVJNG4D9R3"`. */
const ENTITY_KEY_VALUE = /"\w*(?:uei|duns|cage)\w*"\s*:\s*"([A-Za-z0-9-]{5,15})"/gi;

export const normId = (s: string) => s.replace(/[-_\s]/g, '').toUpperCase();

/**
 * Every whole identifier token in tool-result text, normalized. Whole tokens only: W912DY24C0001 must not match inside
 * W912DY24C00010 (Codex on #3547). An underscored token counts whole and by its parts, so a USAspending key
 * (CONT_AWD_<piid>_<agency>_...) yields its PIID; hyphens stay inside a token (W912DY-24-C-0001 is one PIID).
 */
export function idTokens(text: string): Set<string> {
  const out = new Set<string>();
  for (const t of text.split(/[^A-Za-z0-9_-]+/)) {
    if (!t) continue;
    out.add(normId(t)); // 80XYZ027VABHB3_RFI as written
    // A generated award key CONT_AWD_<piid>_<agency>_<parent piid>_<agency> is ONE record, its own PIID: the parent
    // vehicle in it was not returned (Codex on #3547), so parse it as record-keys does.
    if (/^CONT_(?:AWD|IDV)_/i.test(t)) { out.add(normId(normalizeRecordId(t))); continue; }
    if (t.includes('_')) for (const part of t.split('_')) if (part) out.add(normId(part)); // 80XYZ027VABHB3_RFI
    // W912DY24C0001-P00001 (a PIID with its modification): every hyphen prefix, so the base PIID matches while
    // W912DY24C00010 still does not (break-it pass on #3547). Prefixes, not parts: W912DY-25-R-0001 is one id.
    if (t.includes('-')) { const parts = t.split('-'); for (let i = 1; i < parts.length; i++) out.add(normId(parts.slice(0, i).join('-'))); }
  }
  return out;
}

/**
 * Query echoes in a tool result: what the caller ASKED for, not what came back. A not-found get_award_detail still
 * echoes `queried.piid` with `award: null` (src/mcp/tools/award-detail.ts), so its PIID is not a retrieval (Codex on
 * #3547), and its `_ai_hint` prose names the PIID too ("No USASpending award matched <piid>"). Removes those keys
 * with their value (a string, an array, or an object up to two levels of nesting). Filter receipts echo the request
 * too: search_idv_contracts returns `applied_filters: [{filter: 'parent_id', value: '<piid>_<agency>'}]` and
 * `scope.parent_ids` even when it finds no orders (src/mcp/tools/idv-contracts.ts; adversarial pre-review on #3547), plus
 * `map.url` (`parent=CONT_IDV_<piid>_<agency>`) and a `reason` that names the queried PIID (src/lib/vehicles/task-order-search.ts);
 * a get_award_detail that matched nothing names the PIID in `disambiguation` (src/mcp/tools/award-detail.ts). Neon on #3547.
 */
const ECHO_KEYS = 'queried|query|query_summary|requested|request|input|params|args|arguments|_ai_hint|_meta|hint|note|message|applied_filters|refused_filters|ignored_args|filters|parent_ids|map|reason|disambiguation|scope';
const ECHO = new RegExp(`"(?:${ECHO_KEYS})"\\s*:\\s*(?:"(?:[^"\\\\]|\\\\.)*"|\\[(?:[^\\[\\]]|\\[[^\\[\\]]*\\])*\\]|\\{(?:[^{}]|\\{(?:[^{}]|\\{[^{}]*\\})*\\})*\\})`, 'g');
/** An echo key whose value the excerpt cut off before it closed: everything from it to the end is the echo. */
// Only a value that OPENS (a string, array or object): `"note":null` before the records is closed (adversarial pre-review).
const OPEN_ECHO_TAIL = new RegExp(`"(?:${ECHO_KEYS})"\\s*:\\s*(?=["\\[{])[\\s\\S]*$`);
export function stripQueryEchoes(text: string, truncated = false): string {
  const closed = text.replace(ECHO, '"_echo":null').replace(UNFETCHED_PARENT, '"_unfetched":null').replace(RELATION_ID, '"_relation":null')
    .replace(SCOPE_LABEL, '"_relation":null');
  // A cut excerpt can end inside an echo ({"queried":{"piid":"X"},"_ai_hint":{"summary":"No award matched X. Do no…).
  // Only for a cut excerpt: an id after that point is unknown, never a retrieval (Neon on #3547).
  // The last token of a cut excerpt may be cut too (W912DY24C0001|0): it is not a whole id (Codex on #3547).
  return truncated ? closed.replace(OPEN_ECHO_TAIL, '').replace(OPEN_UNFETCHED_PARENT, '').replace(/[A-Za-z0-9_-]+$/, '') : closed;
}

/**
 * Relationship pointers, not returned records (Codex on #3547): an order names its parent vehicle in
 * `parentIdvPiid`/`parentIdvId` (get_expiring_contracts: `parent_vehicle_piid`/`parent_vehicle_id`), and get_award_detail's `parent_award` is only a returned record when its status is
 * 'found' (unknownParentAward() keeps the PIID with status 'unknown'). A fetched parent (`"status":"found"`) still counts.
 * get_award_detail's ambiguous `candidates[]` (AwardCandidate) name the parent as `parentPiid` (Neon on #3547).
 */
const RELATION_ID = /"(?:parentIdvPiid|parentIdvId|parent_vehicle_piid|parent_vehicle_id|parent_idv_piid|parent_idv_id|parent_piid|parent_award_piid|parentAwardPiid|parentPiid|parent_id)"\s*:\s*(?:"(?:[^"\\]|\\.)*"|null)/g;
/** parentScopeMeta's `scope.label` is the parent it scoped to (CONT_IDV_<piid>_<agency>), not a returned record. Other labels are text. */
const SCOPE_LABEL = /"label"\s*:\s*"CONT_(?:IDV|AWD)_[^"]*"/g;
/** A cut excerpt that ends inside a `parent_award` with no "found" status: an unfetched parent, not a record (Neon on #3547). */
const OPEN_UNFETCHED_PARENT = /"parent_award"\s*:\s*\{(?:(?!"status"\s*:\s*"found")[^{}]|\{[^{}]*\})*$/;
const UNFETCHED_PARENT = /"parent_award"\s*:\s*\{(?:[^{}]|\{[^{}]*\})*"status"\s*:\s*"unknown"(?:[^{}]|\{[^{}]*\})*\}/g;

/** Ids a tool result RETURNED: whole tokens, with query echoes left out. */
export function returnedIdTokens(evidence: string, truncated = false): Set<string> {
  return idTokens(stripQueryEchoes(evidence, truncated));
}

/** Record ids cited in text, normalized and de-duplicated. */
/** A generated USAspending award key (any length, `_-NONE-_-NONE-` too) is ONE record: its own PIID. */
const AWARD_KEY = /(?<![A-Za-z0-9_-])CONT_(?:AWD|IDV)_[A-Za-z0-9_-]+/g;

export function recordIds(raw: string): string[] {
  const text = raw.replace(AWARD_KEY, (k) => normalizeRecordId(k));
  return [...new Set([...(text.match(ID) ?? []), ...(text.match(NOTICE_HEX) ?? [])].filter((x) => !NOT_RECORD.test(x)).map(normId))];
}

/** "UEI ZCCVJNG4D9R3", "(UEI: ZCCVJNG4D9R3)", "CAGE code 1ABC5" in prose: a company id the text itself labels. */
const ENTITY_LABELLED = /\b(?:UEI|DUNS|CAGE)(?:\s+(?:code|number|no\.?|#))?\s*[:#=]?\s*\(?([A-Za-z0-9-]{5,15})\b/gi;

/**
 * Entity identifiers (UEI, DUNS, CAGE) in tool-result text (as key values) or in prose (labelled "UEI X"): companies,
 * never records.
 */
export function entityIds(text: string): Set<string> {
  const out = new Set<string>();
  for (const m of text.matchAll(ENTITY_KEY_VALUE)) out.add(normId(m[1]));
  for (const m of text.matchAll(ENTITY_LABELLED)) out.add(normId(m[1]));
  return out;
}

export interface ForensicCall {
  tool: string;
  /** The saved result text (excerpt) of the call. */
  evidence: string;
  /** The saved excerpt was cut: an id missing from it may still have been retrieved. */
  truncated?: boolean;
  /** The call failed: its evidence is not a retrieval. */
  error?: boolean;
}

export interface ForensicRun {
  run: string;
  answer: string;
  calls: ForensicCall[];
  /**
   * The run crashed or answered nothing: what it did not show is unknown, like a cut result (break-it pass on #3547:
   * three timed-out runs must not make every reference record "never retrieved").
   */
  incomplete?: boolean;
}

export type RecordFate = 'used' | 'retrieved_not_used' | 'never_retrieved' | 'unknown_truncated';

export interface RecordForensics {
  id: string;
  fate: RecordFate;
  /** Runs whose answer cites it. */
  usedIn: string[];
  /** Runs whose tool results contain it (whether or not the answer used it). */
  retrievedIn: string[];
  /** Tools whose results contained it, across runs. */
  retrievedBy: string[];
}

export interface MissForensics {
  records: RecordForensics[];
  /** Ids the reference cited that are companies (UEI/DUNS/CAGE) or dates, left out of every count. */
  excluded: { entity: string[]; date: string[] };
  counts: Record<RecordFate, number>;
  /** For retrieved-but-not-used records: how many each tool retrieved, largest first, with its share. */
  topTools: { tool: string; records: number; share: number }[];
}

/**
 * Per record the reference cites, across ALL candidate runs:
 *   used               — some run's answer cites it;
 *   retrieved_not_used — no answer cites it, but some run's tool results contain it;
 *   unknown_truncated  — no run shows it, but some successful result was cut, or a run crashed or answered nothing
 *                        (it may have been retrieved);
 *   never_retrieved    — no run shows it and no result was cut.
 */
export function missForensics(
  referenceAnswer: string,
  runs: ForensicRun[],
  /** `referenceIds`: the already-vetted records to judge (normalized ids); default = every id the reference answer cites. */
  opts: { referenceEvidence?: string; referenceIds?: readonly string[] } = {},
): MissForensics {
  // With no run there is nothing to say about any record (Neon on #3547): never "never retrieved".
  if (runs.length === 0) throw new Error('missForensics needs at least one candidate run: with none, no record can be called retrieved or missed');
  const okCalls = runs.flatMap((r) => r.calls.filter((c) => !c.error).map((c) => ({ ...c, run: r.run })));
  // Company ids from the candidate's AND the reference's evidence, and ids the reference answer labels as UEI/DUNS/CAGE:
  // a UEI only the reference retrieved is still a company, not a missed record (Neon on #3547).
  const entities = entityIds([...okCalls.map((c) => c.evidence), opts.referenceEvidence ?? '', referenceAnswer].join('\n'));
  const excluded = { entity: [] as string[], date: [] as string[] };
  const cited: string[] = [];
  for (const id of new Set(opts.referenceIds ?? recordIds(referenceAnswer))) {
    if (entities.has(id)) excluded.entity.push(id);
    else if (DATE_LIKE.test(id)) excluded.date.push(id);
    else cited.push(id);
  }
  const answers = runs.map((r) => ({ run: r.run, ids: new Set(recordIds(r.answer)) }));
  const evidence = okCalls.map((c) => ({ run: c.run, tool: c.tool, tokens: returnedIdTokens(c.evidence, !!c.truncated), truncated: !!c.truncated }));
  const anyCut = evidence.some((e) => e.truncated) || runs.some((r) => r.incomplete);

  const records: RecordForensics[] = cited.map((id) => {
    const usedIn = answers.filter((a) => a.ids.has(id)).map((a) => a.run);
    const hits = evidence.filter((e) => e.tokens.has(id));
    const retrievedIn = [...new Set(hits.map((h) => h.run))];
    const retrievedBy = [...new Set(hits.map((h) => h.tool))];
    const fate: RecordFate = usedIn.length ? 'used' : retrievedIn.length ? 'retrieved_not_used' : anyCut ? 'unknown_truncated' : 'never_retrieved';
    return { id, fate, usedIn, retrievedIn, retrievedBy };
  });

  return { records, excluded, ...tally(records) };
}

/** Strongest evidence first: a run that used or retrieved a record outranks one that did not see it. */
export const FATE_RANK: Record<RecordFate, number> = { never_retrieved: 0, unknown_truncated: 1, retrieved_not_used: 2, used: 3 };

function tally(records: RecordForensics[]): Pick<MissForensics, 'counts' | 'topTools'> {
  const counts: Record<RecordFate, number> = { used: 0, retrieved_not_used: 0, never_retrieved: 0, unknown_truncated: 0 };
  for (const r of records) counts[r.fate]++;
  const byTool = new Map<string, number>();
  const rnu = records.filter((r) => r.fate === 'retrieved_not_used');
  for (const r of rnu) for (const t of r.retrievedBy) byTool.set(t, (byTool.get(t) ?? 0) + 1);
  const topTools = [...byTool].map(([tool, n]) => ({ tool, records: n, share: rnu.length ? n / rnu.length : 0 }))
    .sort((a, b) => b.records - a.records || a.tool.localeCompare(b.tool));
  return { counts, topTools };
}

/**
 * One record per id across several questions AND runs (Codex on #3547, twice). A record is judged against EVERY
 * candidate trace of every question, not only the traces of the question whose reference cites it: a contract AP1's
 * reference cites and AP1's runs missed, but an AP2 run retrieved or used, is retrieved or used, never "never retrieved".
 * Merging per-question results cannot recover that, because each question drops evidence for ids its reference does not
 * cite. Runs are prefixed with the question (`AP1:r1`); references and their evidence are pooled. A record no run
 * shows is unknown only when a run of a question citing it was cut or crashed.
 */
export function acrossQuestions(
  parts: Array<{
    id: string;
    referenceAnswer: string;
    referenceEvidence?: string;
    /** Already-vetted records this question's reference contributes (normalized); default = every id its answer cites. */
    referenceIds?: readonly string[];
    runs: ForensicRun[];
  }>,
): MissForensics {
  const citedBy = (p: { referenceAnswer: string; referenceIds?: readonly string[] }) => p.referenceIds ?? recordIds(p.referenceAnswer);
  const runs = parts.flatMap((p) => p.runs.map((r) => ({ ...r, run: `${p.id}:${r.run}` })));
  const referenceAnswer = parts.map((p) => p.referenceAnswer).join('\n');
  const referenceEvidence = parts.map((p) => p.referenceEvidence ?? '').join('\n');
  const global = missForensics(referenceAnswer, runs, { referenceEvidence, referenceIds: parts.some((p) => p.referenceIds) ? [...new Set(parts.flatMap(citedBy))] : undefined });
  // Used or retrieved: judged against every trace. Not seen anywhere: "unknown" only when a run of a question that
  // cites the record was cut or crashed, as before; one cut excerpt elsewhere must not turn every miss in the
  // benchmark into unknown (break-it pass on #3547).
  // A part judges its records by the vetted `referenceIds` when it has them (its answer text may be empty); only a part
  // with no vetted list falls back to its answer text. Gating on the answer alone dropped `unknown_truncated` to `never_retrieved` (T6).
  const local = parts.filter((p) => p.runs.length && (p.referenceIds ? p.referenceIds.length > 0 : Boolean(p.referenceAnswer.trim())))
    .map((p) => missForensics(p.referenceAnswer, p.runs, { referenceEvidence: p.referenceEvidence, referenceIds: p.referenceIds }));
  const records = global.records.map((r) => {
    if (r.fate === 'used' || r.fate === 'retrieved_not_used') return r;
    // A question with no candidate run at all cannot say its records were missed: unknown (Neon on #3547).
    const unrun = parts.some((p) => !p.runs.length && citedBy(p).includes(r.id));
    const cut = unrun || local.some((f) => f.records.some((x) => x.id === r.id && x.fate === 'unknown_truncated'));
    return { ...r, fate: (cut ? 'unknown_truncated' : 'never_retrieved') as RecordFate };
  });
  return { records, excluded: global.excluded, ...tally(records) };
}

/**
 * The only way to state "the candidate never found <id>". Throws when any run retrieved or cited it, and when a cut
 * result means it cannot be known. A report that writes "never found" without this check is a T9 trap.
 */
export function assertNeverFound(f: MissForensics, id: string): void {
  const key = normId(id);
  const r = f.records.find((x) => x.id === key);
  if (!r) throw new Error(`${id} is not a record the reference cites (excluded or absent): no claim can be made`);
  if (r.fate === 'used') throw new Error(`${id} was used in run(s) ${r.usedIn.join(', ')}: it was found`);
  if (r.fate === 'retrieved_not_used') throw new Error(`${id} was retrieved in run(s) ${r.retrievedIn.join(', ')} by ${r.retrievedBy.join(', ')}: found but not used, not "never found"`);
  if (r.fate === 'unknown_truncated') throw new Error(`${id} is not in the saved evidence, but a result was cut: unknown, not "never found"`);
}
