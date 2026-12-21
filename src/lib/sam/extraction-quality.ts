/**
 * Detect extractions that SUCCEEDED mechanically but produced unusable text.
 *
 * Both cases below return a non-empty string and throw nothing, so every caller
 * reported them as a clean, COMPLETE read. That is the dangerous shape: a
 * downstream extractor handed 128 chars of boilerplate (or 3,884 chars of
 * mojibake) has no signal that the real content is missing, and an LLM asked to
 * find requirements in it will supply plausible federal boilerplate instead.
 *
 * Measured 2026-09-22 on DLA SPE60525R0222 (notice d441cf3c3ee048548057c9fd52499db9):
 *   Attachment C - DLA Energy CQAP.pdf → 1,796,570 bytes on disk, 1 page, 128 chars
 *     extracted: "For the best experience, open this PDF portfolio in Acrobat…".
 *     It is a PDF Portfolio; the real QAP files are nested inside the container.
 *   Updated Amendment 0003.pdf → 118,488 bytes, 2 pages, 3,884 chars extracted,
 *     only 26% of characters in the plain ASCII range — a font-subset encoding
 *     failure. This is the package's MOST RECENT amendment.
 */

/** A PDF Portfolio/Package cover sheet — the payload is nested, not extracted. */
export function isPdfPortfolioStub(text: string): boolean {
  if (text.length > 400) return false;
  return /pdf\s*(portfolio|package)/i.test(text) && /acrobat|adobe reader/i.test(text);
}

/**
 * Share of characters that are ordinary readable text.
 *
 * Measured by what is UNREADABLE rather than by an allow-list of "normal"
 * characters. An allow-list is the wrong shape here: a legitimate extracted
 * CLIN table drawn with box characters (│ ├ ─ ┼) scored 0.583 against one and
 * would have been suppressed as mojibake — reporting a real priced schedule as
 * "no usable text" and permanently blocking coverage.complete.
 *
 * What actually signals a font-subset failure is the presence of C0 control
 * codes, private-use-area codepoints and U+FFFD — characters that do not occur
 * in correctly extracted text at any meaningful rate. Everything else (accents,
 * CJK, box drawing, typographic punctuation, currency) counts as readable.
 */
export function readableRatio(text: string): number {
  if (!text) return 0;
  // C0 controls except tab/newline/CR, DEL, private-use area, replacement char.
  //
  // U+F020–U+F0FF is deliberately EXCLUDED from "unreadable": Word maps Symbol
  // and Wingdings glyphs there, so a Section K reps-and-certs / SF1449 checkbox
  // page ("☐ Yes ☐ No ☐ N/A") is mostly those codepoints. Counting them scored
  // such a page 0.82 and would have suppressed a real certifications page as
  // unusable — the same false-suppression this metric was rewritten to stop.
  // TRADE-OFF, stated plainly: excluding this range creates a blind spot. A PDF
  // whose BODY font is symbol-encoded (0xF000 + ascii — the same mechanism that
  // produces the checkbox glyphs) lands entirely in F020–F0FF and scores 1.00
  // here. `hasSymbolEncodedBody` below catches that case; the ratio alone does
  // not. Failures outside this range are unaffected and still measure 0.00–0.09.
  const unreadable = text.match(
    /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F\uE000-\uF01F\uF100-\uF8FF\uFFFD]/g,
  );
  return 1 - (unreadable ? unreadable.length : 0) / text.length;
}

/**
 * Below this, the text is not usable prose. Correctly extracted documents have
 * essentially NO control/private-use characters, so they measure ~1.00; the DLA
 * font-subset amendments measured 0.35–0.37 on the old metric and score far
 * below this on the new one. 0.9 keeps a wide margin from real text while still
 * catching a document that is mostly unmapped glyphs.
 */
export const MIN_READABLE_RATIO = 0.9;

export function isMojibake(text: string): boolean {
  // Needs enough characters to judge; a 20-char label proves nothing.
  if (text.length < 200) return false;
  return readableRatio(text) < MIN_READABLE_RATIO;
}

/**
 * A document whose text is OVERWHELMINGLY symbol-encoded PUA (0xF000+ascii) with
 * essentially no plain ASCII letters is a symbol-encoded BODY font, not a page
 * with checkbox glyphs on it. Checked separately because `readableRatio`
 * deliberately treats that range as readable (see the note above), so the ratio
 * cannot see this class at all.
 */
/**
 * ⚠️ KNOWN, MEASURED BLIND SPOT (accepted 2026-09-22, not a bug to "fix" blindly).
 * A document between these thresholds is NOT flagged by either gate:
 *
 *   symbol density   ASCII letters   readableRatio   hasSymbolEncodedBody
 *   50%              10%             1.000           false   → not flagged
 *   55%               8%             1.000           false   → not flagged
 *   60%               5%             1.000           false   → not flagged
 *   70%               4%             1.000           true    → FLAGGED
 *
 * Tightening the thresholds to close this re-opens the false POSITIVE the
 * exclusion exists to prevent: a dense Section K checkbox page also has high
 * symbol density, and suppressing a real certifications page as "no usable
 * text" is the more expensive error (it blocks coverage.complete and reports a
 * document we hold as unavailable). So this trade is deliberate: prefer a
 * missed detection on a rare half-symbol document over falsely destroying a
 * readable one. Change these numbers only with a measurement showing BOTH
 * directions still hold — `extraction-quality.unit.test.ts` asserts them.
 */
export function hasSymbolEncodedBody(text: string): boolean {
  if (text.length < 200) return false;
  const symbol = (text.match(/[\uF020-\uF0FF]/g) || []).length;
  const letters = (text.match(/[A-Za-z]/g) || []).length;
  // Dominated by symbol codepoints AND almost no real letters to read.
  return symbol / text.length > 0.6 && letters / text.length < 0.05;
}

/**
 * A PDF with (almost) no text layer: a scanned or image-only file. pdf-parse returns '' or a stray header
 * and throws nothing, so before this check a 0-char scan read as `file_unavailable` (we hold the file) and a
 * scan with a printed header line read as `complete`.
 *
 * Measured 2026-12-15 (HF study P5b, 20 public SAM PDFs pdf-parse could not read): 16 of 20 were scans at
 * 0 characters per page and none was flagged; the 4 garbled-font files were already `unreadable_encoding`.
 * Counted on NON-WHITESPACE characters per page, so blank lines and form feeds never make a scan look full.
 * 50 is deliberately low: one line of real prose is ~60-80 visible characters, so a text PDF averages far
 * above it, while a page that holds only a header or a date stamp stays below.
 */
export const MIN_TEXT_CHARS_PER_PAGE = 50;

export function hasNoTextLayer(text: string, pageCount: number | null | undefined): boolean {
  if (!pageCount || pageCount <= 0) return false;
  const visible = text.replace(/\s+/g, '').length;
  return visible / pageCount < MIN_TEXT_CHARS_PER_PAGE;
}

export type ExtractionQuality = 'ok' | 'container_stub' | 'unreadable_encoding' | 'no_text_layer';

/**
 * `pageCount` is passed for PDFs only: it is what tells a scan (pages, no text) from a short text file.
 * Without it the low-text check never fires, so DOCX/XLSX and unknown page counts behave as before.
 */
export function classifyExtraction(text: string, pageCount?: number | null): ExtractionQuality {
  if (isPdfPortfolioStub(text)) return 'container_stub';
  if (hasNoTextLayer(text, pageCount)) return 'no_text_layer';
  if (isMojibake(text)) return 'unreadable_encoding';
  // The ratio is blind to a symbol-encoded body font by construction.
  if (hasSymbolEncodedBody(text)) return 'unreadable_encoding';
  return 'ok';
}
