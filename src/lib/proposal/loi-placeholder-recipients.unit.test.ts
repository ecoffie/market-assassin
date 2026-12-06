/**
 * Codex review of #2774: the extraction prompt's example recipients are `.example` addresses. If the model echoes them
 * for a notice without submission instructions, they must never be accepted, shown or exported as the destination.
 */
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'fs';
import { join } from 'path';
import { dropPlaceholderRecipients, isPlaceholderRecipient } from './loi-fields';

describe('placeholder recipients are never a submission destination', () => {
  it('the prompt’s own example (echoed verbatim) is rejected', () => {
    const src = readFileSync(join(process.cwd(), 'src/app/api/app/proposal/extract-loi-fields/route.ts'), 'utf8');
    const example = src.match(/e\.g\. '(Email: [^']+)'/)?.[1];
    expect(example).toBeTruthy();
    expect(isPlaceholderRecipient(example!)).toBe(true);
  });
  it('any .example address, and the placeholder mailboxes on any domain, are rejected; real addresses pass', () => {
    expect(isPlaceholderRecipient('Email: someone@agency.example')).toBe(true);
    expect(isPlaceholderRecipient('send to x@sub.agency.example by noon')).toBe(true);
    expect(isPlaceholderRecipient('contracting.officer@us.af.mil')).toBe(true);
    expect(isPlaceholderRecipient('Email: kris.lee@us.af.mil & SAM.gov')).toBe(false);
    expect(isPlaceholderRecipient('Submit via PIEE')).toBe(false);
  });
  it('dropPlaceholderRecipients removes only the offending fields (they read as not stated)', () => {
    const out = dropPlaceholderRecipients({ submissionMethod: "Email: contracting.officer@agency.example & contract.specialist@agency.example", contactEmail: 'kris.lee@us.af.mil', projectTitle: 'Roof repair' });
    expect(out).toEqual({ contactEmail: 'kris.lee@us.af.mil', projectTitle: 'Roof repair' });
  });
  it('both the extract route and the export route apply the guard', () => {
    for (const rel of ['src/app/api/app/proposal/extract-loi-fields/route.ts', 'src/app/api/app/proposal/export/route.ts']) {
      expect(readFileSync(join(process.cwd(), rel), 'utf8'), rel).toMatch(/dropPlaceholderRecipients\(/);
    }
  });

  // Codex on #3067 follow-up: precise, partial, and deep.
  it('a real mailbox that merely ENDS in a placeholder name is kept (whole local part)', () => {
    expect(isPlaceholderRecipient('base-contracting.officer@agency.gov')).toBe(false);
    expect(dropPlaceholderRecipients({ submissionMethod: 'Email: base-contracting.officer@agency.gov' })).toEqual({ submissionMethod: 'Email: base-contracting.officer@agency.gov' });
    expect(isPlaceholderRecipient('x@agency.example.com')).toBe(false); // .example must be the TLD
  });
  it('a field mixing an echoed placeholder with a real portal keeps the portal (strip only the placeholder)', () => {
    const out = dropPlaceholderRecipients({ submissionMethod: 'Email: contracting.officer@agency.example & PIEE Solicitation Module' });
    expect(out.submissionMethod).toBe('PIEE Solicitation Module');
    const mixed = dropPlaceholderRecipients({ submissionMethod: 'Email: kris.lee@us.af.mil, contract.specialist@agency.example' });
    expect(mixed.submissionMethod).toBe('Email: kris.lee@us.af.mil');
  });
  it('placeholders in nested address fields and arrays are guarded too', () => {
    const out = dropPlaceholderRecipients({
      agencyAddress: { street: 'contracting.officer@agency.example', city: 'Dayton', state: 'OH' },
      requiredAttachments: ['Send to contract.specialist@agency.example', 'Capability statement'],
    } as Record<string, unknown>);
    expect(out).toEqual({ agencyAddress: { city: 'Dayton', state: 'OH' }, requiredAttachments: ['Capability statement'] });
  });
});

