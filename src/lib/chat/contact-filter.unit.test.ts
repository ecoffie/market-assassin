import { describe, it, expect } from 'vitest';
import { createContactFilter } from './contact-filter';

const EV = '{"office":"USACE OSBP","email":"jane.doe@usace.army.mil","phone":"(202) 555-0142"}';

/** Feed the text in small chunks, as a model stream does. */
function stream(text: string, evidence = EV, size = 3) {
  const f = createContactFilter(evidence);
  let out = '';
  for (let i = 0; i < text.length; i += size) out += f.push(text.slice(i, i + size));
  out += f.end();
  return { out, redacted: f.redacted() };
}

describe('createContactFilter (A1 bench:B3)', () => {
  const pad = 'The small business office is the right first stop for this event, and it is worth calling before you go. ';
  it('an invented phone never reaches the customer, even split across chunks', () => {
    for (const size of [1, 2, 5, 17]) {
      const r = stream(`${pad}Call the Army OSBP at (703) 555-0100 this week. ${pad}`, EV, size);
      expect(r.out).not.toContain('555-0100');
      expect(r.out).toContain('Call the Army OSBP at (contact detail not verified) this week.');
      expect(r.redacted).toEqual(['(703) 555-0100']);
    }
  });
  it('a returned phone and email pass through unchanged', () => {
    const text = `${pad}Call 202-555-0142 or email Jane.Doe@usace.army.mil today. ${pad}`;
    expect(stream(text, EV, 4)).toEqual({ out: text, redacted: [] });
  });
  it('an email with a dropped subdomain is redacted', () => {
    const r = stream(`${pad}Email jane.doe@army.mil for a meeting. ${pad}`);
    expect(r.out).toContain('Email (contact detail not verified) for a meeting.');
  });
  it('text with no contact details is unchanged and released before the end', () => {
    const f = createContactFilter(EV);
    const shown = f.push(pad.repeat(3));
    expect(shown.length).toBeGreaterThan(0);
    expect(shown + f.end()).toBe(pad.repeat(3));
  });
  it('PIIDs, dollar amounts, dates and NAICS pass through', () => {
    const text = `${pad}W912EQ24P0035 for $1,302,252.96 ends 2027-09-07 under NAICS 561320. ${pad}`;
    expect(stream(text).out).toBe(text);
  });
});

describe('createContactFilter: streaming latency', () => {
  it('a finished word is released at once; only the unfinished one is held', () => {
    const f = createContactFilter(EV);
    expect(f.push('DOE lists grid ')).toBe('DOE lists grid ');
    expect(f.push('modern')).toBe('');
    expect(f.push('ization.')).toBe('');
    expect(f.end()).toBe('modernization.');
  });
  it('a tail that could still be a phone is held until it is decided', () => {
    const f = createContactFilter(EV);
    expect(f.push('Call (703) ')).toBe('Call ');
    expect(f.push('555-')).toBe('');
    expect(f.push('0100 today. ')).toBe('(contact detail not verified) today. ');
  });
  it('a date at the start of an answer is not held as a possible phone', () => {
    const f = createContactFilter(EV);
    expect(f.push('As of 2026-12-04 the record shows ')).toBe('As of 2026-12-04 the record shows ');
  });
});

describe('createContactFilter: unformatted phones (Codex review on #3360)', () => {
  it('a bare invented phone is redacted too', () => {
    const f = createContactFilter(EV);
    const out = f.push('Call 70355') + f.push('50100 now. ') + f.end();
    expect(out).toBe('Call (contact detail not verified) now. ');
  });
});
