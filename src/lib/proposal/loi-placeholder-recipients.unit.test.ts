/**
 * Codex review of #2774: the extraction prompt's example recipients are `.example` addresses. If the model echoes them
 * for a notice without submission instructions, they must never be accepted, shown or exported as the destination.
 */
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'fs';
import { join } from 'path';
import { dropPlaceholderRecipients, isPlaceholderRecipient, stripPlaceholderRecipients } from './loi-fields';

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
    expect(isPlaceholderRecipient('contracting.officer@us.af.mil')).toBe(false); // a real domain: a real mailbox (Reviewer A on #3070)
    expect(isPlaceholderRecipient('Email: jane.doe@agency.gov & SAM.gov')).toBe(false);
    expect(isPlaceholderRecipient('Submit via PIEE')).toBe(false);
  });
  it('dropPlaceholderRecipients removes only the offending fields (they read as not stated)', () => {
    const out = dropPlaceholderRecipients({ submissionMethod: "Email: contracting.officer@agency.example & contract.specialist@agency.example", contactEmail: 'jane.doe@agency.gov', projectTitle: 'Roof repair' });
    expect(out).toEqual({ contactEmail: 'jane.doe@agency.gov', projectTitle: 'Roof repair' });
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
    expect(isPlaceholderRecipient('x@agency.example.com')).toBe(true); // example.com is reserved too (RFC 2606)
  });
  it('a field mixing an echoed placeholder with a real portal keeps the portal (strip only the placeholder)', () => {
    const out = dropPlaceholderRecipients({ submissionMethod: 'Email: contracting.officer@agency.example & PIEE Solicitation Module' });
    expect(out.submissionMethod).toBe('PIEE Solicitation Module');
    const mixed = dropPlaceholderRecipients({ submissionMethod: 'Email: jane.doe@agency.gov, contract.specialist@agency.example' });
    expect(mixed.submissionMethod).toBe('Email: jane.doe@agency.gov');
  });
  it('placeholders in nested address fields and arrays are guarded too', () => {
    const out = dropPlaceholderRecipients({
      agencyAddress: { street: 'contracting.officer@agency.example', city: 'Dayton', state: 'OH' },
      requiredAttachments: ['Send to contract.specialist@agency.example', 'Capability statement'],
    } as Record<string, unknown>);
    expect(out).toEqual({ agencyAddress: { city: 'Dayton', state: 'OH' }, requiredAttachments: ['Capability statement'] });
  });

  // Codex + Reviewer A on #3070
  it('a portal URL next to a placeholder stays byte-identical', () => {
    expect(stripPlaceholderRecipients('Email: contracting.officer@agency.example & https://piee.eb.mil/')).toBe('https://piee.eb.mil/');
    expect(stripPlaceholderRecipients('Submit at https://piee.eb.mil/xhtml/unauth/home/login.xhtml or contract.specialist@agency.example'))
      .toBe('Submit at https://piee.eb.mil/xhtml/unauth/home/login.xhtml');
  });
  it('the full RFC local part decides: an apostrophe is part of it, never a match after it', () => {
    expect(isPlaceholderRecipient("team'contracting.officer@agency.gov")).toBe(false);
    expect(stripPlaceholderRecipients("Email: team'contracting.officer@agency.gov")).toBe("Email: team'contracting.officer@agency.gov");
  });
  it('a placeholder-only mailto: (or Email:) is blanked, never printed as the method', () => {
    expect(stripPlaceholderRecipients('mailto:contracting.officer@agency.example')).toBeNull();
    expect(dropPlaceholderRecipients({ submissionMethod: 'Email: mailto:contract.specialist@agency.example' })).toEqual({});
  });
  it('RFC 2606 example.com/.net/.org are placeholders again (regression vs #3067)', () => {
    for (const a of ['orders@example.com', 'bids@example.net', 'x@example.org', 'po@sub.example.com']) expect(isPlaceholderRecipient(a), a).toBe(true);
    expect(dropPlaceholderRecipients({ submissionMethod: 'Email: orders@example.com' })).toEqual({});
    expect(isPlaceholderRecipient('bids@notexample.com')).toBe(false);
  });
  it('a placeholder-looking mailbox on a REAL domain survives', () => {
    expect(dropPlaceholderRecipients({ submissionMethod: 'Email: contracting.officer@navy.mil' })).toEqual({ submissionMethod: 'Email: contracting.officer@navy.mil' });
  });

  it('text inside a URL is never touched, even an address in its query string', () => {
    const v = 'https://portal.gov/?contact=x@example.com&mode=submit';
    expect(stripPlaceholderRecipients(v)).toBe(v);
    expect(stripPlaceholderRecipients(`Email: bids@example.com or ${v}`)).toBe(v);
  });
});

