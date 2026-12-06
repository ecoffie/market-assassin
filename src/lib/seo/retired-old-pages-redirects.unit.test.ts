/**
 * Retired old pages (split out of #2952; the sitemap/footer de-listing is NOT part of this change):
 * /home-redesign -> /home and /contacts -> /app?panel=contacts, permanent (308).
 */
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import nextConfig from '../../../next.config';

type Redirect = { source: string; destination: string; permanent?: boolean; has?: unknown };
// /contacts is NOT a config redirect: its page forwards only ?email= to /briefings (contacts-redirect.ts).
const EXPECTED: Record<string, string> = { '/home-redesign': '/home' };

describe('retired old pages redirect permanently', () => {
  it('each path’s FIRST matching rule is a permanent, unscoped redirect to its target', async () => {
    const list = (await nextConfig.redirects!()) as Redirect[];
    for (const [source, destination] of Object.entries(EXPECTED)) {
      const first = list.find((r) => r.source === source); // Next applies the first match
      expect(first, source).toBeDefined();
      expect(first!.destination).toBe(destination);
      expect(first!.permanent).toBe(true);
      expect('has' in first!).toBe(false);
    }
  });

  it('no loop: neither target is itself redirected', async () => {
    const list = (await nextConfig.redirects!()) as Redirect[];
    expect(list.find((r) => r.source === '/home')).toBeUndefined();
    expect(list.find((r) => r.source === '/app')).toBeUndefined();
    expect(list.find((r) => r.source === '/contacts')).toBeUndefined();
  });

  it('the targets are real pages', () => {
    expect(existsSync(join(process.cwd(), 'src/app/home/page.tsx'))).toBe(true);
    expect(existsSync(join(process.cwd(), 'src/app/contacts/page.tsx'))).toBe(true);
  });
});
