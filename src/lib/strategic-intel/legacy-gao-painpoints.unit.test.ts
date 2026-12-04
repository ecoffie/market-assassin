import { createHash } from 'node:crypto';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  extractLegacyGaoTagged,
  labelHistoricalGaoPainPoint,
  legacyGaoPublicationDate,
  legacySetHash,
  matchLegacyToGovinfo,
  type ArchivedLegacyPainPoint,
  type PainPointJson,
} from './legacy-gao-painpoints';

const ROOT = resolve(__dirname, '../../..');
const SERVED_PATH = join(ROOT, 'src/data/agency-pain-points.json');
const ARCHIVE_NAME = 'agency-pain-points-historical-gao-1993-2000.json';
const ARCHIVE_PATH = join(ROOT, 'src/data', ARCHIVE_NAME);

const servedRaw = readFileSync(SERVED_PATH);
const served = JSON.parse(servedRaw.toString('utf8')) as PainPointJson;
const archive = JSON.parse(readFileSync(ARCHIVE_PATH, 'utf8')) as {
  summary: { tagged_count: number; set_hash: string };
  items: ArchivedLegacyPainPoint[];
};

// Pinned 2026-11-17 (Data Core PR 4). If either pin moves, the served data changed:
// that is a retirement/adoption decision and must arrive in its own approved PR.
// Re-pinned 2026-12-04 for ONE approved retirement (Eric, via Release Bay): 15 mis-attributed copies
// of 9 GAO findings, applied by scripts/painpoints/retire-misattributed-pain-points.mts.
//   Removed (13 duplicates; the correct copy already existed under the subject agency):
//     Veterans Affairs: EPA Cleanup Program; FAA Air Traffic Control Modernization; Interior Performance Plan
//     Homeland Security: HHS Strategic Planning; SSA Needs to Act Now; SSA Customer Service
//     Environmental Protection Agency: Interior Performance Plan; HHS Strategic Planning; Interior Year 2000
//     Securities and Exchange Commission: SSA Needs to Act Now
//     "Department of the" (parse artifact): Interior Performance Plan; Interior Year 2000
//     "Department of Health" (parse artifact): HHS Strategic Planning
//   Moved (2; no other copy existed, so deleting would have lost the finding):
//     "Department of Health" to Health and Human Services: HHS Management Challenges
//     Department of Commerce to Social Security Administration: SSA Information Technology Challenges
// 3,036 to 3,023 pain points; legacy set 278 to 265; 307 keys and every priority unchanged.
// The archive was rebuilt to match by scripts/painpoints/rebuild-legacy-gao-archive.ts.
const SERVED_SHA256 = '1653643b066260634d90efa29b8404f0accd56244a342bf35b1df1e78a5fd38f';
const LEGACY_SET_SHA256 = '45b3ccd354f025ae6c6d0e4db939424e6766eeba1bf33ca1607470588565c953';

describe('served pain-point JSON is pinned (changes only by an approved retirement)', () => {
  it('byte-for-byte hash pin', () => {
    expect(createHash('sha256').update(servedRaw).digest('hex')).toBe(SERVED_SHA256);
  });
  it('307 agency keys and 3,023 pain point strings', () => {
    const agencies = Object.values(served.agencies);
    expect(agencies.length).toBe(307);
    expect(agencies.reduce((n, a) => n + (a.painPoints?.length ?? 0), 0)).toBe(3023);
  });
});

describe('the 2026-12-04 retirement stays applied', () => {
  const has = (agency: string, title: string) =>
    (served.agencies[agency]?.painPoints ?? []).some((p) => typeof p === 'string' && p.startsWith(`${title} (Source: GAO)`));
  const RETIRED: Array<[string, string]> = [
    ['Department of Veterans Affairs', "Hazardous Waste: Observations on EPA's Cleanup Program and"],
    ['Department of Veterans Affairs', "Air Traffic Control: Observations on FAA's Air Traffic Control Modernization Program"],
    ['Department of Veterans Affairs', 'Department of the Interior: Observations on Performance Plan and Other Management Issues'],
    ['Department of Homeland Security', 'Department of Health and Human Services: Strategic Planning and Accountability Challenges'],
    ['Department of Homeland Security', 'Social Security Administration: SSA Needs to Act Now to Assure World-Class Service'],
    ['Department of Homeland Security', 'SSA Customer Service: Broad Service Delivery Plan Needed'],
    ['Environmental Protection Agency', 'Department of the Interior: Observations on Performance Plan and Other Management Issues'],
    ['Environmental Protection Agency', 'Department of Health and Human Services: Strategic Planning and Accountability Challenges'],
    ['Environmental Protection Agency', 'Department of the Interior: Year 2000 Computing Crisis Presents Risk of Disruption to Key Operations'],
    ['Securities and Exchange Commission', 'Social Security Administration: SSA Needs to Act Now to Assure World-Class Service'],
    ['Department of the', 'Department of the Interior: Observations on Performance Plan and Other Management Issues'],
    ['Department of the', 'Department of the Interior: Year 2000 Computing Crisis Presents Risk of Disruption to Key Operations'],
    ['Department of Health', 'Department of Health and Human Services: Strategic Planning and Accountability Challenges'],
    ['Department of Health', 'Department of Health and Human Services: Management Challenges and Opportunities'],
    ['Department of Commerce', 'Social Security Administration: Information Technology Challenges Facing the Commissioner'],
  ];
  it('none of the 15 mis-attributed copies is served', () => {
    expect(RETIRED.filter(([a, t]) => has(a, t))).toEqual([]);
  });
  it('every one of the 9 findings is still served under its subject agency (nothing lost)', () => {
    const KEPT: Array<[string, string]> = [
      ['Environmental Protection Agency', "Hazardous Waste: Observations on EPA's Cleanup Program and"],
      ['Department of Transportation', "Air Traffic Control: Observations on FAA's Air Traffic Control Modernization Program"],
      ['Department of the Interior', 'Department of the Interior: Observations on Performance Plan and Other Management Issues'],
      ['Department of the Interior', 'Department of the Interior: Year 2000 Computing Crisis Presents Risk of Disruption to Key Operations'],
      ['Department of Health and Human Services', 'Department of Health and Human Services: Strategic Planning and Accountability Challenges'],
      ['Department of Health and Human Services', 'Department of Health and Human Services: Management Challenges and Opportunities'],
      ['Social Security Administration', 'Social Security Administration: SSA Needs to Act Now to Assure World-Class Service'],
      ['Social Security Administration', 'SSA Customer Service: Broad Service Delivery Plan Needed'],
      ['Social Security Administration', 'Social Security Administration: Information Technology Challenges Facing the Commissioner'],
    ];
    expect(KEPT.filter(([a, t]) => !has(a, t))).toEqual([]);
  });
});

describe('the legacy "(Source: GAO)" set is exactly 265', () => {
  const tagged = extractLegacyGaoTagged(served);
  it('count, unique texts, agencies', () => {
    expect(tagged.length).toBe(265);
    expect(new Set(tagged.map((t) => t.text)).size).toBe(176);
    expect(new Set(tagged.map((t) => t.agency)).size).toBe(25);
  });
  it('content hash pin', () => {
    expect(legacySetHash(tagged)).toBe(LEGACY_SET_SHA256);
  });
  it('a living citation "(Source: GAO-26-…)" is not in the set', () => {
    const t = extractLegacyGaoTagged({
      agencies: { X: { painPoints: ['A (Source: GAO-26-107726)', 'B (Source: GAO)', 42] } },
    });
    expect(t.map((x) => x.text)).toEqual(['B (Source: GAO)']);
    expect(t[0].title).toBe('B');
  });
});

describe('the historical archive matches the set exactly', () => {
  const tagged = extractLegacyGaoTagged(served);
  it('same multiset of (agency, text)', () => {
    expect(archive.items.length).toBe(265);
    expect(archive.summary.tagged_count).toBe(265);
    expect(legacySetHash(archive.items)).toBe(legacySetHash(tagged));
    expect(archive.summary.set_hash).toBe(LEGACY_SET_SHA256);
  });
  it('every item is sourced to a 1993-2000 GovInfo GAO document with a URL', () => {
    for (const item of archive.items) {
      expect(item.match_method).not.toBe('unmatched');
      expect(item.source).not.toBeNull();
      const d = item.source!.publication_date!;
      expect(d >= '1993-01-01' && d < '2001-01-01').toBe(true);
      expect(item.source!.source_url).toMatch(/^https:\/\/www\.govinfo\.gov\/app\/details\/GAOREPORTS-/);
      expect(item.source!.source_document).toMatch(/^GAOREPORTS-/);
    }
  });
  it('the archive is NOT served — no src file references it', () => {
    const hits: string[] = [];
    const walk = (dir: string) => {
      for (const name of readdirSync(dir)) {
        const p = join(dir, name);
        if (statSync(p).isDirectory()) { walk(p); continue; }
        if (!/\.(ts|tsx|js|mjs)$/.test(name) || /\.unit\.test\./.test(name)) continue;
        if (readFileSync(p, 'utf8').includes(ARCHIVE_NAME)) hits.push(p);
      }
    };
    walk(join(ROOT, 'src'));
    expect(hits).toEqual([]);
  });
});

describe('labelHistoricalGaoPainPoint — raw surfaces get date + LEGACY_MANUAL', () => {
  it('labels a bare (Source: GAO) string with its government date', () => {
    const text = 'Contract Management: DOD\'s Anthrax Vaccine Manufacturer (Source: GAO)';
    expect(legacyGaoPublicationDate(text)).toBe('2000-04-14');
    const labeled = labelHistoricalGaoPainPoint(text);
    expect(labeled).toContain('historical GAO finding, published 2000-04-14');
    expect(labeled).toContain('[LEGACY_MANUAL — provenance unavailable]');
    expect(labeled).not.toMatch(/\(Source: GAO\)$/);
  });

  it('leaves living citations and already-labeled strings alone', () => {
    expect(labelHistoricalGaoPainPoint('X (Source: GAO-26-107726)')).toBe('X (Source: GAO-26-107726)');
    const once = labelHistoricalGaoPainPoint('Y (Source: GAO)');
    expect(labelHistoricalGaoPainPoint(once)).toBe(once);
  });
});

describe('matchLegacyToGovinfo', () => {
  const rows = [
    { agency_name: 'A', title: 'Full Title Here', publication_date: '1998-01-02', source_url: 'https://x/1', source_document: 'GAOREPORTS-T-AIMD-98-1' },
    { agency_name: 'B', title: 'Full Title Here', publication_date: '1998-01-02', source_url: 'https://x/1', source_document: 'GAOREPORTS-T-AIMD-98-1' },
    { agency_name: 'A', title: 'Truncated Title Continues', publication_date: '1997-05-05', source_url: 'https://x/2', source_document: 'GAOREPORTS-RCED-97-2' },
    { agency_name: 'A', title: 'Truncated Title Other', publication_date: '1997-06-06', source_url: 'https://x/3', source_document: 'GAOREPORTS-RCED-97-3' },
  ];
  it('exact title, de-duplicated by package id, records every filing agency', () => {
    const [m] = matchLegacyToGovinfo([{ agency: 'B', text: 'Full Title Here (Source: GAO)', title: 'Full Title Here' }], rows);
    expect(m.match_method).toBe('exact_title');
    expect(m.source?.gao_product_number).toBe('T-AIMD-98-1');
    expect(m.alternate_sources).toEqual([]);
    expect(m.source_row_agencies).toEqual(['A', 'B']);
    expect(m.agency_matches_source_row).toBe(true);
  });
  it('prefix match keeps the ambiguity visible', () => {
    const [m] = matchLegacyToGovinfo([{ agency: 'Z', text: 'Truncated Title (Source: GAO)', title: 'Truncated Title' }], rows);
    expect(m.match_method).toBe('title_prefix');
    expect(m.source?.source_document).toBe('GAOREPORTS-RCED-97-2');
    expect(m.alternate_sources.map((s) => s.source_document)).toEqual(['GAOREPORTS-RCED-97-3']);
    expect(m.agency_matches_source_row).toBe(false);
  });
  it('unmatched stays unmatched', () => {
    const [m] = matchLegacyToGovinfo([{ agency: 'A', text: 'Nope (Source: GAO)', title: 'Nope' }], rows);
    expect(m.match_method).toBe('unmatched');
    expect(m.source).toBeNull();
  });
});
