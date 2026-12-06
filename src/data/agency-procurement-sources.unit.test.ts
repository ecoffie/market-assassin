/**
 * The off-SAM procurement portal registry (src/data/agency-procurement-sources.json). A portal entry is a claim that
 * "this buyer posts work here", so each one must carry a name and an https URL; prime-contractor portals must say how
 * they are accessed (they are registration-gated, not open listings).
 */
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

type Src = { name?: string; url?: string; access?: string };
const data = JSON.parse(readFileSync(join(process.cwd(), 'src', 'data', 'agency-procurement-sources.json'), 'utf8')) as {
  agencies: Record<string, { secondarySources?: Src[] }>;
  primeSupplierPortals?: { description?: string; portals?: Src[] } & Record<string, unknown>;
};

const httpsUrl = (u: unknown) => typeof u === 'string' && /^https:\/\/[^\s/]+\.[^\s]+$/.test(u);

describe('agency-procurement-sources.json', () => {
  it('every agency secondary source has a name and an https URL', () => {
    const bad: string[] = [];
    for (const [agency, a] of Object.entries(data.agencies)) for (const s of a.secondarySources ?? []) {
      if (!s.name || !httpsUrl(s.url)) bad.push(`${agency}: ${s.name ?? '(no name)'} ${s.url ?? '(no url)'}`);
    }
    expect(bad).toEqual([]);
  });
  it('lists the DOE national-lab portals under the Department of Energy', () => {
    const doe = Object.entries(data.agencies).find(([k]) => /ENERGY/i.test(k))?.[1];
    const names = (doe?.secondarySources ?? []).map((s) => s.name ?? '');
    for (const lab of ['Sandia', 'Los Alamos', 'Lawrence Livermore', 'Oak Ridge', 'Argonne']) {
      expect(names.some((n) => n.includes(lab))).toBe(true);
    }
  });
  it('prime-contractor supplier portals: each has a name, an https URL and an access mode; no duplicate URLs', () => {
    const portals = Object.values(data.primeSupplierPortals ?? {}).find(Array.isArray) as Src[] | undefined;
    expect(portals?.length ?? 0).toBeGreaterThan(0);
    for (const p of portals ?? []) {
      expect(p.name).toBeTruthy();
      expect(httpsUrl(p.url)).toBe(true);
      expect(p.access).toBeTruthy();
    }
    const urls = (portals ?? []).map((p) => p.url);
    expect(new Set(urls).size).toBe(urls.length);
  });
});
