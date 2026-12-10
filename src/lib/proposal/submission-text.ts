/**
 * Make proposal text SUBMISSION-READY for an exported file (.docx / .pdf).
 *
 * A customer exported a proposal and found citation markers ([1], ¹, <sup>2</sup>, [^3]) through
 * the body, and had to strip them by hand before submitting to the government. Those markers point
 * at sources the reader of the submitted document can never see, so they are removed on EXPORT only.
 * The in-app editor and chat keep showing whatever they show today; this runs on the way out.
 *
 * Only NUMERIC citation shapes are removed. A bracketed placeholder such as "[Company Name]" or
 * "[Insert CPARS rating]" is an instruction to the user and is left exactly as it is.
 */

// Unicode superscript digits (and the superscript comma/hyphen-ish separators models emit between them).
const SUPERSCRIPT_RUN = /[¹²³⁰⁴-⁹]+(?:[˒⁻,]\s?[¹²³⁰⁴-⁹]+)*/g;

/** Placeholder for a removed marker, so only that spot is tidied afterwards. */
const MARK = '\u0000';

/** Strip citation / superscript markers from one string of exported text. */
export function stripCitationMarkers(text: string): string {
  if (!text) return text;
  let out = text.replace(/\u0000/g, '');
  // Footnote DEFINITION lines ("[^1]: https://…") carry the hidden sources themselves — drop the line.
  out = out.replace(/^[ \t]*\[\^[^\]\s]+\]:.*(?:\r?\n|$)/gm, '');
  // Each marker below is first replaced by a sentinel, so the tidy step only touches the spot
  // where a marker was — never ordinary spacing elsewhere in the document.
  // Literal <sup>…</sup> markup (a model writing HTML into markdown) — tag and content.
  out = out.replace(/<sup\b[^>]*>[\s\S]*?<\/sup>/gi, MARK);
  // Footnote references: [^1], [^note].
  out = out.replace(/\[\^[^\]\s]+\]/g, MARK);
  // Model source-tag shapes: 【1】, 【4†source】.
  out = out.replace(/【[^】]*】/g, MARK);
  // Numeric bracket citations: [1], [1, 2], [1-3], [1–3; 5]. Never "[Company Name]".
  out = out.replace(/\[\d{1,3}(?:\s*[-–,;]\s*\d{1,3})*\]/g, MARK);
  // Caret citations glued to a word or punctuation: "capability^1", "data.^12".
  out = out.replace(/(?<=[^\s^])\^\d{1,3}\b/g, MARK);
  // Unicode superscript digits.
  out = out.replace(SUPERSCRIPT_RUN, MARK);
  // Close the gap a removed marker leaves: "word [1]." → "word.", "word [1] next" → "word next".
  return out.replace(/([ \t]*)\u0000+([ \t]*)(?=([.,;:!?)\]]|$)?)/gm, (_m, before: string, after: string, punct?: string) => {
    if (punct !== undefined) return '';
    return before || after ? ' ' : '';
  });
}
