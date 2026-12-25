import { afterEach, describe, it, expect, vi } from 'vitest';
import { existsSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { teamSeatPlan } from '@/lib/billing/team-seat-plans';
import { COMPETITORS } from '@/data/competitors';
import { GET } from './route';

const APP = join(process.cwd(), 'src', 'app');

/** A static path like /compare/govwin may be served by a dynamic segment such as /compare/[competitor]. */
function routeExists(path: string): boolean {
  const parts = path.split('/').filter(Boolean);
  const walk = (dir: string, i: number): boolean => {
    if (i === parts.length) return existsSync(join(dir, 'page.tsx')) || existsSync(join(dir, 'route.ts'));
    if (existsSync(join(dir, parts[i])) && walk(join(dir, parts[i]), i + 1)) return true;
    try {
      return readdirSync(dir).some((d) => /^\[[^.]/.test(d) && walk(join(dir, d), i + 1));
    } catch { return false; }
  };
  return walk(APP, 0);
}

describe('/llms.txt', () => {
  afterEach(() => vi.unstubAllEnvs());

  it('states the Team price /pricing shows with the seat picker on (as in production)', async () => {
    vi.stubEnv('NEXT_PUBLIC_TEAM_SEAT_PRICING', 'on');
    const body = await GET().text();
    expect(body).toContain(`Team: from $${teamSeatPlan(2)!.monthlyUsd} per month for 2 users`);
    expect(body).not.toContain('$499');
  });
  it('falls back to the $499 Team price with the seat picker off, like /pricing', async () => {
    vi.stubEnv('NEXT_PUBLIC_TEAM_SEAT_PRICING', '');
    expect(await GET().text()).toContain('Team: $499 per month');
  });
  it('offers no free account, because /pricing has no free plan', async () => {
    expect(await GET().text()).not.toMatch(/free account|free plan|free forever/i);
  });
  it('links every data-driven comparison page', async () => {
    const body = await GET().text();
    for (const c of COMPETITORS) expect(body).toContain(`/compare/${c.slug})`);
  });
  it('is plain text with the core sections', async () => {
    const res = GET();
    expect(res.headers.get('Content-Type')).toContain('text/plain');
    const body = await res.text();
    for (const h of ['# Mindy', '## What Mindy answers', '## Key pages', '## Comparisons', '## Plans']) expect(body).toContain(h);
  });
  it('links only to routes that exist in this app', async () => {
    const body = await GET().text();
    const paths = [...body.matchAll(/\]\(https?:\/\/[^/)]+(\/[^)]*)\)/g)].map((m) => m[1]);
    expect(paths.length).toBeGreaterThan(10);
    for (const p of paths) expect(routeExists(p), p).toBe(true);
  });
  it('states no unsourced counts', async () => {
    const body = await GET().text();
    expect(body).not.toMatch(/\b\d{1,3}(,\d{3})+\+?\b/);
  });
});
