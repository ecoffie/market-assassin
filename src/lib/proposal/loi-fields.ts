/**
 * Shared LOI-field types for the Sources Sought / RFI response flow.
 *
 * The whole point (per Eric, 2026-06-03): for Sources Sought you don't need a
 * document upload. The SAM.gov notice TEXT is the input — 90% of SS have no
 * attachments, and when they do it's the same boilerplate instructions. So we
 * extract these structured fields straight from the notice text (which we
 * already cache in sam_opportunities.description, OR the user pastes it) and
 * pre-fill the LOI template instead of exporting blanks.
 */

export interface LoiAgencyAddress {
  street?: string;
  city?: string;
  state?: string;
  zip?: string;
}

export interface LoiFields {
  // Letter header
  solicitationNumber?: string;     // "PANNGB-26-P-0000033323" / "B1502"
  projectTitle?: string;           // "Sources Sought B1502 Renovation"
  agencyName?: string;             // "Department of Defense / Department of the Army"
  agencyAttention?: string;        // contact name to address the letter to
  agencyAddress?: LoiAgencyAddress;

  // Submittal requirements (the part that lives in the notice body)
  submissionDeadline?: string;     // raw as written: "June 5, 2026 2:00 PM CDT"
  submissionMethod?: string;       // "Email: contracting.officer@agency.example & contract.specialist@agency.example"
  pageLimit?: string;              // "5-page limit" / "10 pages"
  requestedContent?: string[];     // bullet list of what to include in the response
  requiredAttachments?: string[];  // ["Capability statement", "References"]
  capabilityStatementRequested?: 'yes' | 'no' | 'not_stated';

  // Contact + classification
  contactName?: string;
  contactEmail?: string;
  contactPhone?: string;
  naicsCode?: string;              // "236220"
  requiredCertifications?: string[]; // set-asides / certs the notice calls out
}

/**
 * The JSON shape we instruct the model to return. Kept identical to LoiFields
 * so the route can validate without remapping.
 */
export const LOI_FIELDS_KEYS: (keyof LoiFields)[] = [
  'solicitationNumber',
  'projectTitle',
  'agencyName',
  'agencyAttention',
  'agencyAddress',
  'submissionDeadline',
  'submissionMethod',
  'pageLimit',
  'requestedContent',
  'requiredAttachments',
  'capabilityStatementRequested',
  'contactName',
  'contactEmail',
  'contactPhone',
  'naicsCode',
  'requiredCertifications',
];

/** True if extraction found anything worth merging into the template. */
export function loiFieldsHaveContent(f: LoiFields | null | undefined): boolean {
  if (!f) return false;
  return LOI_FIELDS_KEYS.some((k) => {
    const v = f[k];
    if (v == null) return false;
    if (Array.isArray(v)) return v.length > 0;
    if (typeof v === 'object') return Object.values(v).some(Boolean);
    return String(v).trim().length > 0;
  });
}

/**
 * The extraction prompt's example recipients use the reserved `.example` TLD. If the model ECHOES them for a notice
 * with no submission instructions, they must never reach the UI or the exported LOI as a real destination
 * (Codex review of #2774). Any field that names a `.example` address — or the prompt's placeholder mailboxes on any
 * domain — is treated as not found.
 */
// An email address token, tokenised on the FULL RFC 5322 local part (atext + dots), so a quote/apostrophe is part of the
// local part ("team'contracting.officer@agency.gov" is one address, never a match after the apostrophe; Codex on #3070).
const ATEXT = "A-Za-z0-9!#$%&'*+/=?^_`{|}~.-";
const ADDRESS_SRC = `(?<![${ATEXT}])[${ATEXT}]+@[A-Za-z0-9-]+(?:\\.[A-Za-z0-9-]+)*`;
const ADDRESS = new RegExp(ADDRESS_SRC, 'g');

// A placeholder is decided by the DOMAIN alone: the reserved `.example` TLD, or example.com / example.net / example.org
// (RFC 2606) and their subdomains. A placeholder-looking mailbox on a real domain ("contracting.officer@navy.mil") is a
// real address and is kept (Reviewer A on #3070).
const RESERVED_DOMAIN = /(?:^|\.)(?:example|example\.com|example\.net|example\.org)$/i;

function isPlaceholderAddress(address: string): boolean {
  const at = address.lastIndexOf('@');
  if (at < 1) return false;
  return RESERVED_DOMAIN.test(address.slice(at + 1));
}

export function isPlaceholderRecipient(value: string): boolean {
  return (value.match(ADDRESS) ?? []).some(isPlaceholderAddress);
}

// Glue that belongs to ONE address: its own label/scheme before it, and one connector next to it.
const LABEL = String.raw`(?:\be-?mail(?:\s+to)?\s*:\s*)?(?:mailto:)?`;
const CONNECTOR = String.raw`\s*(?:&|,|;|\band\b|\bor\b)\s*`;

/**
 * Removes ONLY each placeholder address token (with its own "Email:"/"mailto:" prefix and one adjacent connector).
 * Everything else stays byte-identical, so a portal URL in the same field survives untouched:
 * "Email: contracting.officer@agency.example & https://piee.eb.mil/" → "https://piee.eb.mil/" (Codex on #3070).
 * Returns null when nothing meaningful is left (a bare "mailto:" or "Email:" is blanked, never printed as the method).
 */
// A URL span: text inside it is never touched, even an address in its query string (Codex on #3070).
const URL_SPAN = /\b[a-z][a-z0-9+.-]*:\/\/[^\s<>"']+/gi;
function urlSpans(s: string): Array<[number, number]> {
  return [...s.matchAll(URL_SPAN)].map((m) => [m.index!, m.index! + m[0].length]);
}

export function stripPlaceholderRecipients(value: string): string | null {
  if (!isPlaceholderRecipient(value)) return value;
  let out = value;
  for (;;) {
    const re = new RegExp(`${LABEL}(${ADDRESS_SRC})`, 'gi');
    const spans = urlSpans(out);
    let m: RegExpExecArray | null; let hit: RegExpExecArray | null = null;
    while ((m = re.exec(out))) {
      const at = m.index + m[0].length - m[1]!.length;
      if (spans.some(([a, b]) => at >= a && at < b)) continue; // inside a URL: leave it
      if (isPlaceholderAddress(m[1]!)) { hit = m; break; }
    }
    if (!hit) break;
    let start = hit.index; let end = hit.index + hit[0].length;
    const after = new RegExp(`^${CONNECTOR}`, 'i').exec(out.slice(end));
    if (after) end += after[0].length;
    else { const before = new RegExp(`${CONNECTOR}$`, 'i').exec(out.slice(0, start)); if (before) start -= before[0].length; }
    out = out.slice(0, start) + out.slice(end);
  }
  out = out.trim();
  if (!/[A-Za-z0-9]/.test(out.replace(/\b(?:e-?mail|mailto|to|submit|send)\b\s*:?/gi, ''))) return null;
  return out;
}

/**
 * Strips placeholder recipients from EVERY string in the fields — top level, nested objects (agencyAddress) and arrays —
 * keeping the rest of each value; a value left empty reads as "not stated", never a fake address.
 */
export function dropPlaceholderRecipients<T extends Record<string, unknown>>(fields: T): T {
  const clean = (v: unknown): unknown => {
    if (typeof v === 'string') return stripPlaceholderRecipients(v) ?? undefined;
    if (Array.isArray(v)) {
      const arr = v.map(clean).filter((x) => x !== undefined && x !== '');
      return arr.length ? arr : undefined;
    }
    if (v && typeof v === 'object') {
      const o: Record<string, unknown> = {};
      for (const [k, x] of Object.entries(v)) { const c = clean(x); if (c !== undefined) o[k] = c; }
      return Object.keys(o).length ? o : undefined;
    }
    return v;
  };
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(fields)) { const c = clean(v); if (c !== undefined) out[k] = c; }
  return out as T;
}

