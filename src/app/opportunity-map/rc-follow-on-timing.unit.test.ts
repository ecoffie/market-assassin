/**
 * Recompete drawer "Follow-on likely" row (recompete-timing.ts, T6 benchmark on 82 hand-confirmed recompetes).
 * Maps P0/P1 rules: presentation only. The row reads o.exp and today through window.__recompeteTiming, which is
 * injected before the drawer script; recompeteRender itself starts no fetch.
 */
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const routeSrc = readFileSync(join(__dirname, 'route.ts'), 'utf8');

function fnBody(name: string): string {
  const start = routeSrc.indexOf(`function ${name}(`);
  expect(start, `function ${name} must exist`).toBeGreaterThan(-1);
  const open = routeSrc.indexOf('{', start);
  let depth = 0;
  for (let i = open; i < routeSrc.length; i++) {
    if (routeSrc[i] === '{') depth++;
    else if (routeSrc[i] === '}') { depth--; if (depth === 0) return routeSrc.slice(start, i + 1); }
  }
  throw new Error('unbalanced');
}

describe('Maps recompete drawer follow-on timing', () => {
  const render = fnBody('recompeteRender');

  it('the timing script is injected before the drawer script', () => {
    expect(routeSrc).toContain("import { RECOMPETE_TIMING_JS } from '@/lib/recompete/recompete-timing';");
    const inject = routeSrc.slice(routeSrc.indexOf('const bodyInject ='));
    const t = inject.indexOf('RECOMPETE_TIMING_JS');
    expect(t).toBeGreaterThan(-1);
    expect(t).toBeLessThan(inject.indexOf('DRAWER_JS'));
  });

  it('adds the row from the end date on the row, and the evidence note with its sample', () => {
    expect(render).toContain('window.__recompeteTiming(o.exp)');
    expect(render).toContain("{k:'Follow-on likely',v:rcTiming.short}");
    expect(render).toContain('data-testid="rc-follow-on-timing"');
    expect(render).toContain('esc(rcTiming.note+\' \'+rcTiming.basis)');
  });

  it('is presentation only: no fetch in the drawer render', () => {
    expect(render).not.toMatch(/\bfetch\(/);
  });

  it('a missing helper or end date shows nothing (no row, no note)', () => {
    expect(render).toContain('(window.__recompeteTiming&&o.exp)?window.__recompeteTiming(o.exp):null');
    expect(render).toContain('if(rcTiming&&rcTiming.short)');
  });
});
