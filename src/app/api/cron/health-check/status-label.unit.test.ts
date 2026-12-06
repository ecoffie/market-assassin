import { describe, it, expect } from 'vitest';
import { statusLabel } from './route';

describe('health-check status rendering: unknown is never a pass', () => {
  it('a check with too little data renders "? Unknown" in the HTML and alert tables, even if passed=true', () => {
    expect(statusLabel({ passed: true, unknown: true })).toBe('? Unknown');
    expect(statusLabel({ passed: false, unknown: true })).toBe('? Unknown');
    expect(statusLabel({ passed: true })).toBe('✓ Pass');
    expect(statusLabel({ passed: false })).toBe('✗ Fail');
  });
  it('both rendered tables use statusLabel (no hand-written Pass/Fail ternary left)', async () => {
    const { readFileSync } = await import('fs');
    const { join } = await import('path');
    const src = readFileSync(join(process.cwd(), 'src/app/api/cron/health-check/route.ts'), 'utf8');
    expect(src).not.toMatch(/\$\{r\.passed \? '✓ Pass' : '✗ Fail'\}/);
    expect((src.match(/\$\{statusLabel\(r\)\}/g) ?? []).length).toBe(2);
  });
});
