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

describe('DOE lab entries (every one, not a sample)', () => {
  type Lab = Src & { type?: string; platform?: string; listsOpps?: unknown };
  const doeEntry = Object.entries(data.agencies).find(([k]) => /ENERGY/i.test(k))?.[1] as { secondarySources?: Lab[]; tips?: string } | undefined;
  const labs = (doeEntry?.secondarySources ?? []).filter((s) => s.type === 'lab_subcontracts');
  const tips = doeEntry?.tips ?? '';

  it('every lab entry says whether it lists opportunities and how it is accessed', () => {
    expect(labs.length).toBeGreaterThanOrEqual(12);
    const bad = labs.filter((l) => typeof l.listsOpps !== 'boolean' || !l.access || !l.platform).map((l) => l.name);
    expect(bad).toEqual([]);
  });
  it('the tip\'s "N of the M contractor-operated labs" matches the entries (government-operated labs excluded)', () => {
    const m = /(\d+) of the (\d+) contractor-operated labs listed have a public bid board/.exec(tips);
    expect(m).not.toBeNull();
    const goco = labs.filter((l) => (l as { governmentOperated?: boolean }).governmentOperated !== true);
    expect(Number(m![2])).toBe(goco.length);
    expect(Number(m![1])).toBe(goco.filter((l) => l.listsOpps === true).length);
    expect(labs.some((l) => (l as { governmentOperated?: boolean }).governmentOperated === true && /NETL/.test(l.name ?? ''))).toBe(true);
  });
  it('every lab the tip names under a platform actually runs that platform', () => {
    const named: Array<[string, string]> = [];
    for (const m of tips.matchAll(/(SAP Ariba|Oracle iSupplier|Oracle Fusion|PeopleSoft) \(([^)]+)\)/g)) {
      for (const lab of m[2].split(',').map((x) => x.trim())) named.push([m[1], lab]);
    }
    expect(named.length).toBeGreaterThan(0);
    for (const [platform, lab] of named) {
      const entry = labs.find((l) => (l.name ?? '').includes(`(${lab})`) || (l.name ?? '').startsWith(lab));
      expect(entry, `${lab} listed in the tip`).toBeTruthy();
      expect(entry!.platform ?? '', `${lab} platform`).toContain(platform);
    }
  });
});

describe('retired portals are not listed as live registries', () => {
  it('Treasury SBECS (now a redirect to the OSDBU page) is not presented as a vendor registry', () => {
    const all = Object.values(data.agencies).flatMap((a) => a.secondarySources ?? []);
    expect(all.some((s) => (s.url ?? '').includes('sbecs.treas.gov'))).toBe(false);
    const osdbu = all.find((s) => (s.url ?? '').includes('home.treasury.gov') && /OSDBU/.test(s.name ?? ''));
    expect(osdbu).toMatchObject({ listsOpps: false, access: 'public' });
  });
});

