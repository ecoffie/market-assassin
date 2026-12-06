/**
 * Enforcement guard for verified dollar figures in src/data/agencies-seo.ts.
 *
 * Every prose dollar figure emitted into src/data/agencies-seo.ts must have a
 * verified official (.gov / .mil) source recorded in
 * src/data/agencies-seo-dollar-sources.json, and scripts/build-agencies-seo.py
 * must refuse to build if ANY unsourced dollar figure is introduced.
 */
import { describe, it, expect } from 'vitest';
import { execFile } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { AGENCIES_SEO, type AgencySeo } from '@/data/agencies-seo';
import registry from '@/data/agencies-seo-dollar-sources.json';
import { publicFundingBasis } from '@/lib/seo/public-agency-pages';

const DOLLAR_RE =
  /[\$\uFF04\uFE69]\s*(?:[\d,]+(?:\.\d+)?|\.\d+)\s*(?:(?:trillion|billion|million|thousand)|[TtBbMmKk])?\+?|\b(?:USD|US\$)\s*(?:[\d,]+(?:\.\d+)?|\.\d+)|[\$\uFF04\uFE69]\d/i;

const AUDITED_BATCH1_SLUGS = [
  'department-of-defense',
  'department-of-veterans-affairs',
  'department-of-homeland-security',
  'department-of-health-and-human-services',
  'department-of-education',
  'department-of-energy',
  'department-of-housing-and-urban-development',
  'department-of-justice',
  'department-of-transportation',
  'department-of-agriculture',
] as const;

const run = (cmd: string, args: string[]) =>
  new Promise<{ code: number; stdout: string; stderr: string }>((resolve) => {
    execFile(cmd, args, { cwd: process.cwd(), timeout: 60_000 }, (err, stdout, stderr) => {
      resolve({
        code: err
          ? typeof (err as { code?: unknown }).code === 'number'
            ? (err as { code: number }).code
            : 1
          : 0,
        stdout: String(stdout),
        stderr: String(stderr),
      });
    });
  });

function iterAgencyStrings(agency: AgencySeo): Array<{ field: string; text: string }> {
  const out: Array<{ field: string; text: string }> = [
    { field: 'name', text: agency.name },
    { field: 'abbreviation', text: agency.abbreviation },
    ...agency.painPoints.map((text, i) => ({ field: `painPoints[${i}]`, text })),
    ...agency.priorities.map((text, i) => ({ field: `priorities[${i}]`, text })),
    { field: 'procurement.tips', text: agency.procurement.tips },
    ...agency.procurement.primarySources.map((text, i) => ({
      field: `procurement.primarySources[${i}]`,
      text,
    })),
  ];
  agency.procurement.secondarySources.forEach((s, i) => {
    out.push({ field: `procurement.secondarySources[${i}].name`, text: s.name });
    out.push({ field: `procurement.secondarySources[${i}].notes`, text: s.notes });
  });
  agency.procurement.topVehicles.forEach((v, i) => {
    out.push({ field: `procurement.topVehicles[${i}].name`, text: v.name });
    if (v.manager) out.push({ field: `procurement.topVehicles[${i}].manager`, text: v.manager });
  });
  return out;
}

function isOfficialGovUrl(url: string): boolean {
  try {
    const parsed = new URL(url);
    if (parsed.protocol !== 'https:' || parsed.username || parsed.password) return false;
    const host = parsed.hostname.toLowerCase();
    return host.endsWith('.gov') || host.endsWith('.mil');
  } catch {
    return false;
  }
}

function writeFixtureDir(
  overrides?: Partial<{
    painPoints: string[];
    priorities: string[];
    tips: string;
    secondaryNote: string;
    entries: unknown[];
    pendingBatchSlugs: string[];
    budgetSourceUrl: string;
  }>,
): string {
  const dir = mkdtempSync(join(tmpdir(), 'agencies-seo-guard-'));
  writeFileSync(
    join(dir, 'agency-toptier-codes.json'),
    JSON.stringify({
      'Department of Example': { code: '999', abbreviation: 'DOE-EX' },
    }),
  );
  writeFileSync(
    join(dir, 'agency-budget-data.json'),
    JSON.stringify({
      source: 'OMB FY2026 Discretionary Budget Request',
      sourceUrl:
        overrides?.budgetSourceUrl ??
        'https://www.whitehouse.gov/wp-content/uploads/2025/05/Fiscal-Year-2026-Discretionary-Budget-Request.pdf',
      agencies: {
        'Department of Example': {
          fy2025: { budgetAuthority: 1_000_000_000 },
          fy2026: { budgetAuthority: 1_100_000_000 },
          change: { trend: 'growing', percent: 1.1 },
        },
      },
    }),
  );
  writeFileSync(
    join(dir, 'agency-pain-points.json'),
    JSON.stringify({
      agencies: {
        'Department of Example': {
          painPoints: overrides?.painPoints ?? ['Legacy systems slowing procurement'],
          priorities: overrides?.priorities ?? ['Cloud modernization across field offices'],
        },
      },
    }),
  );
  writeFileSync(
    join(dir, 'agency-procurement-sources.json'),
    JSON.stringify({
      agencies: {
        'Department of Example': {
          primarySources: ['SAM.gov'],
          secondarySources: overrides?.secondaryNote
            ? [
                {
                  name: 'Example Portal',
                  url: 'https://www.example.gov/procurement',
                  type: 'portal',
                  notes: overrides.secondaryNote,
                  listsOpps: true,
                },
              ]
            : [],
          spendingPatterns: {},
          topVehicles: [],
          tips: overrides?.tips ?? '',
        },
      },
    }),
  );
  writeFileSync(join(dir, 'agency-spending-complete.json'), JSON.stringify({ agencies: {} }));
  writeFileSync(
    join(dir, 'agencies-seo-dollar-sources.json'),
    JSON.stringify({
      version: 1,
      verifiedAt: '2025-01-15',
      pendingBatchSlugs: overrides?.pendingBatchSlugs ?? [],
      entries: overrides?.entries ?? [],
    }),
  );
  return dir;
}

describe('agencies-seo.ts dollar-figure source guard', () => {
  it('every audited agency has zero unsourced $ figures and every cited $ uses an official .gov/.mil URL', () => {
    const pending = new Set<string>(registry.pendingBatchSlugs ?? []);
    const offenders: string[] = [];

    for (const agency of AGENCIES_SEO) {
      if (pending.has(agency.slug)) continue;
      for (const { field, text } of iterAgencyStrings(agency)) {
        if (!DOLLAR_RE.test(text)) continue;
        const cite = agency.dollarSources?.[text];
        if (!cite) {
          offenders.push(`${agency.slug} | ${field} | missing dollarSources entry: ${text}`);
          continue;
        }
        if (!cite.sourceName || !cite.fiscalYearOrBasis || !isOfficialGovUrl(cite.sourceUrl)) {
          offenders.push(`${agency.slug} | ${field} | invalid citation: ${JSON.stringify(cite)}`);
        }
      }
    }

    expect(offenders).toEqual([]);
  });

  it('publishes each corrected Batch 1 claim with its reviewed text and source', () => {
    const audited = new Set<string>(AUDITED_BATCH1_SLUGS);
    const corrected = registry.entries.filter((entry) => audited.has(entry.slug) && entry.verdict === 'corrected');
    expect(corrected).toHaveLength(21);
    for (const entry of corrected) {
      const agency = AGENCIES_SEO.find((candidate) => candidate.slug === entry.slug);
      expect(agency, entry.slug).toBeDefined();
      const values = iterAgencyStrings(agency!)
        .filter(({ field }) => field.startsWith(`${entry.field}[`))
        .map(({ text }) => text);
      expect(values, entry.slug).toContain(entry.emittedText);
      expect(values, entry.slug).not.toContain(entry.originalText);
      expect(agency!.dollarSources?.[entry.emittedText!]).toMatchObject({
        sourceUrl: entry.sourceUrl,
        fiscalYearOrBasis: entry.fiscalYearOrBasis,
      });
    }
  });

  it('labels cited obligation figures as obligations in the public funding note', () => {
    const claims = AGENCIES_SEO.flatMap((agency) => Object.entries(agency.dollarSources ?? {}));
    const obligations = claims.filter(([claim]) => /\bobligations?\b/i.test(claim));
    expect(obligations.some(([claim]) => claim.includes('$45.8B'))).toBe(true);
    for (const [, source] of obligations) {
      expect(publicFundingBasis(source)).toBe('Estimated obligations');
      expect(publicFundingBasis(source)).not.toMatch(/not an obligation/i);
    }
  });

  it('uses the FY2025 requests for PDI and the Space Force service budget', () => {
    const dod = AGENCIES_SEO.find(({ slug }) => slug === 'department-of-defense')!;
    const pdi = dod.priorities.find((text) => text.includes('Pacific Deterrence Initiative'))!;
    const spaceForce = dod.priorities.find((text) => text.includes('U.S. Space Force'))!;
    expect(pdi).toMatch(/^\$9\.9B requested .* in FY2025/);
    expect(dod.dollarSources?.[pdi]?.sourceUrl).toMatch(/FY2025_Pacific_Deterrence_Initiative\.pdf#page=4$/);
    expect(spaceForce).toMatch(/^\$29\.4B requested .* FY2025 service budget proposal/);
    expect(dod.dollarSources?.[spaceForce]?.sourceUrl).toMatch(/3703322\/daf-releases-2025-budget-proposal\/$/);
  });

  it('publishes audited benefit payments and research awards with their funding bases', () => {
    const ssa = AGENCIES_SEO.find(({ slug }) => slug === 'social-security-administration');
    const sba = AGENCIES_SEO.find(({ slug }) => slug === 'small-business-administration');
    const benefits = Object.entries(ssa?.dollarSources ?? {}).find(([claim]) => claim.includes('annual OASDI and SSI benefit payments'));
    const awards = Object.entries(sba?.dollarSources ?? {}).find(([claim]) => claim.includes('$4.73B in FY2022 federal SBIR/STTR'));
    expect(benefits && publicFundingBasis(benefits[1])).toBe('Payments or disbursements');
    expect(awards && publicFundingBasis(awards[1])).toBe('Award totals');
  });

  it('pendingBatchSlugs is empty and never overlaps audited entries', () => {
    const pending = new Set<string>(registry.pendingBatchSlugs ?? []);
    const entrySlugs = new Set<string>(registry.entries.map((e) => e.slug));
    for (const slug of AUDITED_BATCH1_SLUGS) {
      expect(pending.has(slug), `audited Batch 1 slug ${slug} must not be pending`).toBe(false);
    }
    for (const slug of entrySlugs) {
      expect(pending.has(slug), `entries slug ${slug} must not also be in pendingBatchSlugs`).toBe(false);
    }
    expect(pending.size).toBe(0);
  });

  it('generator FAILS if an unsourced $ figure appears in priorities, painPoints, tips, or secondarySources.notes (including $.5B and Unicode ＄)', async () => {
    const cases = [
      { label: 'priorities', overrides: { priorities: ['$999M for unverified widgets in FY2025'] } },
      { label: 'leading decimal', overrides: { priorities: ['$.5B for unverified widgets in FY2025'] } },
      { label: 'unicode fullwidth dollar', overrides: { priorities: ['\uFF045B for unverified widgets'] } },
      { label: 'painPoints', overrides: { painPoints: ['Managing $4.2B in unverified backlog'] } },
      { label: 'tips', overrides: { tips: 'Look for task orders above $5M on GWACs' } },
      { label: 'secondarySources.notes', overrides: { secondaryNote: 'Awards over $100K posted here' } },
    ];

    for (const tc of cases) {
      const dir = writeFixtureDir(tc.overrides);
      try {
        const res = await run('python3', [
          '-I',
          'scripts/build-agencies-seo.py',
          '--base-dir',
          dir,
          '--strict',
        ]);
        expect(res.code, `expected failure for unsourced $ in ${tc.label}`).not.toBe(0);
        expect(res.stderr).toMatch(/refused to emit unsourced dollar figures/i);
      } finally {
        rmSync(dir, { recursive: true, force: true });
      }
    }
  });

  it('generator FAILS if a dollar source cites a non-.gov/.mil URL', async () => {
    const dir = writeFixtureDir({
      priorities: ['$2B for Example Program in FY2025'],
      entries: [
        {
          slug: 'department-of-example',
          field: 'priorities',
          originalText: '$2B for Example Program in FY2025',
          originalAmounts: ['$2B'],
          verdict: 'verified',
          emittedText: '$2B for Example Program in FY2025',
          verifiedAmounts: ['$2B'],
          fundingBasis: 'request',
          fiscalYearOrBasis: 'FY2025 Budget',
          sourceName: 'Random Blog',
          sourceUrl: 'https://example.com/blog',
          verifiedAt: '2025-01-15',
        },
      ],
    });
    try {
      const res = await run('python3', [
        '-I',
        'scripts/build-agencies-seo.py',
        '--base-dir',
        dir,
        '--strict',
      ]);
      expect(res.code).not.toBe(0);
      expect(res.stderr).toMatch(/sourceUrl must be https \.gov\/\.mil/i);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('generator FAILS if pendingBatchSlugs overlaps with an audited entry slug', async () => {
    const dir = writeFixtureDir({
      priorities: ['$2B for Example Program in FY2025'],
      pendingBatchSlugs: ['department-of-example'],
      entries: [
        {
          slug: 'department-of-example',
          field: 'priorities',
          originalText: '$2B for Example Program in FY2025',
          originalAmounts: ['$2B'],
          verdict: 'verified',
          emittedText: '$2B for Example Program in FY2025',
          verifiedAmounts: ['$2B'],
          fundingBasis: 'request',
          fiscalYearOrBasis: 'FY2025 Budget',
          sourceName: 'Example Department FY2025 Budget Justification',
          sourceUrl: 'https://www.example.gov/budget/fy2025',
          verifiedAt: '2025-01-15',
        },
      ],
    });
    try {
      const res = await run('python3', [
        '-I',
        'scripts/build-agencies-seo.py',
        '--base-dir',
        dir,
      ]);
      expect(res.code).not.toBe(0);
      expect(res.stderr).toMatch(/pendingBatchSlugs overlaps with audited entries/i);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('generator PASSES when every emitted $ figure has a verified .gov/.mil source', async () => {
    const dir = writeFixtureDir({
      priorities: ['$2B for Example Program in FY2025'],
      entries: [
        {
          slug: 'department-of-example',
          field: 'priorities',
          originalText: '$2B for Example Program in FY2025',
          originalAmounts: ['$2B'],
          verdict: 'verified',
          emittedText: '$2B for Example Program in FY2025',
          verifiedAmounts: ['$2B'],
          fundingBasis: 'request',
          fiscalYearOrBasis: 'FY2025 President Budget Request',
          sourceName: 'Example Department FY2025 Budget Justification',
          sourceUrl: 'https://www.example.gov/budget/fy2025',
          verifiedAt: '2025-01-15',
        },
      ],
    });
    try {
      const res = await run('python3', [
        '-I',
        'scripts/build-agencies-seo.py',
        '--base-dir',
        dir,
        '--strict',
      ]);
      expect(res.code).toBe(0);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
