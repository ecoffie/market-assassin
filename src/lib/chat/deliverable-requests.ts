/**
 * Offer-then-nothing (Agent 4 live S3, 2026-11-17): "Give me a 90-day plan as a PDF" was answered "I can draft a
 * 90-day federal contracting plan, but I can't create or attach a PDF in this chat." and then NOTHING was drafted.
 *
 * Rule: Ask Mindy never offers without delivering. When the customer asks for a deliverable (a plan, a report,
 * a checklist, a document, a file), a format the chat cannot produce (PDF, Word, a download) gets ONE line saying
 * so, and the deliverable itself is written in the chat in the same answer, grounded in this conversation's
 * results. Real files come later through the document engine (Agent 3, #2107); this does not build them.
 * Pure: detection + the instruction text. Dates are computed here (from the federal "today") so a dated plan
 * uses real calendar dates rather than ones the model guesses.
 */

/**
 * Detection is deliberately STRICT (Agent 4 review, 2026-11-17). False triggers it must never fire on:
 * "summarize the attachment I uploaded" (uploads, #2112), "export control compliance", "export-controlled items",
 * "download the solicitation documents" (Mindy returns SAM links), "check the schedule for…",
 * "give me a summary of…", "help with my strategy for DLA".
 *
 *   deliverable = a PRODUCTION verb AND a deliverable noun, where a WEAK noun (summary, schedule, strategy,
 *                 brief, timeline) also needs a file format or an N-day plan;
 *   file        = deliverable AND an explicit format ("as/in/to/into a PDF|Word|DOCX|Excel|…", or "a PDF").
 * "attach(ment)", bare "export" and bare "download" are never triggers.
 */
import { isMarketResearchRequest } from './tool-selection';

const PRODUCE = /\b(give\s+me|make|create|build|write|rewrite|redo|revise|replace|draft|put\s+together|prepare|generate|produce|send\s+me|turn\s+(?:this|that|it)\s+into|i\s+(?:need|want|'d\s+like))\b/i;
const STRONG_NOUN = /\b(plan|roadmap|road\s*map|report|checklist|one[\s-]?pager|memo|capability\s+statement|playbook)\b/i;
const WEAK_NOUN = /\b(summary|schedule|strategy|brief|timeline|document)\b/i;
// "in a PDF viewer" / "an Excel template link" name a tool or a thing, not the format to deliver in (Codex pre-check).
const NOT_A_FORMAT_USE = '(?!\\s+(?:viewer|reader|editor|app|application|software|tool|program|link|form|attachment|template|plugin|extension)s?\\b)(?!\\s+(?:that\\s+)?(?:i|we|you|they)\\s+(?:uploaded|attached|sent|shared|have|had)\\b)';
const FORMAT_WORD = `(pdf|docx?|word(?:\\s+doc(?:ument)?)?|excel|xlsx|spreadsheet|powerpoint|pptx|slide\\s*deck)${NOT_A_FORMAT_USE}`;
// The OUTPUT format only: "as/in/to/into a PDF". A bare "a PDF" elsewhere is usually a SOURCE ("based on a PDF I
// uploaded"); "a PDF" as the verb's own object is FORMAT_OBJECT below (Codex pre-check on #2114).
// "in a PDF from SAM" names where something came from, so "in … from" is a SOURCE; "as a PDF from the notes" and
// "Create a PDF from the checklist" stay output requests (Codex pre-check, 2026-12-06).
const FORMAT = new RegExp(`\\b(?:(?:as|to|into)\\s+(?:an?\\s+)?${FORMAT_WORD}|in\\s+(?:an?\\s+)?${FORMAT_WORD}(?!\\s+from\\b))\\b`, 'i');
const FORMAT_WORD_RE = new RegExp(`\\b${FORMAT_WORD}\\b`, 'i');
const CONCEPT_QUESTION = /^\s*(?:what|why|how)\s+(?:is|are|does|do|should)\s+(?:a|an|the)?\s*(?:\d{2,3}[\s-]?day\s+)?(?:plan|roadmap|report|checklist|capability\s+statement|strategy)\b/i;
// The noun must be the verb's OBJECT: at most 4 words after the verb (plus an optional me/us), none of them a
// preposition that hangs the noun off something else. "Give me the due date for the agency's acquisition plan"
// asks for a date, not a plan (Codex pre-check on #2114).
const OBJECT_GAP = "(?:\\s+(?:me|us))?(?:\\s+(?!(?:for|of|about|on|with|from|in|at|by)\\b)[\\w'’-]+){0,4}?\\s+";
const PRODUCE_SRC = PRODUCE.source;
const STRONG_SRC = '(?:plan|roadmap|road\\s*map|report|checklist|one[\\s-]?pager|memo|capability\\s+statement|playbook)';
// "document" is WEAK (needs a format or a duration): "send me the document for W912PL" asks for a SAM file.
const WEAK_SRC = '(?:summary|schedule|strategy|brief|timeline|document)';
const STRONG_OBJECT = new RegExp(`${PRODUCE_SRC}${OBJECT_GAP}${STRONG_SRC}\\b`, 'i');
const WEAK_OBJECT = new RegExp(`${PRODUCE_SRC}${OBJECT_GAP}${WEAK_SRC}\\b`, 'i');
const EXPORT_OBJECT = new RegExp(`\\bexport${OBJECT_GAP}(?:${STRONG_SRC}|${WEAK_SRC})\\b`, 'i');
// The format itself as the object: "Make me a PDF of the answer above" asks for content as a file.
const FORMAT_OBJECT = new RegExp(`${PRODUCE_SRC}(?:\\s+(?:me|us))?\\s+(?:a|an)\\s+${FORMAT_WORD}\\b`, 'i');
// Every N-day duration in the message (1–3 digits; "a 30-day one" counts). See the single-duration rule below.
const ANY_DURATION = /\b(\d{1,3})[\s-]?day\s+(?:action\s+)?(?:plan|road\s*map|timeline|one)\b/gi;
// …and the N-day plan must be what the verb PRODUCES: "Draft a checklist for reviewing our 90-day plan" makes a
// checklist, not a 90-day plan, so it gets no dates (Codex pre-check on #2114).
const DAY_OBJECT = new RegExp(`(?:${PRODUCE_SRC}|\\bexport)(?:\\s+(?:me|us))?(?:\\s+(?!(?:for|of|about|on|with|from|in|at|by|and)\\b)(?!\\d{1,3}[\\s-]?day\\b)[\\w'’-]+){0,3}?\\s+\\d{1,3}[\\s-]?day\\s+(?:action\\s+)?(?:plan|road\\s*map|timeline)\\b`, 'i');

// Any plan with a duration, spelled out or not ("thirty-day plan", "90 day roadmap", "a two-week plan").
const DATED_PLAN_SRC = '(?:\\d{1,3}|[a-z]+(?:-[a-z]+)?)[\\s-]?(?:day|week|month)s?\\s+(?:action\\s+)?(?:plan|road\\s*map|timeline)\\b';
// …and only when that dated plan is what the verb PRODUCES ("a checklist for reviewing our 90-day plan" is not).
const DATED_OBJECT = new RegExp(`${PRODUCE_SRC}(?:\\s+(?:me|us))?(?:\\s+(?!(?:for|of|about|on|with|from|in|at|by|and)\\b)[\\w'’-]+){0,3}?\\s+${DATED_PLAN_SRC}`, 'i');
// A negated request ("Do not write a 90-day plan. Just explain what it is.") produces nothing: drop the clause.
// The negation ends at a comma, semicolon, colon or "but": "Don't write a report, but make me a checklist" keeps the checklist.
const NEGATED_CLAUSE = /\b(?:do\s+not|don['’]?t|never|no\s+need\s+to)\b(?:(?!\bbut\b)[^.?!,;:])*/gi;

// Owned elsewhere, so never a deliverable here (Reviewer B on #2114): a market research / market report request is the
// packaged generate_market_report flow (call it ONCE, summarize, link the hosted report; never hand-assembled), and
// "the report for W912PL" asks Mindy to RETRIEVE an existing record, not to write one.
// Only when the market research / report is what is PRODUCED (the verb's object), so a checklist or plan ABOUT
// market research ("Make me a checklist for conducting market research") still gets the note (#3030 item 1).
const MARKET_REPORT_OBJECT = new RegExp(`${PRODUCE.source}(?:\\s+(?:me|us))?(?:\\s+(?!(?:for|of|about|on|with|from|in|at|by)\\b)[\\w'’-]+){0,3}?\\s+market\\s+(?:research\\b|(?:report|analysis|study)\\b)`, 'i');
const RETRIEVED_REPORT = /\bthe\s+(?:\w+\s+)?report\s+(?:for|on|from|of)\s+(?:solicitation\s+|notice\s+|contract\s+)?[A-Z0-9][A-Z0-9-]*\d[A-Z0-9-]*\b/i;

// "a 90-day plan I can download" asks for a file without naming a format (Codex pre-check, 2026-12-06). Bare
// "download the solicitation documents" stays a non-trigger: the wish must be the customer's own ("I can / to").
// The wish must END the clause ("…I can download", "…so we can print it"): "a checklist for how to download the
// solicitation documents" downloads something else, so it is not a file request (Codex pre-check, 2026-12-06).
const DOWNLOAD_WISH = /\b(?:i|we)\s+can\s+(?:download|print|save)(?:\s+(?:it|this|that|them))?\s*(?:$|[.?!,;])|\bas\s+a\s+download\b|\bdownloadable\b/i;

/** Output formats create_document can produce (src/lib/documents DocFormat: pdf, docx, xlsx, csv). */
const CREATE_DOCUMENT_FORMATS = new Set(['PDF', 'DOC', 'DOCX', 'WORD', 'EXCEL', 'XLSX', 'SPREADSHEET', 'CSV']);

/** True when the request names a format create_document cannot produce (e.g. PowerPoint). */
export function isUnsupportedDocumentFormat(req: DeliverableRequest | null): boolean {
  return !!req && req.wantsFile && !!req.format && !CREATE_DOCUMENT_FORMATS.has(req.format);
}

export type DeliverableRequest = { wantsFile: boolean; format: string | null; dayPlan: number | null };

/** null when the message does not ask Mindy to PRODUCE a deliverable. */
export function detectDeliverableRequest(text: string): DeliverableRequest | null {
  if (isMarketResearchRequest(String(text || '')) || MARKET_REPORT_OBJECT.test(String(text || '')) || RETRIEVED_REPORT.test(String(text || ''))) return null;
  let t = String(text || '').replace(NEGATED_CLAUSE, ' ');
  // A question ABOUT a deliverable ("What is a 90-day plan?") is answered, not produced. Only that SENTENCE is
  // dropped: "What is a capability statement? Draft one for me as a PDF" still asks for one, and "one"/"it" in
  // the rest stands for the noun the question named (Codex pre-check on #2114).
  const concept = t.match(CONCEPT_QUESTION);
  if (concept) {
    const end = t.slice(concept.index ?? 0).search(/[.?!]/);
    const rest = end < 0 ? '' : t.slice((concept.index ?? 0) + end + 1).trim();
    if (!rest) return null;
    const noun = concept[0].match(/(\d{2,3}[\s-]?day\s+)?(plan|roadmap|report|checklist|capability\s+statement|strategy)\s*$/i)?.[0]?.trim();
    t = noun ? rest.replace(/\b(one|it)\b/i, `a ${noun}`) : rest;
  }
  // Duration: dated phases are computed ONLY when the message names exactly ONE duration. With several ("Do not
  // write a 90-day plan. Write a 30-day plan instead", "replace the 90-day plan with a 7-day one") no dates are
  // prescribed and the model writes the plan from the customer's own words. Picking one by position or grammar was
  // wrong in a new phrasing every review round (Codex pre-checks on #2114); no dates is never a wrong number.
  // ANY "N-day" mention counts toward "several" ("…with a 30-day version" / "…a 14-day turnaround"), not only
  // ones followed by a plan noun, so a second duration in any wording disables the dates.
  const durations = new Set([...t.matchAll(ANY_DURATION)].map((m) => Number(m[1])));
  for (const m of t.matchAll(/\b(\d{1,3})[\s-]?days?\b/gi)) durations.add(Number(m[1]));
  const dayPlan = durations.size === 1 && DAY_OBJECT.test(t) ? [...durations][0] : null;
  const fmObj = t.match(FORMAT_OBJECT);
  // The LAST output phrase is the output: "…instructions in a PDF from SAM and save it as Word" wants Word.
  const fmOutAll = [...t.matchAll(new RegExp(FORMAT.source, 'gi'))];
  const fmOut = fmOutAll.length ? fmOutAll[fmOutAll.length - 1] : null;
  const fmText = fmOut?.[0] ?? fmObj?.[0] ?? null;
  // "export" is a production verb ONLY with an explicit format ("Export this plan to Word"); bare "export"
  // ("export control", "export-controlled items") never is.
  const exportFile = /\bexport\b/i.test(t) && !!fmOut;
  if (!PRODUCE.test(t) && !exportFile) return null;
  const strong = STRONG_OBJECT.test(t) || (exportFile && EXPORT_OBJECT.test(t) && STRONG_NOUN.test(t)) || !!fmObj;
  const download = DOWNLOAD_WISH.test(t);
  const weak = (WEAK_OBJECT.test(t) || (exportFile && EXPORT_OBJECT.test(t) && WEAK_NOUN.test(t))) && (!!fmText || download || dayPlan !== null);
  if (!strong && !weak) return null;
  const word = fmText ? (fmText.match(FORMAT_WORD_RE)?.[1] ?? '') : '';
  const format = fmText ? (/^word/i.test(word) ? 'WORD' : word.toUpperCase().replace(/\s+/g, ' ')) : null;
  return { wantsFile: !!fmText || download, format, dayPlan };
}

/**
 * The answer-step instruction for a deliverable request (null when none was asked for).
 * `fileCapable`: the caller can create files (create_document is offered). A FILE request then belongs to the
 * document flow (null here); an in-chat deliverable still gets the deliver-now rule, never a "cannot attach" line
 * (#3030 item 2: a file-capable Research Mode caller used to get no note at all).
 */
export function deliverableNote(text: string, todayIso: string, opts: { fileCapable?: boolean } = {}): string | null {
  const req = detectDeliverableRequest(text);
  if (!req) return null;
  if (opts.fileCapable && req.wantsFile) return null;
  const lines: string[] = ['DELIVERABLE REQUESTED — deliver it in THIS answer. Never offer without delivering.'];
  if (req.wantsFile) {
    lines.push(`- The customer asked for a ${req.format ?? 'file'}. This chat cannot create or attach files yet. Say that in ONE short line at the top (e.g. "I can't attach a ${req.format ?? 'file'} here yet, so here is the plan in full — you can copy it."), then write the complete deliverable below it. Do NOT stop after saying you can't, and do NOT ask whether they want it drafted.`);
  } else {
    lines.push('- Write the complete deliverable now. Do NOT describe what you could write or ask whether they want it.');
  }
  lines.push('- Ground it in THIS conversation: name the specific opportunities, agencies, deadlines and contacts already found (by title and solicitation number) instead of generic advice. If nothing has been found yet, run the search first, then build the deliverable on what it returned.');
  if (req.dayPlan || DATED_OBJECT.test(String(text || '').replace(NEGATED_CLAUSE, ' '))) {
    // No precomputed phase dates: guessing the duration and start from free text was wrong in a new phrasing every
    // review round (spelled-out numbers, "starting January 1", a second duration). The model gets today's date and
    // the customer's own words, and puts every phase on real calendar dates (Codex pre-checks on #2114).
    lines.push(`- It is a dated plan. Start on the start date the customer gave; if they gave none, start today (${todayIso}). Use the duration they asked for. Put every phase and action on real calendar dates, and put any response deadline from this conversation's results on its real date.`);
  }
  return lines.join('\n');
}
