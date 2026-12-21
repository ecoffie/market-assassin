/**
 * Scripts and evals are not customer demand. Every in-process call they make to a surface that writes the coverage gap
 * log (findOpportunities, get_agency_forecasts) must run inside withoutDemandLogging(), so replays, acceptance runs and
 * probes never move gap-rate, fill-rate or the backlog. withoutDemandLogging() itself is proven in log-gap.unit.test.ts;
 * this guards that callers use it. HTTP probes against a deployed host are a different path: they are served requests
 * and are not covered here.
 */
import { describe, it, expect } from 'vitest';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';

const ROOTS = ['scripts', 'src/lib/evals'];
const LOGGED_CALL = /\b(findOpportunities|agencyForecasts)\(/;

function files(dir: string): string[] {
  return readdirSync(dir).flatMap((n) => {
    const p = join(dir, n);
    if (statSync(p).isDirectory()) return n === 'node_modules' ? [] : files(p);
    return /\.(m?ts|m?js)$/.test(n) && !/\.test\.ts$/.test(n) ? [p] : [];
  });
}

describe('non-demand callers never reach the demand log', () => {
  it('every in-process call from scripts/ and evals runs inside withoutDemandLogging()', () => {
    const offenders: string[] = [];
    for (const root of ROOTS) {
      for (const f of files(join(process.cwd(), root))) {
        readFileSync(f, 'utf8').split('\n').forEach((line, i) => {
          const code = line.replace(/typeof\s+(findOpportunities|agencyForecasts)/g, '');
          if (LOGGED_CALL.test(code) && !/^\s*(\/\/|\*)/.test(line) && !line.includes('withoutDemandLogging(')) {
            offenders.push(`${relative(process.cwd(), f)}:${i + 1}`);
          }
        });
      }
    }
    expect(offenders).toEqual([]);
  });
});
