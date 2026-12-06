import { describe, it, expect } from 'vitest';
import { claimsFromText, pocFromText, uploadedStatementFrom } from './upload-claims';

const TEXT = `CORE COMPETENCIES
• Application development and sustainment for federal agencies
• Help desk support across three time zones
PAST PERFORMANCE
Supported the Navy on a $2,000,000 effort. ISO 9001 registered company.
Contact: Jordan Example, jordan@example.com, (555) 010-0199, www.example.com
• Help desk support across three time zones`;

describe('upload claims (deterministic, nothing added)', () => {
  it('one claim per non-trivial line; headings, duplicates and debris dropped', () => {
    const c = claimsFromText(TEXT);
    expect(c).toContain('Application development and sustainment for federal agencies');
    expect(c).toContain('Supported the Navy on a $2,000,000 effort.');
    expect(c).toContain('ISO 9001 registered company.');
    expect(c).not.toContain('CORE COMPETENCIES');
    expect(c.filter((x) => x.startsWith('Help desk')).length).toBe(1);
  });
  it('POC only from what the text states', () => {
    expect(pocFromText(TEXT)).toEqual({ email: 'jordan@example.com', phone: '(555) 010-0199', website: 'www.example.com' });
    expect(pocFromText('No contact here at all.')).toBeNull();
  });
  it('an upload with no usable text is null (the run reports upload_not_found, never an empty "before")', () => {
    expect(uploadedStatementFrom({ id: 'u1', original_filename: 'x.pdf', extracted_text: 'LOGO' })).toBeNull();
    expect(uploadedStatementFrom({ id: 'u1', original_filename: 'x.pdf', extracted_text: TEXT })?.fileName).toBe('x.pdf');
  });
});
