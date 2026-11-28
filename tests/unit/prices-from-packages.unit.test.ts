/**
 * packages.ts is the single source for every Mindy price shown to customers (Eric, 2026-11-28).
 *
 * Public pages, shared components and customer emails read prices from src/lib/mcp/packages.ts
 * (PRICE_LABEL / formatUsd / the *_USD constants) instead of typing them. A typed "$149" drifts the
 * day a price changes; this test fails on any hard-coded current Mindy price outside packages.ts.
 *
 * Out of scope: retired legacy products (their own prices, not Mindy plans), the /store page
 * (redirected to the external shop), Stripe cent amounts used to recognise payments, and code comments.
 */
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  CREDIT_PACKAGES,
  FOUNDERS_LIFETIME_USD,
  PRICE_LABEL,
  PRO_ANNUAL_USD,
  PRO_MONTHLY_USD,
  TEAM_ANNUAL_USD,
  TEAM_MONTHLY_USD,
  TOPUP_USD,
  formatUsd,
} from '@/lib/mcp/packages';
import * as appPlanLinks from '@/components/public-site/pricing/app-plan-links';
import * as lifetime from '@/lib/mindy/lifetime-pricing';

const ROOT = process.cwd();
const SCAN = ['src/app', 'src/components', 'src/lib/mindy', 'src/lib/purchase-attribution.ts', 'src/lib/products.ts'];
const SKIP_DIRS = ['src/app/api', 'src/app/admin', 'src/app/app', 'src/app/store', 'src/components/app', 'src/components/admin'];
const SKIP_FILE = /\.(unit\.)?test\.tsx?$|\/__fixtures__\//;

/** Current Mindy prices as people would type them. */
const PRICE = /\$(149|1,490|1490|499|4,027|4027|1,788|124|119|4,997|4997)(?![\d,.]*\d)(?![KMB])/;

function files(p: string): string[] {
  const abs = join(ROOT, p);
  if (statSync(abs).isFile()) return [abs];
  return readdirSync(abs).flatMap((name) => {
    const child = join(p, name);
    if (SKIP_DIRS.some((d) => child === d || child.startsWith(d + '/'))) return [];
    const full = join(ROOT, child);
    if (statSync(full).isDirectory()) return files(child);
    return /\.(ts|tsx)$/.test(name) && !SKIP_FILE.test(child) ? [full] : [];
  });
}

/** Code only: drop block comments (JS and JSX, across lines), comment-only lines and trailing // comments (not "https://"). */
function codeLines(src: string): Array<[number, string]> {
  const out: Array<[number, string]> = [];
  let inBlock = false;
  src.split('\n').forEach((raw, i) => {
    let line = raw;
    if (inBlock) {
      const end = line.indexOf('*/');
      if (end < 0) return;
      line = line.slice(end + 2);
      inBlock = false;
    }
    line = line.replace(/\/\*.*?\*\//g, '');
    const open = line.indexOf('/*');
    if (open >= 0) { line = line.slice(0, open); inBlock = true; }
    const t = line.trim();
    if (!t || t.startsWith('//') || t.startsWith('*')) return;
    out.push([i + 1, line.replace(/(^|[^:])\/\/ .*$/, '$1')]);
  });
  return out;
}

describe('prices on public pages and in emails come from packages.ts', () => {
  it('no hard-coded current Mindy price outside packages.ts', () => {
    const hits: string[] = [];
    for (const f of SCAN.flatMap(files)) {
      for (const [n, line] of codeLines(readFileSync(f, 'utf8'))) {
        if (PRICE.test(line)) hits.push(`${relative(ROOT, f)}:${n}: ${line.trim().slice(0, 140)}`);
      }
    }
    expect(hits).toEqual([]);
  });

  it('the displayed values are unchanged by the move (no price changes)', () => {
    expect([PRO_MONTHLY_USD, PRO_ANNUAL_USD, TEAM_MONTHLY_USD, TEAM_ANNUAL_USD, FOUNDERS_LIFETIME_USD, TOPUP_USD]).toEqual([149, 1490, 499, 4027, 4997, 119]);
    expect(PRICE_LABEL).toEqual({
      proMonthly: '$149/mo',
      proAnnual: '$1,490/yr',
      proTwelveMonths: '$1,788',
      proAnnualPerMonth: '$124',
      teamMonthly: '$499/mo',
      teamAnnual: '$4,027/yr',
      lifetime: '$4,997',
      topup: '$119',
    });
    expect(formatUsd(1490)).toBe('$1,490');
    expect(TOPUP_USD).toBe(CREDIT_PACKAGES[0].usd);
  });

  it('the older price modules re-export the same values (one source)', () => {
    expect(appPlanLinks.PRO_MONTHLY_USD).toBe(PRO_MONTHLY_USD);
    expect(appPlanLinks.PRO_ANNUAL_USD).toBe(PRO_ANNUAL_USD);
    expect(appPlanLinks.TEAM_MONTHLY_USD).toBe(TEAM_MONTHLY_USD);
    expect(appPlanLinks.TEAM_ANNUAL_USD).toBe(TEAM_ANNUAL_USD);
    expect(appPlanLinks.TEAM_ANNUAL_PER_MONTH).toBe(335.58);
    expect(lifetime.PRO_MONTHLY).toBe(PRO_MONTHLY_USD);
    expect(lifetime.PRO_ANNUAL).toBe(PRO_ANNUAL_USD);
    expect(lifetime.FOUNDERS_LIFETIME_PRICE).toBe(FOUNDERS_LIFETIME_USD);
    expect(lifetime.FOUNDERS_LIFETIME_CENTS).toBe(499700);
  });
});
