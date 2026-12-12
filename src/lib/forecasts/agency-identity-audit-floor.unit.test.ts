/**
 * Child identity audited counts are a regression FLOOR (2026-12-12). The forecast corpus grows daily, so the live
 * verify (`npm run verify:forecast-agency`) must not fail on healthy growth — but it must still fail when a child
 * LOSES rows below its audit, or stops being a strict subset of its parent.
 */
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { FORECAST_CHILD_IDENTITIES } from './agency-identity';

const VERIFY = readFileSync(join(__dirname, '../../../scripts/verify-forecast-agency-identity.ts'), 'utf8');

describe('verify:forecast-agency child check', () => {
  it('uses the audited count as a floor and the parent as a strict ceiling (not exact equality)', () => {
    expect(VERIFY).toContain('const ok = got >= c.auditedRows && got < parent;');
    expect(VERIFY).not.toContain('got === c.auditedRows');
  });
  it('never hides drift: growth and a below-floor loss are both printed', () => {
    expect(VERIFY).toContain('since audit');
    expect(VERIFY).toContain('BELOW AUDIT');
  });
  it('flags large growth for a re-audit (a floor alone cannot tell growth from an anchor matching extra rows)', () => {
    expect(VERIFY).toContain('const reaudit = c.auditedRows > 0 && drift > Math.max(25, c.auditedRows * 0.5);');
    expect(VERIFY).toContain('RE-AUDIT: large growth since audit');
  });
});

describe('re-audited floors (measured 2026-12-12T16:05:40Z)', () => {
  it('CMS 144 and NIH 290', () => {
    const c = (k: string) => FORECAST_CHILD_IDENTITIES.find((x) => x.key === k)!;
    expect(c('CMS').auditedRows).toBe(144);
    expect(c('NIH').auditedRows).toBe(290);
  });
});
