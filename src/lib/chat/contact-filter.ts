/**
 * Standard-path answers stream to the customer as they are written, so a made-up phone number or email cannot be
 * removed after the fact (A1 hand check 2026-12-12, bench:B3: an Army small business office phone that was in no tool
 * result). This streaming filter checks every phone number and email address against THIS turn's evidence (tool
 * results and the customer's own messages) before it is shown, and replaces one that is not there with a marker.
 *
 * Text passes through with the shortest hold that keeps a contact detail whole: the last unfinished word is held (an
 * email has no spaces, so it is never split), and so is a tail that could still grow into a phone number ("(703) 55").
 * A release never cuts inside a complete phone or email.
 */
import { ungroundedContactsInText, redactContacts } from '@/lib/ask-mindy/figure-grounding';

/** A tail that a phone number could still be completing: optional +1, area code, exchange, line, any part partial. */
const PHONE_PREFIX_RE = /^(?:\+1?[\s.-]?|1[\s.-])?\(?\d{0,3}\)?[\s.-]?\d{0,3}[\s.-]?\d{0,4}$/;
const CONTACT_SPAN_RE = /(?:\+?1[\s.-]?)?\(?\b\d{3}\)?[\s.-]?\d{3}[\s.-]\d{4}\b|\b[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)*\.[A-Za-z]{2,}\b/g;

export interface ContactFilter {
  push(t: string): string;
  end(): string;
  /** Every contact detail replaced so far, as written by the model. */
  redacted(): string[];
}

export function createContactFilter(evidence: string): ContactFilter {
  let held = '';
  const redactedAll: string[] = [];
  const clean = (text: string): string => {
    const bad = ungroundedContactsInText(text, evidence);
    if (!bad.length) return text;
    redactedAll.push(...bad);
    return redactContacts(text, bad);
  };
  const release = (): string => {
    let cut = Math.max(held.lastIndexOf(' '), held.lastIndexOf('\n'), held.lastIndexOf('\t')) + 1;
    // Hold back a tail that could still become a phone number (it may span spaces: "(703) 555-0100").
    for (let p = Math.max(0, held.length - 20); p < cut; p++) {
      if (/[\d(+]/.test(held[p]) && (p === 0 || !/[\w]/.test(held[p - 1])) && PHONE_PREFIX_RE.test(held.slice(p))) { cut = p; break; }
    }
    // Never cut inside a complete phone or email.
    for (const m of held.matchAll(CONTACT_SPAN_RE)) {
      const a = m.index ?? 0;
      if (cut > a && cut < a + m[0].length) cut = a;
    }
    if (cut <= 0) return '';
    const out = held.slice(0, cut);
    held = held.slice(cut);
    return clean(out);
  };
  return {
    push: (t: string) => { held += t; return release(); },
    end: () => { const out = clean(held); held = ''; return out; },
    redacted: () => [...redactedAll],
  };
}
