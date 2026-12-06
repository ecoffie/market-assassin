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
const PRODUCE = /\b(give\s+me|make|create|build|write|rewrite|redo|revise|replace|draft|put\s+together|prepare|generate|produce|send\s+me|turn\s+(?:this|that|it)\s+into|i\s+(?:need|want|'d\s+like))\b/i;
const STRONG_NOUN = /\b(plan|roadmap|road\s*map|report|checklist|one[\s-]?pager|memo|capability\s+statement|playbook)\b/i;
const WEAK_NOUN = /\b(summary|schedule|strategy|brief|timeline|document)\b/i;
// "in a PDF viewer" / "an Excel template link" name a tool or a thing, not the format to deliver in (Codex pre-check).
const NOT_A_FORMAT_USE = '(?!\\s+(?:viewer|reader|editor|app|application|software|tool|program|link|form|attachment|template|plugin|extension)s?\\b)(?!\\s+(?:that\\s+)?(?:i|we|you|they)\\s+(?:uploaded|attached|sent|shared|have|had)\\b)';
const FORMAT_WORD = `(pdf|docx?|word(?:\\s+doc(?:ument)?)?|excel|xlsx|spreadsheet|powerpoint|pptx|slide\\s*deck)${NOT_A_FORMAT_USE}`;
// The OUTPUT format only: "as/in/to/into a PDF". A bare "a PDF" elsewhere is usually a SOURCE ("based on a PDF I
// uploaded"); "a PDF" as the verb's own object is FORMAT_OBJECT below (Codex pre-check on #2114).
const FORMAT = new RegExp(`\\b(?:as|in|to|into)\\s+(?:an?\\s+)?${FORMAT_WORD}\\b`, 'i');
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
// The N-day plan that is the verb's OBJECT is the one wanted. A plan mentioned elsewhere ("compare it with our old
// 90-day plan", "the due date for the agency's 90-day plan") never sets the duration. "Replace X with a 30-day
// plan" names the new one after "with".
const DAY_NOUN = '(\\d{2,3})[\\s-]?day\\s+(?:action\\s+)?(?:plan|road\\s*map|timeline)\\b';
const DAY_OBJECT = new RegExp(`(?:${PRODUCE_SRC}|\\bexport)(?:\\s+(?:me|us))?(?:\\s+(?!(?:for|of|about|on|with|from|in|at|by)\\b)(?!\\d{2,3}[\\s-]?day\\b)[\\w'’-]+){0,3}?\\s+${DAY_NOUN}`, 'i');
// "…with a 30-day one" names the new plan without repeating the noun.
const REPLACE_WITH_DAY = new RegExp(`\\b(?:replace|swap|change)\\b[^.?!]*?\\b(?:with|to|for)\\s+(?:a|an)\\s+(?:${DAY_NOUN}|(\\d{2,3})[\\s-]?day\\s+one\\b)`, 'i');

export type DeliverableRequest = { wantsFile: boolean; format: string | null; dayPlan: number | null };

/** null when the message does not ask Mindy to PRODUCE a deliverable. */
export function detectDeliverableRequest(text: string): DeliverableRequest | null {
  let t = String(text || '');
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
  // Duration: the plan the request makes. When both a "replace X with a N-day plan" clause and a verb-object plan
  // appear, the one that STARTS FIRST is the request ("Write a 30-day plan and tell me whether to replace the old
  // plan with a 90-day plan" is 30); on a tie, "with" names the new plan ("Replace the 90-day plan with a 30-day").
  const replaceM = t.match(REPLACE_WITH_DAY);
  const objectM = t.match(DAY_OBJECT);
  const dayMatch = replaceM && objectM ? ((replaceM.index ?? 0) <= (objectM.index ?? 0) ? replaceM : objectM) : (replaceM ?? objectM);
  const dayCapture = dayMatch ? [...dayMatch].slice(1).reverse().find((g) => g !== undefined && /^\d{2,3}$/.test(g)) : undefined;
  const dayPlan = dayCapture ? Number(dayCapture) : null;
  const fmObj = t.match(FORMAT_OBJECT);
  const fmOut = t.match(FORMAT);
  const fmText = fmOut?.[0] ?? fmObj?.[0] ?? null;
  // "export" is a production verb ONLY with an explicit format ("Export this plan to Word"); bare "export"
  // ("export control", "export-controlled items") never is.
  const exportFile = /\bexport\b/i.test(t) && !!fmOut;
  if (!PRODUCE.test(t) && !exportFile) return null;
  const strong = STRONG_OBJECT.test(t) || (exportFile && EXPORT_OBJECT.test(t) && STRONG_NOUN.test(t)) || !!fmObj;
  const weak = (WEAK_OBJECT.test(t) || (exportFile && EXPORT_OBJECT.test(t) && WEAK_NOUN.test(t))) && (!!fmText || dayPlan !== null);
  if (!strong && !weak) return null;
  const word = fmText ? (fmText.match(FORMAT_WORD_RE)?.[1] ?? '') : '';
  const format = fmText ? (/^word/i.test(word) ? 'WORD' : word.toUpperCase().replace(/\s+/g, ' ')) : null;
  return { wantsFile: !!fmText, format, dayPlan };
}

function addDays(isoDate: string, days: number): string {
  const d = new Date(`${isoDate}T12:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

/** The answer-step instruction for a deliverable request (null when none was asked for). */
export function deliverableNote(text: string, todayIso: string): string | null {
  const req = detectDeliverableRequest(text);
  if (!req) return null;
  const lines: string[] = ['DELIVERABLE REQUESTED — deliver it in THIS answer. Never offer without delivering.'];
  if (req.wantsFile) {
    lines.push(`- The customer asked for a ${req.format ?? 'file'}. This chat cannot create or attach files yet. Say that in ONE short line at the top (e.g. "I can't attach a ${req.format ?? 'file'} here yet, so here is the plan in full — you can copy it."), then write the complete deliverable below it. Do NOT stop after saying you can't, and do NOT ask whether they want it drafted.`);
  } else {
    lines.push('- Write the complete deliverable now. Do NOT describe what you could write or ask whether they want it.');
  }
  lines.push('- Ground it in THIS conversation: name the specific opportunities, agencies, deadlines and contacts already found (by title and solicitation number) instead of generic advice. If nothing has been found yet, run the search first, then build the deliverable on what it returned.');
  if (req.dayPlan) {
    const n = req.dayPlan;
    const marks = n >= 90 ? [30, 60, n] : n >= 60 ? [30, n] : [Math.round(n / 2), n];
    // Day 1 is today; day k is today + (k - 1). Phases are inclusive day ranges.
    const day = (k: number) => addDays(todayIso, k - 1);
    const phases = marks.map((end, i) => { const start = i === 0 ? 1 : marks[i - 1] + 1; return `${day(start)} to ${day(end)} (days ${start}–${end})`; });
    lines.push(`- It is a ${n}-day plan starting ${todayIso}. Use these dated phases: ${phases.join('; ')}. Each phase lists concrete, dated actions; tie each action to a named opportunity or contact from this conversation where one applies, and put any response deadline from those results on its real date.`);
  }
  return lines.join('\n');
}
