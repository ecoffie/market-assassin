/**
 * A health check whose READ fails must report UNKNOWN — never "✓ Pass" (Reviewer A on #2756).
 */
import { describe, it, expect, vi, beforeAll } from 'vitest';

vi.mock('@supabase/supabase-js', () => ({
  createClient: () => {
    const q: Record<string, unknown> = {};
    for (const m of ['from', 'select', 'eq', 'in', 'order', 'limit', 'gte', 'lte', 'not', 'is']) q[m] = () => q;
    q.then = (res: (v: unknown) => unknown) => Promise.resolve({ data: null, error: { message: 'relation does not exist' } }).then(res);
    return q;
  },
}));

beforeAll(() => {
  process.env.NEXT_PUBLIC_SUPABASE_URL = 'http://localhost';
  process.env.SUPABASE_SERVICE_ROLE_KEY = 'x';
});

describe('health checks: a failed read is UNKNOWN, never a pass', () => {
  for (const name of ['Classifier Current (INT-004)', 'Briefing Dead Letter Queue']) {
    it(name, async () => {
      const { tests, statusLabel } = await import('./route');
      const t = tests.find((x) => x.name === name);
      expect(t).toBeDefined();
      const r = await t!.fn();
      expect(r.unknown).toBe(true);
      expect(statusLabel(r)).toBe('? Unknown');
    });
  }
});

describe('an UNKNOWN check is not counted as a failure', () => {
  it('failure counts and the alert list exclude unknown results', async () => {
    const src = (await import('fs')).readFileSync((await import('path')).join(process.cwd(), 'src/app/api/cron/health-check/route.ts'), 'utf8');
    expect(src).toMatch(/const failed = results\.filter\(\(r\) => !r\.passed && !r\.unknown\)/);
    expect(src).toMatch(/const failedTests = results\.filter\(\(r\) => !r\.passed && !r\.unknown\)/);
    expect(src).toMatch(/!r\.passed && !r\.unknown && tests\.find/);
  });
});

describe('overall HTML status is never green while a check is UNKNOWN', () => {
  it('statusColor requires zero failures AND zero unknowns for green', async () => {
    const src = (await import('fs')).readFileSync((await import('path')).join(process.cwd(), 'src/app/api/cron/health-check/route.ts'), 'utf8');
    expect(src).toMatch(/failed > 0 \|\| unknown > 0 \? '#f59e0b' : '#10b981'/);
  });
});
