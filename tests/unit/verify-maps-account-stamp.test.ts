/**
 * maps-account-prod waits for the serving SHA. It used to read that stamp from `/`.
 * getmindy.ai/ is the marketing homepage, which keeps the account script and drops
 * the build comment, so every production deploy timed out with "last stamp (none)".
 */
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '../..');

function read(rel: string): string {
  return readFileSync(join(ROOT, rel), 'utf8');
}

function waitForExpectedShaSource(script: string): string {
  const start = script.indexOf('async function waitForExpectedSha');
  const end = script.indexOf('async function runLive');
  if (start < 0 || end < start) throw new Error('waitForExpectedSha not found');
  return script.slice(start, end);
}

describe('maps-account production SHA probe', () => {
  const script = read('scripts/verify-maps-account.mjs');
  const wait = waitForExpectedShaSource(script);

  it('reads the build stamp from /opportunity-map, not the marketing homepage', () => {
    expect(script).toContain("const STAMP_PROBE_PATH = '/opportunity-map'");
    expect(wait).toContain('fetchText(STAMP_PROBE_PATH)');
    expect(wait).not.toMatch(/fetchText\(\s*['"]\/['"]\s*\)/);
  });

  it('the homepage drops the comment the probe is looking for, and the map page keeps it', () => {
    const header = read('src/components/public-site/PublicHeader.tsx');
    const menu = read('src/app/opportunity-map/account-menu.ts');
    const map = read('src/app/opportunity-map/route.ts');
    const next = read('next.config.ts');

    expect(header).toContain('trailing build comment');
    expect(header).toContain(".replace(/<\\/script>[\\s\\S]*$/, '')");
    expect(menu.indexOf("<!-- maps-account-build:")).toBeGreaterThan(menu.indexOf("'</script>'"));
    expect(map).toContain('ACCOUNT_MENU_JS');
    expect(next).toContain("destination: '/home'");
  });
});
