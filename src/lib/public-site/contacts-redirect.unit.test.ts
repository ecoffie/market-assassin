/**
 * /contacts (Codex on #3048): the 308 to /app?panel=contacts forwarded the whole query, breaking legacy activation links
 * (/contacts?email= -> /briefings?email=) and passing params like ?reset=success into the app.
 */
import { describe, it, expect } from 'vitest';
import nextConfig from '../../../next.config';
import { contactsRedirectTarget } from './contacts-redirect';

const q = (s: string) => new URLSearchParams(s);
type Redirect = { source: string; destination: string };

describe('/contacts keeps the old behaviour: only `email`, to /briefings', () => {
  it('?email= reaches the activation flow on /briefings (encoded)', () => {
    expect(contactsRedirectTarget(q('email=a+b@example.com'))).toBe('/briefings?email=a%20b%40example.com'); // + decodes to a space
    expect(contactsRedirectTarget(q('email=jane%40example.com'))).toBe('/briefings?email=jane%40example.com');
  });
  it('any other param is dropped (never forwarded into the app)', () => {
    expect(contactsRedirectTarget(q('reset=success&panel=admin'))).toBe('/briefings');
    expect(contactsRedirectTarget(q('email=jane%40example.com&reset=success'))).toBe('/briefings?email=jane%40example.com');
    expect(contactsRedirectTarget(q(''))).toBe('/briefings');
  });
  it('no next.config redirect shadows the /contacts page (a config redirect forwards the whole query)', async () => {
    const list = (await nextConfig.redirects!()) as Redirect[];
    expect(list.find((r) => r.source === '/contacts')).toBeUndefined();
    expect(list.find((r) => r.source === '/home-redesign')?.destination).toBe('/home'); // the other retirement stays
  });
});
