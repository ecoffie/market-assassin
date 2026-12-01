import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { isHoneypotHit, isUniqueViolation, mergeIntroduction, APEX_HONEYPOT_FIELD } from './apex-intro';

describe('apex-intro helpers', () => {
  it('honeypot', () => {
    expect(isHoneypotHit({ website: 'x' })).toBe(true);
    expect(isHoneypotHit({ website: '  ' })).toBe(false);
    expect(isHoneypotHit({})).toBe(false);
  });
  it('unique violation', () => {
    expect(isUniqueViolation({ code: '23505' })).toBe(true);
    expect(isUniqueViolation({ message: 'duplicate key value violates unique constraint "leads_email_key"' })).toBe(true);
    expect(isUniqueViolation({ code: '42703', message: 'x' })).toBe(false);
    expect(isUniqueViolation(null)).toBe(false);
  });
  it('merge keeps the first introduction and appends each later one', () => {
    const once = mergeIntroduction({ buying_organization: 'A' }, { buying_organization: 'B' });
    const twice = mergeIntroduction(once, { buying_organization: 'C' });
    expect(twice.buying_organization).toBe('A');
    expect((twice.additional_introductions as Array<{ buying_organization: string }>).map((x) => x.buying_organization)).toEqual(['B', 'C']);
    expect(mergeIntroduction(null, { a: 1 })).toEqual({ additional_introductions: [{ a: 1 }] });
  });
  it('the public form carries the hidden honeypot input', () => {
    const page = readFileSync(join(process.cwd(), 'src/app/gov/apex/route.ts'), 'utf8');
    expect(page).toContain(`name="${APEX_HONEYPOT_FIELD}"`);
    expect(page).toMatch(/aria-hidden="true"[^>]*left:-10000px/);
  });
});
