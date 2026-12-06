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
// An email address token. A placeholder is decided on the WHOLE address: the domain is the reserved `.example` TLD,
// or the local part IS exactly one of the prompt's placeholder mailboxes (so "base-contracting.officer@agency.gov",
// a real mailbox, is kept; Codex on #3067).
const ADDRESS = /[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)*/g;
const PLACEHOLDER_LOCAL = /^(?:contracting\.officer|contract\.specialist)$/i;
const EXAMPLE_DOMAIN = /(?:^|\.)example$/i;

function isPlaceholderAddress(address: string): boolean {
  const at = address.lastIndexOf('@');
  if (at < 1) return false;
  return PLACEHOLDER_LOCAL.test(address.slice(0, at)) || EXAMPLE_DOMAIN.test(address.slice(at + 1));
}

export function isPlaceholderRecipient(value: string): boolean {
  return (value.match(ADDRESS) ?? []).some(isPlaceholderAddress);
}

const CONNECTOR = String.raw`(?:&|,|;|/|\band\b|\bor\b)`;

/**
 * Removes ONLY the placeholder addresses from a string (with an "Email:" label that introduced one), keeping the rest:
 * "Email: contracting.officer@agency.example & PIEE" → "PIEE". Returns null when nothing meaningful is left.
 */
export function stripPlaceholderRecipients(value: string): string | null {
  if (!isPlaceholderRecipient(value)) return value;
  let out = value.replace(new RegExp(String.raw`(?:\be-?mail(?:\s+to)?\s*:?\s*)?(${ADDRESS.source})`, 'gi'),
    (whole: string, address: string) => (isPlaceholderAddress(address) ? ' ' : whole));
  out = out
    .replace(new RegExp(String.raw`\s*${CONNECTOR}(?:\s*${CONNECTOR})+\s*`, 'gi'), (m) => ` ${m.trim().split(/\s+/)[0]} `)
    .replace(new RegExp(String.raw`^\s*(?:${CONNECTOR}\s*)+`, 'i'), '')
    .replace(new RegExp(String.raw`(?:\s*${CONNECTOR})+\s*$`, 'i'), '')
    .replace(/\s{2,}/g, ' ')
    .trim();
  // nothing left but a label / punctuation
  if (!/[A-Za-z0-9]/.test(out.replace(/\b(?:e-?mail|to|submit|send)\b\s*:?/gi, ''))) return null;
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

