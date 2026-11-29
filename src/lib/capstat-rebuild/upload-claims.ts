/**
 * The customer's CURRENT capability statement (a Vault upload) as claims, deterministically: no LLM, nothing added.
 * Each non-trivial line of the stored extracted text is one claim the rebuilt statement may repeat (cited as the
 * upload) and the "before" side of the Rebuild notes. The point of contact is read only from what the text states.
 */
import type { UploadedStatement } from './run';

export const MAX_CLAIMS = 40;
const EMAIL = /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/;
const PHONE = /(?:\+?1[\s.-]?)?\(?\d{3}\)?[\s.-]?\d{3}[\s.-]?\d{4}/;
const URL = /\b(?:https?:\/\/)?(?:www\.)?[a-z0-9-]+(?:\.[a-z0-9-]+)*\.(?:com|net|org|us|io|co|gov|biz)\b[^\s,;]*/i;

export function claimsFromText(text: string): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  for (const raw of String(text || '').split(/\r?\n|(?<=[.;])\s+(?=[A-Z])|\s*[•▪●◦]\s*/)) {
    const line = raw.replace(/\s+/g, ' ').replace(/^[-*\d.)\s]+(?=[A-Za-z$])/, '').trim();
    if (line.length < 12 || line.length > 220) continue; // headings and table debris; over-long blobs
    if (!/[a-z]/.test(line)) continue; // ALL-CAPS headings
    const key = line.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(line);
    if (out.length >= MAX_CLAIMS) break;
  }
  return out;
}

export function pocFromText(text: string): UploadedStatement['poc'] {
  const t = String(text || '');
  const email = t.match(EMAIL)?.[0];
  const phone = t.match(PHONE)?.[0];
  const website = t.replace(EMAIL, ' ').match(URL)?.[0];
  if (!email && !phone) return null;
  return { ...(email ? { email } : {}), ...(phone ? { phone } : {}), ...(website ? { website } : {}) };
}

export function uploadedStatementFrom(row: { id: string; original_filename: string | null; extracted_text: string | null }): UploadedStatement | null {
  const text = String(row.extracted_text || '');
  const claims = claimsFromText(text);
  if (!claims.length) return null;
  return { documentId: row.id, fileName: row.original_filename || 'Uploaded statement', claims, poc: pocFromText(text) };
}
