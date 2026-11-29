/**
 * /prime-lookup returned 404 in production (2026-11-29) while /purchase/success linked to it; the tool is the
 * static public/prime-lookup.html. The clean URL now redirects there, and the success page links to the file.
 */
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import nextConfig from '../../../next.config';

type Redirect = { source: string; destination: string; permanent?: boolean };

describe('/prime-lookup', () => {
  it('redirects to the static page that exists', async () => {
    const list = (await nextConfig.redirects!()) as Redirect[];
    const hit = list.find((r) => r.source === '/prime-lookup');
    expect(hit?.destination).toBe('/prime-lookup.html');
    expect(existsSync(join(process.cwd(), 'public/prime-lookup.html'))).toBe(true);
    expect(list.find((r) => r.source === '/prime-lookup.html')).toBeUndefined();
  });

  it('the purchase-success page links to the file, not the dead route', () => {
    const src = readFileSync(join(process.cwd(), 'src/app/purchase/success/page.tsx'), 'utf8');
    expect(src).toContain('href="/prime-lookup.html"');
    expect(src).not.toContain('href="/prime-lookup"');
  });
});
